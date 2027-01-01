//! Besides the service names sent on connecting, everything that can leave this
//! computer is in these structures: counts, status codes, durations and service names.

use serde::Serialize;

#[derive(Serialize)]
pub struct Report {
    pub schema_version: u32,
    pub tool_version: &'static str,
    pub entry_service: String,
    pub requests_per_scenario: u32,
    pub scenarios: Vec<Scenario>,
}

#[derive(Serialize)]
pub struct Scenario {
    /// "none", "error" (the target answers 503) or "delay".
    pub fault: &'static str,
    pub target: Option<String>,
    pub delay_ms: Option<u64>,
    /// One per request; 0 means no response at all.
    pub statuses: Vec<u16>,
    pub durations_ms: Vec<u64>,
    pub calls: Vec<Call>,
}

#[derive(Serialize)]
pub struct Call {
    pub caller: String,
    pub target: String,
    /// Times `caller` reached `target`, one number per request.
    pub attempts: Vec<u32>,
}

fn range(values: &[u32]) -> String {
    match (values.iter().min(), values.iter().max()) {
        (Some(low), Some(high)) if low == high => low.to_string(),
        (Some(low), Some(high)) => format!("{low}-{high}"),
        _ => "-".into(),
    }
}

pub fn summary(report: &Report) -> String {
    let mut text = String::new();
    for scenario in &report.scenarios {
        let title = match (&scenario.target, scenario.delay_ms) {
            (Some(target), Some(ms)) => format!("{target} delayed {ms} ms"),
            (Some(target), None) => format!("{target} failing"),
            _ => "Everything healthy".into(),
        };
        let mut statuses = scenario.statuses.clone();
        statuses.sort_unstable();
        statuses.dedup();
        let slowest = scenario.durations_ms.iter().max().copied().unwrap_or_default();
        text += &format!("\n{title}: status {statuses:?}, slowest request {slowest} ms\n");
        for call in &scenario.calls {
            text += &format!(
                "  {} -> {}: {} call(s) per request\n",
                call.caller,
                call.target,
                range(&call.attempts)
            );
        }
    }
    text
}

#[derive(Serialize)]
pub struct StatusCount {
    pub status: u16,
    pub count: u32,
}

#[derive(Serialize)]
pub struct StressCall {
    pub caller: String,
    pub target: String,
    pub total: u32,
}

/// One load test: timings, and how often each service was called in all.
#[derive(Serialize)]
pub struct Stress {
    pub requests: u32,
    pub elapsed_ms: u64,
    pub p50_ms: u64,
    pub p95_ms: u64,
    pub p99_ms: u64,
    pub max_ms: u64,
    pub statuses: Vec<StatusCount>,
    pub calls: Vec<StressCall>,
}

#[derive(Serialize)]
pub struct JobResult {
    pub job_id: String,
    pub retries: Option<Report>,
    pub stress: Option<Stress>,
    pub error: Option<String>,
}

pub fn stress_summary(load: &Stress) -> String {
    let statuses: Vec<String> = load
        .statuses
        .iter()
        .map(|s| format!("{} x{}", s.status, s.count))
        .collect();
    let mut text = format!(
        "{} requests in {} ms: status {}\nlatency p50 {} ms, p95 {} ms, p99 {} ms, slowest {} ms\n",
        load.requests,
        load.elapsed_ms,
        statuses.join(", "),
        load.p50_ms,
        load.p95_ms,
        load.p99_ms,
        load.max_ms
    );
    for call in &load.calls {
        text += &format!(
            "  {} -> {}: {} call(s), {:.2} per request\n",
            call.caller,
            call.target,
            call.total,
            f64::from(call.total) / f64::from(load.requests.max(1))
        );
    }
    text
}
