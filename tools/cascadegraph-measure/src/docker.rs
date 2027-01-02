//! `docker compose`, always run with an argument list (never a shell), with a
//! reduced environment, and with the generated configuration passed on stdin so
//! that no copy of your settings is written to disk.

use std::{path::Path, path::PathBuf, process::Stdio, time::Duration};

use serde_json::Value;
use tokio::{io::AsyncWriteExt, process::Command};

use crate::Result;

/// What Docker itself needs. Anything else from your shell stays out of the
/// containers unless you name it with --pass-env.
const KEPT: &[&str] = &[
    "PATH",
    "HOME",
    "USER",
    "TMPDIR",
    "LANG",
    "TERM",
    "DOCKER_HOST",
    "DOCKER_CONTEXT",
    "DOCKER_CONFIG",
    "DOCKER_CERT_PATH",
    "DOCKER_TLS_VERIFY",
    "XDG_CONFIG_HOME",
    "XDG_RUNTIME_DIR",
];

pub struct Project {
    pub name: String,
    pub directory: PathBuf,
    environment: Vec<(String, std::ffi::OsString)>,
}

impl Project {
    pub fn new(name: String, directory: PathBuf, pass_env: &[String]) -> Self {
        let environment = KEPT
            .iter()
            .map(|k| k.to_string())
            .chain(pass_env.iter().cloned())
            .filter_map(|k| std::env::var_os(&k).map(|v| (k, v)))
            .collect();
        Project {
            name,
            directory,
            environment,
        }
    }

    /// `docker` with the reduced environment.
    pub fn docker(&self) -> Command {
        let mut command = Command::new("docker");
        command
            .env_clear()
            .envs(self.environment.iter().map(|(k, v)| (k, v)))
            .kill_on_drop(true);
        command
    }

    /// Fails before anything is asked or a code is shown if Docker is not running.
    pub async fn ready(&self) -> Result<()> {
        let mut command = self.docker();
        command
            .args(["version", "--format", "{{.Server.Version}}"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        match tokio::time::timeout(Duration::from_secs(30), command.status()).await {
            Ok(Ok(status)) if status.success() => Ok(()),
            Ok(Err(error)) => Err(format!("could not run docker; is Docker Desktop installed? ({error})")),
            _ => Err("Docker is not running. Start Docker Desktop, then run this again.".into()),
        }
    }

    fn command(&self, file: &Path) -> Command {
        let mut command = self.docker();
        command
            .args(["compose", "--project-name", &self.name, "--project-directory"])
            .arg(&self.directory)
            .arg("--file")
            .arg(file);
        command
    }

    /// The configuration as Compose understands it, with variables filled in.
    pub async fn config(&self, file: &Path) -> Result<Value> {
        let output = self
            .command(file)
            .args(["config", "--format", "json"])
            .stdin(Stdio::null())
            .output()
            .await
            .map_err(|e| format!("could not run docker; is Docker Desktop installed and running? ({e})"))?;
        if !output.status.success() {
            return Err(format!(
                "docker compose could not read the file:\n{}\n(if a variable is missing, add it to .env or use --pass-env NAME)",
                String::from_utf8_lossy(&output.stderr).trim()
            ));
        }
        serde_json::from_slice(&output.stdout).map_err(|e| format!("unexpected output from docker compose: {e}"))
    }

    async fn run(&self, config: &Value, arguments: &[&str]) -> Result<()> {
        let mut command = self.command(Path::new("-"));
        command.args(arguments).stdin(Stdio::piped());
        // A second Ctrl+C must not stop the clean-up half way.
        if arguments[0] == "down" {
            command.process_group(0);
        }
        let mut child = command.spawn().map_err(|e| format!("could not run docker: {e}"))?;
        let text = serde_json::to_vec(config).map_err(|e| e.to_string())?;
        let mut stdin = child.stdin.take().ok_or("docker did not accept input")?;
        stdin
            .write_all(&text)
            .await
            .map_err(|e| format!("could not pass the configuration to docker: {e}"))?;
        drop(stdin);
        match child.wait().await {
            Ok(status) if status.success() => Ok(()),
            _ => Err(format!("docker compose {} failed", arguments[0])),
        }
    }

    pub async fn up(&self, config: &Value) -> Result<()> {
        self.run(
            config,
            &["up", "--detach", "--build", "--wait", "--wait-timeout", "180"],
        )
        .await
    }

    /// Removes only what this run created: the project name is unique and shared
    /// volumes were refused beforehand.
    pub async fn down(&self, config: &Value) -> Result<()> {
        self.run(config, &["down", "--volumes", "--remove-orphans", "--rmi", "local"])
            .await
            .map_err(|e| {
                format!(
                    "{e}; remove leftovers with: docker compose -p {} down --volumes",
                    self.name
                )
            })
    }
}
