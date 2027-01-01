//! A counting proxy, one local port per observed call. It listens on 127.0.0.1
//! only and forwards only to the test containers it was created for.

use std::{
    convert::Infallible,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use http_body_util::{BodyExt, Full, Limited};
use hyper::{
    body::{Bytes, Incoming},
    header::{HeaderMap, HOST},
    server::conn::http1,
    service::service_fn,
    Request, Response, StatusCode,
};
use hyper_util::rt::{TokioIo, TokioTimer};
use tokio::net::TcpListener;

const MAX_BODY: usize = 10 * 1024 * 1024;
const HOP_BY_HOP: &[&str] = &[
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
    "content-length",
    "host",
];

#[derive(Clone, Debug, PartialEq)]
pub enum Fault {
    None,
    Error(String),
    Delay(String, u64),
}

struct State {
    counts: Vec<u32>,
    fault: Fault,
    in_flight: u32,
    last_activity: Instant,
}

/// Shared tally of the calls seen since the last `take`.
#[derive(Clone)]
pub struct Recorder(Arc<Mutex<State>>);

struct InFlight(Recorder);

impl Drop for InFlight {
    fn drop(&mut self) {
        let mut state = self.0.state();
        state.in_flight -= 1;
        state.last_activity = Instant::now();
    }
}

impl Recorder {
    pub fn new(routes: usize) -> Self {
        Recorder(Arc::new(Mutex::new(State {
            counts: vec![0; routes],
            fault: Fault::None,
            in_flight: 0,
            last_activity: Instant::now(),
        })))
    }

    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        // A poisoned lock only means another request panicked; the counts are still sound.
        self.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub fn set_fault(&self, fault: Fault) {
        self.state().fault = fault;
    }

    fn arrived(&self, route: usize) -> (InFlight, Fault) {
        let mut state = self.state();
        state.counts[route] = state.counts[route].saturating_add(1);
        state.in_flight += 1;
        state.last_activity = Instant::now();
        (InFlight(self.clone()), state.fault.clone())
    }

    /// Waits until no call has been active for `quiet`, so late retries are
    /// counted against the request that caused them.
    pub async fn settle(&self, quiet: Duration, limit: Duration) {
        let started = Instant::now();
        loop {
            {
                let state = self.state();
                if state.in_flight == 0 && state.last_activity.elapsed() >= quiet {
                    return;
                }
            }
            if started.elapsed() >= limit {
                return;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }

    pub fn take(&self) -> Vec<u32> {
        let mut state = self.state();
        let empty = vec![0; state.counts.len()];
        std::mem::replace(&mut state.counts, empty)
    }
}

pub struct Upstream {
    pub route: usize,
    pub target: String,
    /// Host header the service would normally receive, such as `orders:8000`.
    pub authority: String,
    pub local_port: u16,
    pub listen_port: u16,
}

fn status(code: StatusCode) -> Response<Full<Bytes>> {
    let mut response = Response::new(Full::new(Bytes::new()));
    *response.status_mut() = code;
    response
}

fn forwardable(headers: &HeaderMap) -> HeaderMap {
    headers
        .iter()
        .filter(|(name, _)| !HOP_BY_HOP.contains(&name.as_str()))
        .map(|(name, value)| (name.clone(), value.clone()))
        .collect()
}

async fn forward(
    request: Request<Incoming>,
    upstream: Arc<Upstream>,
    client: reqwest::Client,
) -> Response<Full<Bytes>> {
    let (parts, body) = request.into_parts();
    let Ok(body) = Limited::new(body, MAX_BODY).collect().await else {
        return status(StatusCode::PAYLOAD_TOO_LARGE);
    };
    let path = parts.uri.path_and_query().map_or("/", |p| p.as_str());
    let url = format!("http://127.0.0.1:{}{path}", upstream.local_port);
    let sent = client
        .request(parts.method, url)
        .headers(forwardable(&parts.headers))
        .header(HOST, &upstream.authority)
        .body(body.to_bytes())
        .send()
        .await;
    let Ok(mut reply) = sent else {
        return status(StatusCode::BAD_GATEWAY);
    };
    let code = reply.status();
    let headers = forwardable(reply.headers());
    let mut bytes = Vec::new();
    loop {
        match reply.chunk().await {
            Ok(Some(chunk)) if bytes.len() + chunk.len() <= MAX_BODY => bytes.extend_from_slice(&chunk),
            Ok(None) => break,
            _ => return status(StatusCode::BAD_GATEWAY),
        }
    }
    let mut response = Response::new(Full::new(Bytes::from(bytes)));
    *response.status_mut() = code;
    *response.headers_mut() = headers;
    response
}

async fn handle(
    request: Request<Incoming>,
    upstream: Arc<Upstream>,
    recorder: Recorder,
    client: reqwest::Client,
) -> Result<Response<Full<Bytes>>, Infallible> {
    // Containers address the proxy by this name; a web page in a browser cannot send it.
    let expected = format!("host.docker.internal:{}", upstream.listen_port);
    if request.headers().get(HOST).and_then(|h| h.to_str().ok()) != Some(expected.as_str()) {
        return Ok(status(StatusCode::FORBIDDEN));
    }
    let (guard, fault) = recorder.arrived(upstream.route);
    // A separate task, so a slow service still finishes its own work after the
    // caller gives up, as it would without the proxy.
    let task = tokio::spawn(async move {
        let _guard = guard;
        match fault {
            Fault::Error(target) if target == upstream.target => return status(StatusCode::SERVICE_UNAVAILABLE),
            Fault::Delay(target, ms) if target == upstream.target => {
                tokio::time::sleep(Duration::from_millis(ms)).await
            }
            _ => {}
        }
        forward(request, upstream, client).await
    });
    Ok(task.await.unwrap_or_else(|_| status(StatusCode::BAD_GATEWAY)))
}

/// Serves one route until the program ends.
pub async fn serve(listener: TcpListener, upstream: Upstream, recorder: Recorder, client: reqwest::Client) {
    let upstream = Arc::new(upstream);
    loop {
        let Ok((stream, _)) = listener.accept().await else {
            tokio::time::sleep(Duration::from_millis(50)).await;
            continue;
        };
        let (upstream, recorder, client) = (upstream.clone(), recorder.clone(), client.clone());
        tokio::spawn(async move {
            let service =
                service_fn(move |request| handle(request, upstream.clone(), recorder.clone(), client.clone()));
            let connection = http1::Builder::new()
                .timer(TokioTimer::new())
                .header_read_timeout(Duration::from_secs(10))
                .serve_connection(TokioIo::new(stream), service);
            // A caller that times out closes its connection; that is expected here.
            let _ = connection.await;
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn setup() -> (Recorder, u16, reqwest::Client) {
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let recorder = Recorder::new(1);
        let upstream = Upstream {
            route: 0,
            target: "orders".into(),
            authority: "orders:8000".into(),
            local_port: 9, // nothing listens here, so a forwarded call ends in 502
            listen_port: port,
        };
        tokio::spawn(serve(listener, upstream, recorder.clone(), client.clone()));
        (recorder, port, client)
    }

    async fn call(client: &reqwest::Client, port: u16, host: &str) -> u16 {
        let request = client.get(format!("http://127.0.0.1:{port}/x")).header(HOST, host);
        request.send().await.unwrap().status().as_u16()
    }

    #[tokio::test]
    async fn counts_calls_and_injects_faults() {
        let (recorder, port, client) = setup().await;
        let host = format!("host.docker.internal:{port}");
        assert_eq!(call(&client, port, &host).await, 502);
        recorder.set_fault(Fault::Error("orders".into()));
        assert_eq!(call(&client, port, &host).await, 503);
        recorder.settle(Duration::from_millis(10), Duration::from_secs(1)).await;
        assert_eq!(recorder.take(), vec![2]);
        assert_eq!(recorder.take(), vec![0]);
    }

    #[tokio::test]
    async fn ignores_callers_that_are_not_containers() {
        let (recorder, port, client) = setup().await;
        assert_eq!(call(&client, port, "evil.example").await, 403);
        assert_eq!(recorder.take(), vec![0]);
    }
}
