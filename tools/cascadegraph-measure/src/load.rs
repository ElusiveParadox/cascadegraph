//! Concurrent load against the entry service.

use std::{
    collections::BTreeMap,
    time::{Duration, Instant},
};

use tokio::task::JoinSet;

use crate::report::StatusCount;

pub const MAX_REQUESTS: u32 = 1000;
pub const MAX_CONCURRENCY: u32 = 50;
const REQUEST_LIMIT: Duration = Duration::from_secs(60);

pub struct Timings {
    pub requests: u32,
    pub elapsed_ms: u64,
    pub p50_ms: u64,
    pub p95_ms: u64,
    pub p99_ms: u64,
    pub max_ms: u64,
    pub statuses: Vec<StatusCount>,
}

fn millis(since: Instant) -> u64 {
    u64::try_from(since.elapsed().as_millis())
        .unwrap_or(u64::MAX)
        .min(600_000)
}

/// Nearest-rank percentile of an ascending list.
fn percentile(sorted: &[u64], percent: usize) -> u64 {
    let rank = (sorted.len() * percent).div_ceil(100);
    sorted.get(rank.saturating_sub(1)).copied().unwrap_or_default()
}

/// Sends up to `requests` GETs, `concurrency` at a time. No new request starts
/// after `launch_limit`. Status 0 means no response at all.
pub async fn send(
    url: &str,
    requests: u32,
    concurrency: u32,
    launch_limit: Duration,
    client: &reqwest::Client,
) -> Timings {
    let started = Instant::now();
    let mut running = JoinSet::new();
    let mut sent = 0;
    let mut durations = Vec::new();
    let mut statuses: BTreeMap<u16, u32> = BTreeMap::new();
    loop {
        while sent < requests && running.len() < concurrency as usize && started.elapsed() < launch_limit {
            sent += 1;
            let request = client.get(url).timeout(REQUEST_LIMIT);
            running.spawn(async move {
                let began = Instant::now();
                let status = match request.send().await {
                    Ok(mut response) => {
                        let status = response.status().as_u16();
                        // The time includes the whole reply, which is then discarded.
                        while let Ok(Some(_)) = response.chunk().await {}
                        status
                    }
                    Err(_) => 0,
                };
                (status, millis(began))
            });
        }
        let Some(done) = running.join_next().await else {
            break;
        };
        let (status, duration) = done.unwrap_or_default();
        *statuses.entry(status).or_default() += 1;
        durations.push(duration);
    }
    durations.sort_unstable();
    Timings {
        requests: sent,
        elapsed_ms: millis(started),
        p50_ms: percentile(&durations, 50),
        p95_ms: percentile(&durations, 95),
        p99_ms: percentile(&durations, 99),
        max_ms: durations.last().copied().unwrap_or_default(),
        statuses: statuses
            .into_iter()
            .map(|(status, count)| StatusCount { status, count })
            .collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn percentiles_use_the_nearest_rank() {
        let values: Vec<u64> = (1..=100).collect();
        assert_eq!(percentile(&values, 50), 50);
        assert_eq!(percentile(&values, 99), 99);
        assert_eq!(percentile(&[7], 95), 7);
        assert_eq!(percentile(&[1, 2, 3], 50), 2);
    }

    #[tokio::test]
    async fn sends_every_request_and_records_failures() {
        // Nothing listens on port 9, so each request ends without a response.
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let timings = send("http://127.0.0.1:9/", 25, 5, Duration::from_secs(30), &client).await;
        assert_eq!(timings.requests, 25);
        assert_eq!(timings.statuses.len(), 1);
        assert_eq!((timings.statuses[0].status, timings.statuses[0].count), (0, 25));
    }
}
