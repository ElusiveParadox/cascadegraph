//! The connection to CascadeGraph. The web page can only choose how much load to
//! send and which known service fails; what runs, and which path is requested,
//! is fixed on this computer.

use std::time::Duration;

use reqwest::{
    header::{AUTHORIZATION, CONTENT_TYPE},
    StatusCode, Url,
};
use serde::{de::DeserializeOwned, Deserialize, Serialize};

use crate::{report::JobResult, Result};

const MAX_REPLY: usize = 64 * 1024;

#[derive(Serialize)]
pub struct Hello<'a> {
    pub tool_version: &'a str,
    pub entry_service: &'a str,
    pub targets: &'a [String],
    pub callers: &'a [String],
}

#[derive(Deserialize)]
pub struct Job {
    pub id: String,
    pub kind: String,
    pub requests: u32,
    pub concurrency: u32,
    pub fault: String,
    pub target: Option<String>,
    pub delay_ms: Option<u64>,
}

#[derive(Deserialize)]
struct Started {
    code: String,
    secret: String,
}

#[derive(Deserialize)]
struct Connected {
    token: Option<String>,
    expires_in: Option<u64>,
}

#[derive(Deserialize)]
struct Resumed {
    expires_in: u64,
}

#[derive(Deserialize)]
struct Work {
    job: Option<Job>,
}

pub enum Trouble {
    /// Disconnected from the web page or by `cg uninstall`, or expired.
    Ended,
    Temporary(String),
}

/// A code shown in the terminal, waiting to be typed into the web page.
pub struct Login {
    pub code: String,
    secret: String,
    session: Session,
}

pub struct Session {
    client: reqwest::Client,
    server: Url,
    token: String,
}

/// Text from the server is shown without control characters, so it cannot drive the terminal.
pub fn printable(text: &str) -> String {
    text.chars().filter(|c| !c.is_control()).take(300).collect()
}

async fn body(mut reply: reqwest::Response) -> Vec<u8> {
    let mut bytes = Vec::new();
    while let Ok(Some(chunk)) = reply.chunk().await {
        if bytes.len() + chunk.len() > MAX_REPLY {
            break;
        }
        bytes.extend_from_slice(&chunk);
    }
    bytes
}

async fn parsed<T: DeserializeOwned>(reply: reqwest::Response) -> Result<T> {
    serde_json::from_slice(&body(reply).await).map_err(|_| "unexpected reply from the server".into())
}

async fn refusal(reply: reqwest::Response) -> String {
    let status = reply.status();
    format!(
        "the server refused ({status}): {}",
        printable(&String::from_utf8_lossy(&body(reply).await))
    )
}

impl Session {
    async fn post(&self, path: &str, token: &str, json: Option<Vec<u8>>) -> Result<reqwest::Response> {
        let url = self.server.join(path).map_err(|e| e.to_string())?;
        let mut request = self.client.post(url);
        if !token.is_empty() {
            request = request.header(AUTHORIZATION, format!("Bearer {token}"));
        }
        if let Some(json) = json {
            request = request.header(CONTENT_TYPE, "application/json").body(json);
        }
        request
            .send()
            .await
            .map_err(|e| format!("cannot reach the server: {}", e.without_url()))
    }

    fn new(server: &Url) -> Result<Session> {
        let client = reqwest::Client::builder()
            .https_only(server.scheme() == "https")
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            // A free host may need to wake up first.
            .timeout(Duration::from_secs(90))
            .build()
            .map_err(|e| format!("could not set up HTTPS: {e}"))?;
        Ok(Session {
            client,
            server: server.clone(),
            token: String::new(),
        })
    }

    pub fn token(&self) -> &str {
        &self.token
    }

    /// A saved connection and the seconds it has left, or `None` once it has ended.
    pub async fn resume(server: &Url, token: &str) -> Result<Option<(Session, u64)>> {
        let mut session = Session::new(server)?;
        session.token = token.into();
        let reply = session.post("api/v1/agent/session", &session.token, None).await?;
        match reply.status() {
            StatusCode::UNAUTHORIZED => Ok(None),
            status if status.is_success() => {
                let left = parsed::<Resumed>(reply).await?.expires_in;
                Ok(Some((session, left)))
            }
            _ => Err(refusal(reply).await),
        }
    }

