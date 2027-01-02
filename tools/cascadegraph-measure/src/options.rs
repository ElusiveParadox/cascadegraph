//! Command-line options. Every value is validated before anything runs.

use std::path::PathBuf;

use reqwest::Url;

use crate::Result;

pub const HELP: &str = "\
cg: test how your services really behave when one of them fails.

Run it in your project folder, with Docker Desktop running.

Commands:
  cg login                 connect to CascadeGraph, then start tests from its Measure tab
  cg --path /checkout/1    count retries here, without sending anything
  cg help                  show this help
  cg version               show the version
  cg uninstall             disconnect, and remove cg and everything it saved

cg login shows a 12-character code. Enter it on the web page while signed in.
The first time, it asks for a path to test, and for your site's address if this copy
has none built in. It remembers what you type.

A connection lasts up to 6 hours. It is saved in your macOS Keychain, so running
cg login again in the same folder resumes it without a code. Ctrl+C only stops the tool.

Disconnect on the web page (Measure tab, Disconnect computer) or with cg uninstall.
brew uninstall alone disconnects nothing and leaves what cg saved.

Options for cg login:
  --server URL         CascadeGraph address
  --path PATH          GET request to send to your entry service
  --new                ignore the saved connection and show a new code

Options for a local count:
  --path PATH          GET request to send to your entry service (required)
  --requests N         requests per scenario, 1-20 (default 5)
  --delay SERVICE=MS   also delay SERVICE by 1-10000 ms

Options for both:
  --entry SERVICE      service that receives the request (guessed when only one fits)
  --entry-port PORT    its port inside the container (guessed from the Compose file)
  --compose FILE       Compose file (default: the one in this folder)
  --pass-env NAME      let the Compose file read this shell variable (repeatable)

It builds and runs YOUR project's code on this computer, so use it only on code you trust.
With login, the project is also read here, in a container with no network, and the
server receives the results: service names and calls, retry settings, security findings,
file names, line numbers and function names. Source code, request paths, headers,
bodies and environment values are never sent.";

pub struct Options {
    pub login: bool,
    /// Show a new code even if a connection is saved.
    pub new: bool,
    /// Always given for a local count; `login` can ask for it.
    pub path: Option<String>,
    pub entry: Option<String>,
    pub entry_port: Option<u16>,
    pub compose: Option<PathBuf>,
    pub requests: u32,
    pub delay: Option<(String, u64)>,
    pub pass_env: Vec<String>,
    /// Given with `--server`; `login` otherwise uses the one it remembers.
    pub server: Option<Url>,
}

pub enum Command {
    Help,
    Version,
    Uninstall,
    Run(Box<Options>),
}

/// Compose's own service-name alphabet, so a name can never be read as anything else.
pub fn is_service_name(value: &str) -> bool {
    (1..=64).contains(&value.len())
        && value.as_bytes()[0].is_ascii_alphanumeric()
        && value.bytes().all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
}

fn is_env_name(value: &str) -> bool {
    !value.is_empty()
        && !value.as_bytes()[0].is_ascii_digit()
        && value.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

/// The address this copy of the tool was built for, from SITE_URL (see build.rs).
pub fn built_in_site() -> Option<Url> {
    option_env!("CG_SITE_URL").and_then(|address| server_url(address).ok())
}

pub fn request_path(value: &str) -> Result<String> {
    if !value.starts_with('/') || value.len() > 512 || !value.bytes().all(|b| b.is_ascii_graphic()) {
        return Err("the path must start with / and contain no spaces".into());
    }
    Ok(value.into())
}

/// HTTPS only; plain HTTP is accepted for a CascadeGraph running on this computer.
pub fn server_url(value: &str) -> Result<Url> {
    let url = Url::parse(value).map_err(|_| "the site address is not valid; it looks like https://example.com")?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if !(url.scheme() == "https" || url.scheme() == "http" && local) {
        return Err("the site address must use https:// (http:// only for localhost)".into());
    }
    if !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("give just the site address, such as https://example.com".into());
    }
    Ok(url)
}

