//! Command-line options. Every value is validated before anything runs.

use std::path::PathBuf;

use reqwest::Url;

use crate::Result;

pub const HELP: &str = "\
cascadegraph-measure: test how your services really behave when one of them fails.

Run it in your project folder, with Docker Desktop running.

Connect to CascadeGraph and start tests from its Measure tab:

  cascadegraph-measure connect --server URL --code CODE --path /checkout/1

Or count retries here, without sending anything:

  cascadegraph-measure --path /checkout/1 [--requests N] [--delay SERVICE=MS]

  --path PATH          GET request to send to your entry service (required)
  --entry SERVICE      service that receives it (guessed when only one fits)
  --entry-port PORT    its port inside the container (guessed from the Compose file)
  --compose FILE       Compose file (default: the one in this folder)
  --pass-env NAME      let the Compose file read this shell variable (repeatable)
  --server URL         CascadeGraph address (connect)
  --code CODE          one-time code from its Measure tab (connect)
  --requests N         requests per scenario, 1-20 (default 5; not with connect)
  --delay SERVICE=MS   also delay SERVICE by 1-10000 ms (not with connect)
  --version, --help

It builds and runs YOUR project's code on this computer, so use it only on code you trust.
Source code, request paths, headers, bodies and environment values are never sent.";

pub struct Options {
    pub path: String,
    pub entry: Option<String>,
    pub entry_port: Option<u16>,
    pub compose: Option<PathBuf>,
    pub requests: u32,
    pub delay: Option<(String, u64)>,
    pub pass_env: Vec<String>,
    pub connection: Option<Connection>,
}

pub struct Connection {
    pub server: Url,
    pub code: String,
}

pub enum Command {
    Help,
    Version,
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

/// HTTPS only; plain HTTP is accepted for a CascadeGraph running on this computer.
fn server_url(value: &str) -> Result<Url> {
    let url = Url::parse(value).map_err(|_| "--server is not a valid address")?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if !(url.scheme() == "https" || url.scheme() == "http" && local) {
        return Err("--server must use https:// (http:// only for localhost)".into());
    }
    if !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("--server must be just the site address, such as https://example.com".into());
    }
    Ok(url)
}

pub fn parse(args: impl Iterator<Item = String>) -> Result<Command> {
    let mut args = args.peekable();
    let (mut path, mut entry, mut entry_port, mut compose) = (None, None, None, None);
    let (mut requests, mut delay, mut pass_env) = (None, None, Vec::new());
    let (mut server, mut code) = (None, None);
    let connect = args.next_if(|a| a == "connect").is_some();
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
            "--code" => code = Some(value()?),
            other => return Err(format!("unknown option {other:?}; see --help")),
        }
    }
    let path = path.ok_or("--path is required, for example --path /checkout/1")?;
    if !path.starts_with('/') || path.len() > 512 || !path.bytes().all(|b| b.is_ascii_graphic()) {
        return Err("--path must start with / and contain no spaces".into());
    }
    if entry.as_deref().is_some_and(|name| !is_service_name(name)) {
        return Err("--entry is not a service name".into());
    }
    let connection = match (connect, server, code) {
        (false, None, None) => None,
        (false, ..) => return Err("--server and --code belong to the connect command".into()),
        (true, Some(server), Some(code)) => {
            if !(20..=200).contains(&code.len())
                || !code.bytes().all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
            {
                return Err("--code is not a CascadeGraph code".into());
            }
            Some(Connection { server, code })
        }
        (true, ..) => return Err("connect needs --server and --code; copy the command from the Measure tab".into()),
    };
    if connection.is_some() && (requests.is_some() || delay.is_some()) {
        return Err("with connect, choose --requests and --delay on the Measure tab".into());
    }
    Ok(Command::Run(Box::new(Options {
        path,
        entry,
        entry_port,
        compose,
        requests: requests.unwrap_or(5),
        delay,
        pass_env,
        connection,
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
        assert!(run(&[
            "connect",
            "--path",
            "/x",
            "--server",
            "https://example.com",
            "--code",
            "abc"
        ])
        .is_err());
        assert!(run(&["--path", "/x", "--surprise"]).is_err());
    }

    #[test]
    fn only_connect_takes_a_server_and_code() {
        let code: &str = "a".repeat(30).leak();
        let server = ["--server", "https://example.com", "--code", code, "--path", "/x"];
        let connect: Vec<&str> = std::iter::once("connect").chain(server).collect();
        let Ok(Command::Run(options)) = run(&connect) else {
            panic!("should parse")
        };
        assert!(options.connection.is_some());
        assert!(run(&server).is_err());
        assert!(run(&["connect", "--path", "/x"]).is_err());
        assert!(run(&[&connect[..], &["--requests", "3"]].concat()).is_err());
    }
}
