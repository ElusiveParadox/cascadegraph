//! Reads the project on this computer so the web page can show its service graph,
//! retry policies and security findings.
//!
//! The analyzer is the server's own Python code. It runs in a container with no
//! network and the project folder mounted read-only, and prints results that hold
//! no source text. Only those results are sent.

use std::{fs, path::Path, path::PathBuf, process::Stdio, time::Duration};

use tokio::{io::AsyncReadExt, process::Command};

use crate::Result;

macro_rules! module {
    ($name:literal) => {
        (
            $name,
            include_str!(concat!("../../../src/cascadegraph_runtime/", $name)),
        )
    };
}

const MODULES: &[(&str, &str)] = &[
    module!("ai_connection.py"),
    module!("analysis.py"),
    module!("custom_loop.py"),
    module!("local_analysis.py"),
    module!("models.py"),
    module!("parsers.py"),
    module!("security.py"),
    module!("security_checks.py"),
];
const REQUIREMENTS: &str = include_str!("../analyzer-requirements.txt");
const DOCKERFILE: &str = "\
FROM python:3.13.12-slim@sha256:f1927c75e81efd1e091dbd64b6c0ecaa5630b38635a3d1c04034ac636e1f94c8
COPY requirements.txt /opt/analyzer/
RUN pip install --no-cache-dir --require-hashes --only-binary :all: -r /opt/analyzer/requirements.txt
COPY cascadegraph_runtime /opt/analyzer/cascadegraph_runtime
WORKDIR /opt/analyzer
ENV PYTHONDONTWRITEBYTECODE=1
ENTRYPOINT [\"python\", \"-m\", \"cascadegraph_runtime.local_analysis\", \"/project\"]
";
const MAX_REPORT: u64 = 512 * 1024;
const BUILD_LIMIT: Duration = Duration::from_secs(300);
const RUN_LIMIT: Duration = Duration::from_secs(90);

/// A temporary folder that is removed again, holding only the analyzer itself.
struct Context(PathBuf);

impl Context {
    fn new(name: &str) -> Result<Self> {
        let failed = |e: std::io::Error| format!("cannot write temporary files: {e}");
        let context = Context(std::env::temp_dir().join(name));
        // Fails if it exists, so nothing put there by someone else is built.
        fs::create_dir(&context.0).map_err(failed)?;
        let package = context.0.join("cascadegraph_runtime");
        fs::create_dir(&package).map_err(failed)?;
        fs::write(package.join("__init__.py"), "").map_err(failed)?;
        for (file, source) in MODULES {
            fs::write(package.join(file), source).map_err(failed)?;
        }
        fs::write(context.0.join("requirements.txt"), REQUIREMENTS).map_err(failed)?;
        fs::write(context.0.join("Dockerfile"), DOCKERFILE).map_err(failed)?;
        Ok(context)
    }
}

impl Drop for Context {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// `--mount` takes comma-separated fields, so a folder name must not add one.
fn mount(directory: &Path) -> Result<String> {
    match directory.to_str() {
        Some(path) if !path.contains([',', '"', '\n']) => {
            Ok(format!("type=bind,source={path},target=/project,readonly"))
        }
        _ => Err("this folder's name cannot be shared with Docker".into()),
    }
}

/// Runs the analyzer as the folder's owner, with no network, and returns its report.
fn arguments(mount: &str, owner: &str, name: &str, image: &str, compose: &str, calls: &[String]) -> Vec<String> {
    [
        "run",
        "--rm",
        "--name",
        name,
        "--network",
        "none",
        "--read-only",
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges",
        "--memory",
        "1g",
        "--pids-limit",
        "64",
        "--user",
        owner,
        "--mount",
        mount,
        image,
        compose,
    ]
    .into_iter()
    .map(String::from)
    .chain(calls.iter().cloned())
    .collect()
}

async fn build(docker: &dyn Fn() -> Command, name: &str, image: &str) -> Result<()> {
    let context = Context::new(name)?;
    let mut command = docker();
    command
        .args(["build", "--quiet", "--tag", image])
        .arg(&context.0)
        .stdin(Stdio::null())
        .stdout(Stdio::null());
    match tokio::time::timeout(BUILD_LIMIT, command.status()).await {
        Ok(Ok(status)) if status.success() => Ok(()),
        _ => Err("Docker could not build the analyzer".into()),
    }
}

/// The report, as the JSON the server expects.
pub async fn report(docker: &dyn Fn() -> Command, name: &str, compose: &Path, calls: &[String]) -> Result<Vec<u8>> {
    let directory = compose.parent().ok_or("the Compose file has no folder")?;
    let file = compose
        .file_name()
        .and_then(|f| f.to_str())
        .ok_or("the Compose file's name cannot be read")?;
    let mount = mount(directory)?;
    let owner = fs::metadata(directory)
        .map(|m| {
            use std::os::unix::fs::MetadataExt;
            format!("{}:{}", m.uid(), m.gid())
        })
        .map_err(|e| format!("cannot read this folder: {e}"))?;
    let image = format!("cascadegraph-analyzer:{}", env!("CARGO_PKG_VERSION"));
    build(docker, name, &image).await?;

    let mut command = docker();
    command
        .args(arguments(&mount, &owner, name, &image, file, calls))
        .stdin(Stdio::null())
        .stdout(Stdio::piped());
    let mut child = command.spawn().map_err(|e| format!("could not run docker: {e}"))?;
    let mut stdout = child.stdout.take().ok_or("docker gave no output")?;
    let work = async {
        let mut output = Vec::new();
        (&mut stdout)
            .take(MAX_REPORT + 1)
            .read_to_end(&mut output)
            .await
            .map_err(|e| e.to_string())?;
        if output.len() as u64 > MAX_REPORT {
            return Err("the results are too large to send".to_string());
        }
        match child.wait().await {
            Ok(status) if status.success() => Ok(output),
            _ => Err("the analyzer stopped with an error".into()),
        }
    };
    let outcome = tokio::time::timeout(RUN_LIMIT, work)
        .await
        .unwrap_or_else(|_| Err("reading the project took too long".into()));
    if outcome.is_err() {
        // Stopping the docker command does not stop its container.
        let mut remove = docker();
        let _ = remove
            .args(["rm", "--force", name])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .await;
    }
    outcome
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_analyzer_has_no_network_and_cannot_write_the_project() {
        let mount = mount(Path::new("/home/a/shop")).unwrap();
        assert!(mount.ends_with(",readonly"));
        let run = arguments(&mount, "501:20", "n", "image", "compose.yaml", &["a>b".into()]).join(" ");
        assert!(run.contains("--network none --read-only --cap-drop ALL"));
        assert!(run.ends_with("image compose.yaml a>b"));
        assert!(super::mount(Path::new("/tmp/x,target=/etc")).is_err());
    }

    #[test]
    fn the_build_folder_is_removed_again() {
        let name = format!("cgm-test-{}", std::process::id());
        let path = {
            let context = Context::new(&name).unwrap();
            assert!(context.0.join("cascadegraph_runtime/local_analysis.py").is_file());
            assert!(Context::new(&name).is_err());
            context.0.clone()
        };
        assert!(!path.exists());
    }
}
