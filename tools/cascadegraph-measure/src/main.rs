//! Runs a Compose project locally and counts the calls between its services while
//! injecting faults and load, on its own or for a connected CascadeGraph page.

mod agent;
mod analyzer;
mod compose;
mod docker;
mod load;
mod options;
mod proxy;
mod report;
mod store;
mod uninstall;

use std::{
    io::{IsTerminal, Write},
    path::PathBuf,
    process::ExitCode,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use reqwest::Url;
use tokio::{
    net::TcpListener,
    signal::unix::{signal, Signal, SignalKind},
};

use agent::{Hello, Job, Session, Trouble};
use compose::Route;
use docker::Project;
use options::Options;
use proxy::{Fault, Recorder, Upstream};
use report::{Call, JobResult, Report, Scenario, Stress, StressCall};
use store::{Connection, Saved};

pub type Result<T> = std::result::Result<T, String>;

const MAX_TARGETS: usize = 8;
const MAX_CALLS: usize = 20;
const VERSION: &str = env!("CARGO_PKG_VERSION");
const POLL: Duration = Duration::from_secs(3);
/// The server ends a connection after this long too.
const CONNECTION_LIMIT: Duration = Duration::from_secs(6 * 60 * 60);
const MAX_FAILED_POLLS: u32 = 40;
/// The server gives up on a test after six minutes.
const JOB_LIMIT: Duration = Duration::from_secs(330);
const LAUNCH_LIMIT: Duration = Duration::from_secs(180);

struct Interrupts([Signal; 3]);

impl Interrupts {
    fn new() -> Result<Self> {
        let listen = |kind| signal(kind).map_err(|e| format!("cannot watch for Ctrl+C: {e}"));
        Ok(Interrupts([
            listen(SignalKind::interrupt())?,
            listen(SignalKind::terminate())?,
            listen(SignalKind::hangup())?,
        ]))
    }

    async fn next(&mut self) {
        let [a, b, c] = &mut self.0;
        tokio::select! { _ = a.recv() => {}, _ = b.recv() => {}, _ = c.recv() => {} }
    }
}

/// One line typed at a terminal.
async fn ask(question: &str, interrupts: &mut Interrupts) -> Result<String> {
    if !std::io::stdin().is_terminal() {
        return Err("run this in a terminal: it asks before it starts or sends anything".into());
    }
    print!("{question} ");
    std::io::stdout().flush().map_err(|e| e.to_string())?;
    let (sender, receiver) = tokio::sync::oneshot::channel();
    std::thread::spawn(move || {
        let mut line = String::new();
        let read = std::io::stdin().read_line(&mut line).is_ok();
        let _ = sender.send(if read { line.trim().to_string() } else { String::new() });
    });
    tokio::select! {
        answer = receiver => Ok(answer.unwrap_or_default()),
        () = interrupts.next() => Err("interrupted".into()),
    }
}

/// Only an explicit "y" counts as yes.
async fn confirm(question: &str, interrupts: &mut Interrupts) -> Result<bool> {
    let answer = ask(&format!("\n{question} [y/N]"), interrupts).await?;
    Ok(matches!(answer.as_str(), "y" | "Y" | "yes"))
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

fn time_left(expires: u64) -> String {
    let minutes = expires.saturating_sub(now()) / 60;
    format!("{} h {} min", minutes / 60, minutes % 60)
}

fn remember(saved: &Saved) {
    if let Err(error) = store::save(saved) {
        println!("Not saved: {error}. You will be asked again next time.");
    }
}

/// What earlier runs saved, with connections whose time is over deleted.
fn remembered() -> Saved {
    let mut saved = store::load().unwrap_or_else(|error| {
        println!("Could not read what was saved: {error}.");
        Saved::default()
    });
    if saved.drop_expired(now()) {
        remember(&saved);
    }
    saved
}

fn compose_file(options: &Options) -> Result<PathBuf> {
    let file = match &options.compose {
        Some(file) => file.clone(),
        None => [
            "compose.yaml",
            "compose.yml",
            "docker-compose.yaml",
            "docker-compose.yml",
        ]
        .iter()
        .map(PathBuf::from)
        .find(|p| p.is_file())
        .ok_or("no Compose file here; run this in your project folder or use --compose FILE")?,
    };
    file.canonicalize()
        .map_err(|e| format!("cannot open {}: {e}", file.display()))
}

fn free_port() -> Result<u16> {
    std::net::TcpListener::bind("127.0.0.1:0")
        .and_then(|l| l.local_addr())
        .map(|a| a.port())
        .map_err(|e| format!("no free local port: {e}"))
}

async fn wait_until_answering(client: &reqwest::Client, service: &str, port: u16) -> Result<()> {
    let started = Instant::now();
    loop {
        // Any HTTP response, whatever its status, means the server is up.
        if client
            .get(format!("http://127.0.0.1:{port}/"))
            .timeout(Duration::from_secs(5))
            .send()
            .await
            .is_ok()
        {
            return Ok(());
        }
        if started.elapsed() > Duration::from_secs(60) {
            return Err(format!("{service} did not answer HTTP within 60 seconds"));
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
}

fn scenario_plan(targets: &[String], delay: Option<&(String, u64)>) -> Vec<Fault> {
    let mut plan = vec![Fault::None];
    plan.extend(targets.iter().cloned().map(Fault::Error));
    plan.extend(delay.map(|(name, ms)| Fault::Delay(name.clone(), *ms)));
    plan
}

/// Adds up the counters that describe the same caller and target.
fn combine(routes: &[Route], per_request: &[Vec<u32>]) -> Vec<Call> {
    let mut calls: Vec<Call> = Vec::new();
    for (index, route) in routes.iter().enumerate() {
        let counts = per_request.iter().map(|c| c[index]);
        match calls
            .iter_mut()
            .find(|c| c.caller == route.caller && c.target == route.target)
        {
            Some(call) => call
                .attempts
                .iter_mut()
                .zip(counts)
                .for_each(|(a, b)| *a = a.saturating_add(b)),
            None => calls.push(Call {
                caller: route.caller.clone(),
                target: route.target.clone(),
                attempts: counts.collect(),
            }),
        }
    }
    calls
}

async fn run_scenario(
    fault: &Fault,
    url: &str,
    requests: u32,
    routes: &[Route],
    recorder: &Recorder,
    client: &reqwest::Client,
) -> Scenario {
    let quiet = Duration::from_millis(750);
    let limit = Duration::from_secs(60);
    recorder.set_fault(fault.clone());
    let (mut statuses, mut durations_ms, mut counts) = (Vec::new(), Vec::new(), Vec::new());
    for _ in 0..requests {
        recorder.settle(quiet, limit).await;
        recorder.take();
        let started = Instant::now();
        let status = match client.get(url).timeout(limit).send().await {
            Ok(response) => response.status().as_u16(),
            Err(_) => 0,
        };
        durations_ms.push(
            u64::try_from(started.elapsed().as_millis())
                .unwrap_or(u64::MAX)
                .min(600_000),
        );
        statuses.push(status);
        recorder.settle(quiet, limit).await;
        counts.push(recorder.take());
    }
    let (kind, target, delay_ms) = match fault {
        Fault::None => ("none", None, None),
        Fault::Error(target) => ("error", Some(target.clone()), None),
        Fault::Delay(target, ms) => ("delay", Some(target.clone()), Some(*ms)),
    };
    Scenario {
        fault: kind,
        target,
        delay_ms,
        statuses,
        durations_ms,
        calls: combine(routes, &counts),
    }
}

/// The project after every check has passed, before anything is started.
struct Plan {
    project: Project,
    compose_file: PathBuf,
    config: serde_json::Value,
    routes: Vec<Route>,
    entry: String,
    entry_port: u16,
    targets: Vec<String>,
}

async fn plan(options: &Options) -> Result<Plan> {
    let file = compose_file(options)?;
    let directory = file.parent().ok_or("the Compose file has no folder")?.to_path_buf();
    let unique = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos() % 1_000_000_000);
    let project = Project::new(
        format!("cgm{}x{unique}", std::process::id()),
        directory,
        &options.pass_env,
    );

    project.ready().await?;
    let config = project.config(&file).await?;
    let problems = compose::problems(&config, &project.name, &project.directory);
    if !problems.is_empty() {
        return Err(format!("not starting this project:\n  - {}", problems.join("\n  - ")));
    }
    let routes = compose::routes(&config);
    let entry = compose::entry(&config, &routes, options.entry.as_deref())?;
    let entry_port = options
        .entry_port
        .or_else(|| compose::container_port(&config, &entry))
        .ok_or_else(|| format!("add --entry-port: the Compose file does not say which port {entry} listens on"))?;
    let mut targets: Vec<String> = routes.iter().map(|r| r.target.clone()).collect();
    targets.sort();
    targets.dedup();
    let mut pairs: Vec<(&str, &str)> = routes.iter().map(|r| (r.caller.as_str(), r.target.as_str())).collect();
    pairs.sort_unstable();
    pairs.dedup();
    if routes.is_empty() {
        return Err(
            "nothing to count: no setting ending in _URL points from one service to another over http://".into(),
        );
    }
    if targets.len() > MAX_TARGETS || pairs.len() > MAX_CALLS {
        return Err(format!(
            "this version measures at most {MAX_TARGETS} called services and {MAX_CALLS} calls"
        ));
    }
    if let Some((name, _)) = &options.delay {
        if !targets.contains(name) {
            return Err(format!("--delay: nothing calls {name} through a _URL setting"));
        }
    }
    Ok(Plan {
        project,
        compose_file: file,
        config,
        routes,
        entry,
        entry_port,
        targets,
    })
}

fn describe(plan: &Plan, options: &Options, path: &str, server: Option<&Url>) {
    println!(
        "\nThis BUILDS AND RUNS the code in {} on this computer.",
        plan.project.directory.display()
    );
    println!("Containers are temporary, listen on 127.0.0.1 only and are removed afterwards.");
    println!("\nCalls that will be counted:");
    for route in &plan.routes {
        println!("  {} -> {}  (through {})", route.caller, route.target, route.variable);
    }
    match server {
        None => println!(
            "\n{} GET {path} request(s) to {} in each scenario. Nothing is sent anywhere.",
            options.requests, plan.entry
        ),
        Some(server) => println!(
            "\nThe source in that folder is read here, in a container with no network. Once you\n\
             connect, {server} receives the results: service names and calls, retry\n\
             settings, security findings, and the file names, line numbers and function names\n\
             behind them. The source itself is not sent.\n\
             \nWhile connected (6 hours at most), tests started there will send GET {path} to {}:\n\
             at most {} requests per test, {} at a time. Call counts, status codes and\n\
             durations are sent there automatically after each test.\n\
             Change the site or path with --server or --path.",
            plan.entry,
            load::MAX_REQUESTS,
            load::MAX_CONCURRENCY
        ),
    }
    println!("Each request really runs: do not point --path at anything that costs money or sends messages.");
}

/// Everything needed while the containers run.
struct Stack {
    /// The configuration that is started, and later removed.
    config: serde_json::Value,
    services: Vec<(String, u16)>,
    url: String,
    recorder: Recorder,
    client: reqwest::Client,
}

async fn prepare(plan: &Plan, path: &str) -> Result<Stack> {
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| e.to_string())?;
    // Ports are chosen first so each counter knows where to forward.
    let mut published: Vec<(String, u16, u16)> = Vec::new();
    for (service, port) in
        std::iter::once((&plan.entry, plan.entry_port)).chain(plan.routes.iter().map(|r| (&r.target, r.port)))
    {
        if !published.iter().any(|(s, p, _)| s == service && *p == port) {
            published.push((service.clone(), port, free_port()?));
        }
    }
    let recorder = Recorder::new(plan.routes.len());
    let mut counters = Vec::new();
    for (index, route) in plan.routes.iter().enumerate() {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|e| format!("cannot open a local port: {e}"))?;
        let listen_port = listener.local_addr().map_err(|e| e.to_string())?.port();
        let local_port = published
            .iter()
            .find(|(s, p, _)| *s == route.target && *p == route.port)
            .map(|(_, _, local)| *local)
            .ok_or("internal error: unpublished target")?;
        let upstream = Upstream {
            route: index,
            target: route.target.clone(),
            authority: format!("{}:{}", route.target, route.port),
            local_port,
            listen_port,
        };
        tokio::spawn(proxy::serve(listener, upstream, recorder.clone(), client.clone()));
        counters.push(listen_port);
    }
    Ok(Stack {
        config: compose::rewrite(&plan.config, &published, &plan.routes, &counters),
        url: format!("http://127.0.0.1:{}{path}", published[0].2),
        services: published.into_iter().map(|(s, _, local)| (s, local)).collect(),
        recorder,
        client,
    })
}

async fn retries(plan: &Plan, stack: &Stack, requests: u32, delay: Option<&(String, u64)>) -> Report {
    let scenarios = scenario_plan(&plan.targets, delay);
    let mut measured = Vec::new();
    for (number, fault) in scenarios.iter().enumerate() {
        println!("Measuring scenario {} of {}...", number + 1, scenarios.len());
        measured.push(
            run_scenario(
                fault,
                &stack.url,
                requests,
                &plan.routes,
                &stack.recorder,
                &stack.client,
            )
            .await,
        );
    }
    let report = Report {
        schema_version: 1,
        tool_version: VERSION,
        entry_service: plan.entry.clone(),
        requests_per_scenario: requests,
        scenarios: measured,
    };
    println!("{}", report::summary(&report));
    if report.scenarios[0].statuses.iter().any(|s| !(200..300).contains(s)) {
        println!("Note: the healthy requests did not all succeed. Check --path before relying on these counts.");
    }
    report
}

async fn stress(plan: &Plan, stack: &Stack, job: &Job, fault: Fault) -> Stress {
    let quiet = Duration::from_millis(750);
    let limit = Duration::from_secs(60);
    stack.recorder.set_fault(fault);
    stack.recorder.settle(quiet, limit).await;
    stack.recorder.take();
    let timings = load::send(&stack.url, job.requests, job.concurrency, LAUNCH_LIMIT, &stack.client).await;
    stack.recorder.settle(quiet, limit).await;
    let calls = combine(&plan.routes, &[stack.recorder.take()])
        .into_iter()
        .map(|call| StressCall {
            caller: call.caller,
            target: call.target,
            total: call.attempts.iter().sum(),
        })
        .collect();
    let result = Stress {
        requests: timings.requests,
        elapsed_ms: timings.elapsed_ms,
        p50_ms: timings.p50_ms,
        p95_ms: timings.p95_ms,
        p99_ms: timings.p99_ms,
        max_ms: timings.max_ms,
        statuses: timings.statuses,
        calls,
    };
    println!("{}", report::stress_summary(&result));
    result
}

/// The server's request is checked here again: these limits hold whatever it asks.
fn job_fault(job: &Job, targets: &[String]) -> Result<Fault> {
    let within = match job.kind.as_str() {
        "stress" => {
            (1..=load::MAX_REQUESTS).contains(&job.requests) && (1..=load::MAX_CONCURRENCY).contains(&job.concurrency)
        }
        "retries" => (1..=20).contains(&job.requests) && job.fault != "error",
        _ => false,
    };
    let target = job.target.as_ref().filter(|t| targets.contains(t));
    let fault = match (job.fault.as_str(), target, job.delay_ms) {
        ("none", None, None) if job.target.is_none() => Some(Fault::None),
        ("error", Some(target), None) => Some(Fault::Error(target.clone())),
        ("delay", Some(target), Some(ms @ 1..=10_000)) => Some(Fault::Delay(target.clone(), ms)),
        _ => None,
    };
    fault
        .filter(|_| within)
        .ok_or_else(|| "this test is outside what the tool allows".into())
}

async fn run_job(job: &Job, plan: &Plan, stack: &Stack) -> JobResult {
    let mut result = JobResult {
        job_id: job.id.clone(),
        retries: None,
        stress: None,
        error: None,
    };
    let fault = match job_fault(job, &plan.targets) {
        Ok(fault) => fault,
        Err(error) => {
            result.error = Some(error);
            return result;
        }
    };
    let work = async {
        if job.kind == "retries" {
            let delay = match &fault {
                Fault::Delay(target, ms) => Some((target.clone(), *ms)),
                _ => None,
            };
            result.retries = Some(retries(plan, stack, job.requests, delay.as_ref()).await);
        } else {
            result.stress = Some(stress(plan, stack, job, fault.clone()).await);
        }
    };
    if tokio::time::timeout(JOB_LIMIT, work).await.is_err() {
        result.error = Some("the test took too long; use fewer requests".into());
    }
    stack.recorder.set_fault(Fault::None);
    result
}

/// Sends what the analyzer finds, so the graph, policy, security and report pages
/// have something to show. Testing works without it, so a failure only says so.
async fn send_analysis(session: &Session, plan: &Plan) {
    println!("\nReading the project on this computer for the graph and security pages...");
    let calls: Vec<String> = plan
        .routes
        .iter()
        .map(|r| format!("{}>{}", r.caller, r.target))
        .collect();
    let docker = || plan.project.docker();
    let name = format!("{}-analyzer", plan.project.name);
    let sent = match analyzer::report(&docker, &name, &plan.compose_file, &calls).await {
        Ok(report) => session.send_report(report).await,
        Err(error) => Err(error),
    };
    match sent {
        Ok(()) => println!("Analysis sent."),
        Err(error) => println!("No analysis sent ({error}). Tests still work."),
    }
}

/// Runs the tests started in the web page. Returns once the connection is over.
async fn serve(session: &Session, plan: &Plan, stack: &Stack, expires: u64) -> Result<()> {
    println!("\nConnected. Start a test on the Measure tab. Press Ctrl+C to stop the tool.");
    let mut failures = 0;
    while now() < expires {
        match session.poll().await {
            Ok(Some(job)) => {
                failures = 0;
                println!(
                    "\nRunning a {} test...",
                    if job.kind == "stress" { "stress" } else { "retry" }
                );
                let result = run_job(&job, plan, stack).await;
                if let Some(error) = &result.error {
                    println!("{error}");
                }
                match session.send(&result).await {
                    Ok(()) => println!("Results sent."),
                    Err(error) => println!("Results not sent: {error}"),
                }
            }
            Ok(None) => failures = 0,
            Err(Trouble::Ended) => {
                println!("\nThe connection was ended (web page or cg uninstall) or expired.");
                return Ok(());
            }
            Err(Trouble::Temporary(error)) => {
                failures += 1;
                if failures >= MAX_FAILED_POLLS {
                    return Err(error);
                }
            }
        }
        tokio::time::sleep(POLL).await;
    }
    println!("\nThe 6-hour connection is over.");
    Ok(())
}

/// Shows a code and waits until its owner types it into the web page.
async fn log_in(server: &Url, plan: &Plan) -> Result<(Session, u64)> {
    let mut callers: Vec<String> = plan.routes.iter().map(|r| r.caller.clone()).collect();
    callers.sort();
    callers.dedup();
    let login = Session::login(
        server,
        &Hello {
            tool_version: VERSION,
            entry_service: &plan.entry,
            targets: &plan.targets,
            callers: &callers,
        },
    )
    .await?;
    let page = server.join("connect").map_err(|e| e.to_string())?;
    println!("\nYour code:  {}\n", login.code);
    println!("Sign in at {page} and enter it within 10 minutes.");
    println!("The connection then lasts up to 6 hours. Disconnect it on the web page (Measure tab).");
    println!("Waiting for the code. Press Ctrl+C to cancel.");
    login.wait(POLL, MAX_FAILED_POLLS).await
}

/// Resumes the saved connection, or shows a code and waits for it to be entered.
/// Returns the connection and when it ends.
async fn connect(server: &Url, plan: &Plan, path: &str, new: bool, saved: &mut Saved) -> Result<(Session, u64)> {
    let directory = plan.project.directory.display().to_string();
    let until = |left: u64| now() + left.min(CONNECTION_LIMIT.as_secs());
    let token = saved
        .token(&directory, server.as_str(), &plan.entry, &plan.targets)
        .filter(|_| !new)
        .map(String::from);
    let mut resumed = None;
    if let Some(token) = token {
        resumed = Session::resume(server, &token).await?;
        if resumed.is_none() {
            println!("\nThe saved connection has ended.");
            saved.forget(&directory);
            remember(saved);
        }
    }
    let (session, expires, connection) = match resumed {
        Some((session, left)) => {
            let expires = until(left);
            let id = session.token().split_once('.').map_or("", |(id, _)| id);
            let page = server.join(&format!("measure/{id}")).map_err(|e| e.to_string())?;
            println!(
                "\nResumed the saved connection, no code needed. {} left.\nStart tests at {page}",
                time_left(expires)
            );
            println!("To connect somewhere else, run cg login --new.");
            (session, expires, None)
        }
        None => {
            let (session, left) = log_in(server, plan).await?;
            let expires = until(left);
            let connection = Connection {
                server: server.to_string(),
                token: session.token().into(),
                expires,
                entry: plan.entry.clone(),
                targets: plan.targets.clone(),
            };
            (session, expires, Some(connection))
        }
    };
    // Remembered only once they have worked, so a mistyped address is not kept.
    // The built-in address is not saved, so a newer build can move to a new one.
    saved.server = (options::built_in_site().as_ref() != Some(server)).then(|| server.to_string());
    let project = saved.projects.entry(directory).or_default();
    project.path = path.into();
    if connection.is_some() {
        project.connection = connection;
    }
    remember(saved);
    Ok((session, expires))
}

async fn run(options: Options) -> Result<()> {
    let mut interrupts = Interrupts::new()?;
    // A local count neither reads nor saves anything.
    let mut saved = if options.login { remembered() } else { Saved::default() };
    let plan = plan(&options).await?;
    let directory = plan.project.directory.display().to_string();
    let server = match (options.login, &options.server, &saved.server) {
        (false, ..) => None,
        (true, Some(url), _) => Some(url.clone()),
        (true, None, Some(address)) => Some(options::server_url(address)?),
        (true, None, None) if options::built_in_site().is_some() => options::built_in_site(),
        (true, None, None) => {
            let question = "Address of your CascadeGraph site (such as https://example.com):";
            Some(options::server_url(&ask(question, &mut interrupts).await?)?)
        }
    };
    let path = match options
        .path
        .clone()
        .or_else(|| saved.projects.get(&directory).map(|p| p.path.clone()))
    {
        Some(path) => options::request_path(&path)?,
        None => {
            let question = "Path to test, a GET that reaches your other services (such as /checkout/1):";
            options::request_path(&ask(question, &mut interrupts).await?)?
        }
    };
    describe(&plan, &options, &path, server.as_ref());
    if !confirm("Start?", &mut interrupts).await? {
        println!("Nothing was started.");
        return Ok(());
    }
    let stack = prepare(&plan, &path).await?;
    // Log in first, so a code that is never entered costs no long build.
    let session = match &server {
        Some(server) => Some(tokio::select! {
            connected = connect(server, &plan, &path, options.new, &mut saved) => connected?,
            () = interrupts.next() => return Err("interrupted".into()),
        }),
        None => None,
    };
    // True once the connection itself is over, not merely this run of the tool.
    let work = async {
        if let Some((session, _)) = &session {
            send_analysis(session, &plan).await;
        }
        plan.project.up(&stack.config).await?;
        for (service, local) in &stack.services {
            wait_until_answering(&stack.client, service, *local).await?;
        }
        match &session {
            Some((session, expires)) => serve(session, &plan, &stack, *expires).await.map(|()| true),
            None => {
                retries(&plan, &stack, options.requests, options.delay.as_ref()).await;
                Ok(false)
            }
        }
    };
    let outcome = tokio::select! {
        outcome = work => outcome,
        // Ctrl+C is the normal way to stop the tool.
        () = interrupts.next() => if session.is_some() { Ok(false) } else { Err("interrupted".into()) },
    };
    if let Some((_, expires)) = &session {
        if matches!(outcome, Ok(true)) {
            match store::forget(&directory) {
                Ok(()) => println!("The saved connection was deleted."),
                Err(error) => println!("Could not delete the saved connection: {error}."),
            }
        } else {
            println!(
                "\nThe connection stays saved for {}: run cg login here to resume it.\n\
                 To end it, choose Disconnect computer on the Measure tab.",
                time_left(*expires)
            );
        }
    }
    println!("\nRemoving the temporary containers...");
    let removed = plan.project.down(&stack.config).await;
    outcome?;
    removed
}

async fn remove_everything() -> Result<()> {
    let mut interrupts = Interrupts::new()?;
    uninstall::describe();
    if !confirm("Uninstall?", &mut interrupts).await? {
        println!("Nothing was removed.");
        return Ok(());
    }
    uninstall::run().await
}

#[tokio::main]
async fn main() -> ExitCode {
    let outcome = match options::parse(std::env::args().skip(1)) {
        Ok(options::Command::Help) => {
            println!("{}", options::HELP);
            Ok(())
        }
        Ok(options::Command::Version) => {
            println!("cascadegraph-measure {VERSION}");
            Ok(())
        }
        Ok(options::Command::Uninstall) => remove_everything().await,
        Ok(options::Command::Run(options)) => run(*options).await,
        Err(error) => Err(error),
    };
    match outcome {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("error: {error}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_server_cannot_exceed_the_limits() {
        let targets = ["orders".to_string()];
        let job = |kind: &str, requests, concurrency, fault: &str, target: Option<&str>, delay_ms| Job {
            id: "1".into(),
            kind: kind.into(),
            requests,
            concurrency,
            fault: fault.into(),
            target: target.map(String::from),
            delay_ms,
        };
        assert!(job_fault(&job("stress", 500, 20, "error", Some("orders"), None), &targets).is_ok());
        assert!(job_fault(&job("retries", 5, 1, "delay", Some("orders"), Some(100)), &targets).is_ok());
        for bad in [
            job("stress", 100_000, 1, "none", None, None),
            job("stress", 10, 1000, "none", None, None),
            job("retries", 500, 1, "none", None, None),
            job("stress", 10, 1, "error", Some("db"), None),
            job("stress", 10, 1, "delay", Some("orders"), Some(600_000)),
            job("stress", 10, 1, "none", Some("orders"), None),
            job("shell", 1, 1, "none", None, None),
        ] {
            assert!(job_fault(&bad, &targets).is_err(), "{} {}", bad.kind, bad.requests);
        }
    }

    #[test]
    fn counters_for_the_same_call_are_added() {
        let route = |variable: &str, target: &str| Route {
            caller: "gateway".into(),
            variable: variable.into(),
            target: target.into(),
            port: 1,
            suffix: String::new(),
        };
        let routes = [
            route("A_URL", "orders"),
            route("B_URL", "orders"),
            route("C_URL", "stock"),
        ];
        let calls = combine(&routes, &[vec![1, 2, 0], vec![3, 0, 1]]);
        assert_eq!(calls.len(), 2);
        assert_eq!(calls[0].attempts, vec![3, 3]);
        assert_eq!(calls[1].attempts, vec![0, 1]);
    }
}