    /// Ends a saved connection. One that has already ended counts as done.
    pub async fn disconnect(server: &Url, token: &str) -> Result<()> {
        let session = Session::new(server)?;
        let reply = session.post("api/v1/agent/disconnect", token, None).await?;
        match reply.status() {
            StatusCode::UNAUTHORIZED => Ok(()),
            status if status.is_success() => Ok(()),
            _ => Err(refusal(reply).await),
        }
    }

    /// Asks for a code. Only service names and the tool's version are sent.
    pub async fn login(server: &Url, hello: &Hello<'_>) -> Result<Login> {
        let session = Session::new(server)?;
        let json = serde_json::to_vec(hello).map_err(|e| e.to_string())?;
        let reply = session.post("api/v1/agent/login", "", Some(json)).await?;
        if !reply.status().is_success() {
            return Err(refusal(reply).await);
        }
        let started = parsed::<Started>(reply).await?;
        Ok(Login {
            code: printable(&started.code),
            secret: format!("{}.{}", started.code, started.secret),
            session,
        })
    }

    pub async fn poll(&self) -> std::result::Result<Option<Job>, Trouble> {
        let reply = self
            .post("api/v1/agent/poll", &self.token, None)
            .await
            .map_err(Trouble::Temporary)?;
        match reply.status() {
            StatusCode::UNAUTHORIZED => Err(Trouble::Ended),
            status if status.is_success() => Ok(parsed::<Work>(reply).await.map_err(Trouble::Temporary)?.job),
            _ => Err(Trouble::Temporary(refusal(reply).await)),
        }
    }

    /// Tries a few times, so a sleeping or busy server does not lose a finished test.
    pub async fn send(&self, result: &JobResult) -> Result<()> {
        let json = serde_json::to_vec(result).map_err(|e| e.to_string())?;
        self.deliver("api/v1/agent/results", json).await
    }

    /// The analysis made on this computer: results only, never source.
    pub async fn send_report(&self, report: Vec<u8>) -> Result<()> {
        self.deliver("api/v1/agent/analysis", report).await
    }

    async fn deliver(&self, path: &str, json: Vec<u8>) -> Result<()> {
        let mut last = String::new();
        for attempt in 0..4 {
            if attempt > 0 {
                tokio::time::sleep(Duration::from_secs(5)).await;
            }
            match self.post(path, &self.token, Some(json.clone())).await {
                Ok(reply) if reply.status().is_success() => return Ok(()),
                Ok(reply) => {
                    let retry = reply.status().is_server_error() || reply.status() == StatusCode::TOO_MANY_REQUESTS;
                    last = refusal(reply).await;
                    if !retry {
                        break;
                    }
                }
                Err(error) => last = error,
            }
        }
        Err(last)
    }
}

impl Login {
    /// Waits for the code to be entered. Returns the connection and the seconds it lasts.
    pub async fn wait(self, every: Duration, patience: u32) -> Result<(Session, u64)> {
        let Login {
            secret, mut session, ..
        } = self;
        let mut failures = 0;
        loop {
            tokio::time::sleep(every).await;
            let error = match session.post("api/v1/agent/login/status", &secret, None).await {
                Ok(reply) if reply.status() == StatusCode::UNAUTHORIZED => {
                    return Err("the code expired before it was entered; run cg login again".into());
                }
                Ok(reply) if reply.status().is_success() => match parsed::<Connected>(reply).await {
                    Ok(Connected {
                        token: Some(token),
                        expires_in,
                    }) => {
                        session.token = token;
                        return Ok((session, expires_in.unwrap_or(u64::MAX)));
                    }
                    Ok(Connected { token: None, .. }) => {
                        failures = 0;
                        continue;
                    }
                    Err(error) => error,
                },
                Ok(reply) => refusal(reply).await,
                Err(error) => error,
            };
            failures += 1;
            if failures >= patience {
                return Err(error);
            }
        }
    }
}
