//! The connection to CascadeGraph. The web page can only choose how much load to
//! send and which known service fails; what runs, and which path is requested,
//! is fixed on this computer.

use std::time::Duration;

use reqwest::{
    header::{AUTHORIZATION, CONTENT_TYPE},
    StatusCode, Url,
};
use serde::{de::DeserializeOwned, Deserialize, Serialize};

use crate::{options::Connection, report::JobResult, Result};

const MAX_REPLY: usize = 64 * 1024;

#[derive(Serialize)]
pub struct Hello<'a> {
    pub tool_version: &'a str,
    pub entry_service: &'a str,
    pub targets: &'a [String],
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
struct Connected {
    token: String,
}

#[derive(Deserialize)]
struct Work {
    job: Option<Job>,
}

pub enum Trouble {
    /// Disconnected from the web page, or expired.
    Ended,
    Temporary(String),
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
        let mut request = self.client.post(url).header(AUTHORIZATION, format!("Bearer {token}"));
        if let Some(json) = json {
            request = request.header(CONTENT_TYPE, "application/json").body(json);
        }
        request
            .send()
            .await
            .map_err(|e| format!("cannot reach the server: {}", e.without_url()))
    }

    /// Exchanges the one-time code for a connection token, kept only in memory.
    pub async fn connect(connection: &Connection, hello: &Hello<'_>) -> Result<Self> {
        let client = reqwest::Client::builder()
            .https_only(connection.server.scheme() == "https")
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            // A free host may need to wake up first.
            .timeout(Duration::from_secs(90))
            .build()
            .map_err(|e| format!("could not set up HTTPS: {e}"))?;
        let mut session = Session {
            client,
            server: connection.server.clone(),
            token: String::new(),
        };
        let json = serde_json::to_vec(hello).map_err(|e| e.to_string())?;
        let reply = session
            .post("api/v1/agent/connect", &connection.code, Some(json))
            .await?;
        if !reply.status().is_success() {
            return Err(refusal(reply).await);
        }
        session.token = parsed::<Connected>(reply).await?.token;
        Ok(session)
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
        let mut last = String::new();
        for attempt in 0..4 {
            if attempt > 0 {
                tokio::time::sleep(Duration::from_secs(5)).await;
            }
            match self.post("api/v1/agent/results", &self.token, Some(json.clone())).await {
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

    pub async fn disconnect(&self) {
        // Best effort: the server also forgets a silent tool.
        let request = self.post("api/v1/agent/disconnect", &self.token, None);
        let _ = tokio::time::timeout(Duration::from_secs(5), request).await;
    }
}