pub fn parse(args: impl Iterator<Item = String>) -> Result<Command> {
    let mut args = args.peekable();
    let (mut path, mut entry, mut entry_port, mut compose) = (None, None, None, None);
    let (mut requests, mut delay, mut pass_env) = (None, None, Vec::new());
    let (mut server, mut new) = (None, false);
    match args.peek().map(String::as_str) {
        None | Some("help") => return Ok(Command::Help),
        Some("version") => return Ok(Command::Version),
        Some("uninstall") => {
            args.next();
            return match args.next().as_deref() {
                None => Ok(Command::Uninstall),
                Some("help" | "--help" | "-h") => Ok(Command::Help),
                Some(other) => Err(format!("cg uninstall takes no options, not {other:?}")),
            };
        }
        Some(word) if !word.starts_with('-') && word != "login" => {
            return Err(format!("unknown command {word:?}; see cg help"))
        }
        _ => {}
    }
    let login = args.next_if(|a| a == "login").is_some();
    while let Some(flag) = args.next() {
        let mut value = || args.next().ok_or_else(|| format!("{flag} needs a value"));
        match flag.as_str() {
            "--help" | "-h" => return Ok(Command::Help),
            "--version" | "-V" => return Ok(Command::Version),
            "--path" => path = Some(value()?),
            "--entry" => entry = Some(value()?),
            "--entry-port" => {
                entry_port = Some(
                    value()?
                        .parse::<u16>()
                        .ok()
                        .filter(|p| *p > 0)
                        .ok_or("--entry-port must be 1-65535")?,
                )
            }
            "--compose" => compose = Some(PathBuf::from(value()?)),
            "--requests" => {
                requests = Some(
                    value()?
                        .parse()
                        .ok()
                        .filter(|n| (1..=20).contains(n))
                        .ok_or("--requests must be 1-20")?,
                )
            }
            "--delay" => {
                let text = value()?;
                let parsed = text
                    .split_once('=')
                    .and_then(|(name, ms)| Some((name.to_string(), ms.parse::<u64>().ok()?)))
                    .filter(|(name, ms)| is_service_name(name) && (1..=10_000).contains(ms));
                delay = Some(parsed.ok_or("--delay must look like inventory=1500 (1-10000 ms)")?);
            }
            "--pass-env" => {
                let name = value()?;
                if !is_env_name(&name) {
                    return Err("--pass-env takes a variable name, not a value".into());
                }
                pass_env.push(name);
            }
            "--server" => server = Some(server_url(&value()?)?),
            "--new" => new = true,
            other => return Err(format!("unknown option {other:?}; see cg help")),
        }
    }
    let path = path.map(|value| request_path(&value)).transpose()?;
    if entry.as_deref().is_some_and(|name| !is_service_name(name)) {
        return Err("--entry is not a service name".into());
    }
    if !login && (server.is_some() || new) {
        return Err("--server and --new belong to the login command".into());
    }
    if !login && path.is_none() {
        return Err("--path is required, for example --path /checkout/1".into());
    }
    if login && (requests.is_some() || delay.is_some()) {
        return Err("with login, choose --requests and --delay on the Measure tab".into());
    }
    Ok(Command::Run(Box::new(Options {
        login,
        new,
        path,
        entry,
        entry_port,
        compose,
        requests: requests.unwrap_or(5),
        delay,
        pass_env,
        server,
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(args: &[&str]) -> Result<Command> {
        parse(args.iter().map(|a| a.to_string()))
    }

    #[test]
    fn refuses_unsafe_values() {
        for server in [
            "http://example.com",
            "ftp://localhost",
            "https://user:pw@example.com",
            "https://example.com/path",
            "https://example.com?x=1",
            "http://localhost.example.com",
        ] {
            assert!(server_url(server).is_err(), "{server}");
        }
        for server in ["https://example.com", "http://localhost:8000", "http://127.0.0.1:8000"] {
            assert!(server_url(server).is_ok(), "{server}");
        }
        for path in ["checkout", "/a b", "/a\r\nX: y"] {
            assert!(run(&["--path", path]).is_err(), "{path:?}");
        }
        assert!(run(&["--path", "/x", "--delay", "a;rm=5"]).is_err());
        assert!(run(&["--path", "/x", "--pass-env", "A=B"]).is_err());
        assert!(run(&["--path", "/x", "--requests", "1000"]).is_err());
        assert!(run(&["--path", "/x", "--surprise"]).is_err());
    }

    #[test]
    fn login_needs_nothing_else_and_help_lists_the_commands() {
        let Ok(Command::Run(options)) = run(&["login"]) else {
            panic!("should parse")
        };
        assert!(options.login && options.server.is_none() && options.path.is_none());
        for args in [&[][..], &["help"], &["--help"], &["login", "--help"]] {
            assert!(matches!(run(args), Ok(Command::Help)), "{args:?}");
        }
        assert!(matches!(run(&["version"]), Ok(Command::Version)));
        assert!(matches!(run(&["uninstall"]), Ok(Command::Uninstall)));
        assert!(run(&["uninstall", "--new"]).is_err());
        assert!(run(&["logout"]).is_err());
        for command in ["cg login", "cg help", "cg version", "cg uninstall"] {
            assert!(HELP.contains(command), "{command}");
        }
    }

    #[test]
    fn only_login_takes_a_server() {
        let server = ["--server", "https://example.com", "--path", "/x"];
        let login = [&["login"][..], &server].concat();
        let Ok(Command::Run(options)) = run(&login) else {
            panic!("should parse")
        };
        assert!(options.server.is_some());
        assert!(run(&server).is_err());
        assert!(run(&["--path", "/x", "--new"]).is_err());
        assert!(run(&[&login[..], &["--requests", "3"]].concat()).is_err());
        assert!(run(&[&login[..], &["--code", "abc"]].concat()).is_err());
    }
}
