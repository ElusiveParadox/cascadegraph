//! Reads the normalized Compose configuration, refuses what could harm this
//! computer, and builds the throwaway configuration that is actually started.
//!
//! The checks are allowlists: a setting this file does not know is refused.

use std::path::Path;

use reqwest::Url;
use serde_json::{json, Map, Value};

use crate::{options::is_service_name, Result};

const SERVICE_KEYS: &[&str] = &[
    "annotations",
    "attach",
    "build",
    "cap_drop",
    "command",
    "configs",
    "container_name",
    "cpus",
    "cpu_shares",
    "depends_on",
    "deploy",
    "domainname",
    "entrypoint",
    "environment",
    "env_file",
    "expose",
    "healthcheck",
    "hostname",
    "image",
    "init",
    "labels",
    "logging",
    "mem_limit",
    "mem_reservation",
    "memswap_limit",
    "networks",
    "platform",
    "ports",
    "profiles",
    "pull_policy",
    "read_only",
    "restart",
    "secrets",
    "security_opt",
    "shm_size",
    "stdin_open",
    "stop_grace_period",
    "stop_signal",
    "tmpfs",
    "tty",
    "ulimits",
    "user",
    "volumes",
    "working_dir",
];
const BUILD_KEYS: &[&str] = &[
    "additional_contexts",
    "args",
    "cache_from",
    "context",
    "dockerfile",
    "dockerfile_inline",
    "labels",
    "no_cache",
    "platforms",
    "pull",
    "target",
];

/// One `*_URL` setting that points from one service at another.
#[derive(Debug, Clone, PartialEq)]
pub struct Route {
    pub caller: String,
    pub variable: String,
    pub target: String,
    pub port: u16,
    /// Path or query that followed the address, kept when the address is replaced.
    pub suffix: String,
}

fn inside(path: &str, project_dir: &Path) -> bool {
    // Canonical on both sides, so a symlink or `..` cannot point outside.
    Path::new(path)
        .canonicalize()
        .is_ok_and(|real| real.starts_with(project_dir))
}

fn entries<'a>(value: &'a Value, key: &str) -> impl Iterator<Item = (&'a String, &'a Value)> {
    value.get(key).and_then(Value::as_object).into_iter().flatten()
}

fn unset(value: &Value) -> bool {
    match value {
        Value::Null | Value::Bool(false) => true,
        Value::Array(items) => items.is_empty(),
        Value::Object(items) => items.is_empty(),
        _ => false,
    }
}

fn check_build(name: &str, build: &Value, project_dir: &Path, problems: &mut Vec<String>) {
    let Some(build) = build.as_object() else { return };
    for (key, value) in build {
        if !BUILD_KEYS.contains(&key.as_str()) && !unset(value) {
            problems.push(format!("{name}: build.{key} is not allowed"));
        }
    }
    let contexts = build.get("context").into_iter().chain(
        build
            .get("additional_contexts")
            .and_then(Value::as_object)
            .into_iter()
            .flat_map(Map::values),
    );
    for context in contexts.filter_map(Value::as_str) {
        if !context.starts_with("docker-image://") && !inside(context, project_dir) {
            problems.push(format!(
                "{name}: build context {context:?} is outside the project folder"
            ));
        }
    }
}

fn check_service(name: &str, service: &Value, project_dir: &Path, problems: &mut Vec<String>) {
    for (key, value) in service.as_object().into_iter().flatten() {
        if !SERVICE_KEYS.contains(&key.as_str()) && !key.starts_with("x-") && !unset(value) {
            problems.push(format!(
                "{name}: \"{key}\" can give a container control of this computer or is not supported"
            ));
        }
    }
    check_build(name, &service["build"], project_dir, problems);
    for option in service["security_opt"].as_array().into_iter().flatten() {
        if !option.as_str().is_some_and(|o| o.starts_with("no-new-privileges")) {
            problems.push(format!("{name}: security_opt {option} is not allowed"));
        }
    }
    for gpu in service["deploy"]["resources"]["reservations"]["devices"]
        .as_array()
        .into_iter()
        .flatten()
    {
        problems.push(format!("{name}: device reservation {gpu} is not allowed"));
    }
    for volume in service["volumes"].as_array().into_iter().flatten() {
        match volume["type"].as_str() {
            Some("volume" | "tmpfs") => {}
            Some("bind") => {
                let source = volume["source"].as_str().unwrap_or_default();
                if !inside(source, project_dir) {
                    problems.push(format!(
                        "{name}: mounts {source:?}, which is outside the project folder"
                    ));
                }
            }
            _ => problems.push(format!("{name}: unsupported volume mount")),
        }
    }
}

/// Volumes, networks, secrets and configs must be private to this throwaway run,
/// because they are deleted afterwards and must never be your real ones.
fn check_shared(config: &Value, project: &str, project_dir: &Path, problems: &mut Vec<String>) {
    for (kind, allowed) in [
        ("volumes", &["name", "labels"][..]),
        ("networks", &["name", "labels", "driver", "ipam", "internal"][..]),
        ("secrets", &["name", "labels", "file", "environment"][..]),
        ("configs", &["name", "labels", "file", "environment", "content"][..]),
    ] {
        for (key, item) in entries(config, kind) {
            for (setting, value) in item.as_object().into_iter().flatten() {
                if !allowed.contains(&setting.as_str()) && !setting.starts_with("x-") && !unset(value) {
                    problems.push(format!("{kind}.{key}: \"{setting}\" is not supported"));
                }
            }
            let expected = format!("{project}_{key}");
            if item["name"].as_str().is_some_and(|n| n != expected) {
                problems.push(format!("{kind}.{key}: has a fixed name, so it could be your real data"));
            }
            if item["driver"].as_str().is_some_and(|d| d != "bridge" && d != "default") {
                problems.push(format!("{kind}.{key}: driver {} is not allowed", item["driver"]));
            }
            if let Some(file) = item["file"].as_str() {
                if !inside(file, project_dir) {
                    problems.push(format!("{kind}.{key}: reads a file outside the project folder"));
                }
            }
        }
    }
}

/// Every reason this configuration will not be started. Empty means it may run.
pub fn problems(config: &Value, project: &str, project_dir: &Path) -> Vec<String> {
    let mut problems = Vec::new();
    for (key, value) in config.as_object().into_iter().flatten() {
        if !["name", "services", "networks", "volumes", "secrets", "configs"].contains(&key.as_str())
            && !key.starts_with("x-")
            && !unset(value)
        {
            problems.push(format!("top-level \"{key}\" is not supported"));
        }
    }
    for (name, service) in entries(config, "services") {
        if !is_service_name(name) {
            problems.push(format!("service name {name:?} is not supported"));
        }
        check_service(name, service, project_dir, &mut problems);
    }
    check_shared(config, project, project_dir, &mut problems);
    problems
}

/// Settings such as `ORDERS_URL: http://orders:8000` are the calls we can observe.
pub fn routes(config: &Value) -> Vec<Route> {
    let mut found = Vec::new();
    for (caller, service) in entries(config, "services") {
        for (variable, value) in entries(service, "environment") {
            let Some(text) = value.as_str() else { continue };
            if !variable.ends_with("_URL") {
                continue;
            }
            let Ok(url) = Url::parse(text) else { continue };
            if url.scheme() != "http" || !url.username().is_empty() || url.password().is_some() {
                continue;
            }
            let Some(host) = url.host_str() else { continue };
            let target = entries(config, "services")
                .map(|(n, _)| n)
                .find(|n| n.eq_ignore_ascii_case(host));
            let (Some(target), Some(port)) = (target, url.port_or_known_default()) else {
                continue;
            };
            if target == caller {
                continue;
            }
            let after_scheme = &text[text.find("://").map_or(0, |i| i + 3)..];
            let suffix = after_scheme.find(['/', '?']).map_or("", |i| &after_scheme[i..]);
            found.push(Route {
                caller: caller.clone(),
                variable: variable.clone(),
                target: target.clone(),
                port,
                suffix: suffix.to_string(),
            });
        }
    }
    found
}

/// The one service that calls others and is not called itself, or the named one.
pub fn entry(config: &Value, routes: &[Route], named: Option<&str>) -> Result<String> {
    if let Some(name) = named {
        return if config["services"].get(name).is_some() {
            Ok(name.to_string())
        } else {
            Err(format!("there is no service called {name}"))
        };
    }
    let mut roots: Vec<&String> = routes
        .iter()
        .map(|r| &r.caller)
        .filter(|c| routes.iter().all(|r| &r.target != *c))
        .collect();
    roots.sort();
    roots.dedup();
    match roots[..] {
        [only] => Ok(only.clone()),
        _ => Err("could not tell which service receives your request; add --entry SERVICE".into()),
    }
}

pub fn container_port(config: &Value, service: &str) -> Option<u16> {
    let service = &config["services"][service];
    let published = service["ports"]
        .as_array()
        .and_then(|p| p.first())
        .and_then(|p| p["target"].as_u64());
    let exposed = service["expose"]
        .as_array()
        .and_then(|p| p.first())
        .and_then(Value::as_str)
        .and_then(|p| p.split('/').next()?.parse().ok());
    published.or(exposed).and_then(|p| u16::try_from(p).ok())
}

/// The configuration that is started: nothing published beyond this computer,
/// nothing that reuses your container names or image tags, and each observed
/// address pointed at its local counter.
///
/// `published` lists (service, container port, port on 127.0.0.1) and
/// `counters` gives the local port that counts each route.
pub fn rewrite(config: &Value, published: &[(String, u16, u16)], routes: &[Route], counters: &[u16]) -> Value {
    let mut config = config.clone();
    if let Some(services) = config["services"].as_object_mut() {
        for (name, service) in services {
            let Some(service) = service.as_object_mut() else {
                continue;
            };
            service.remove("ports");
            service.remove("container_name");
            service.remove("restart");
            if service.get("build").is_some_and(|b| !b.is_null()) {
                service.remove("image");
            }
            let ports: Vec<Value> = published
                .iter()
                .filter(|(n, _, _)| n == name)
                .map(|(_, target, host)| json!({"target": target, "published": host.to_string(), "host_ip": "127.0.0.1", "protocol": "tcp"}))
                .collect();
            if !ports.is_empty() {
                service.insert("ports".into(), Value::Array(ports));
            }
        }
    }
    for (route, counter) in routes.iter().zip(counters) {
        config["services"][&route.caller]["environment"][&route.variable] =
            Value::String(format!("http://host.docker.internal:{counter}{}", route.suffix));
    }
    config
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir() -> std::path::PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).canonicalize().unwrap()
    }

    fn shop() -> Value {
        json!({
            "name": "cgm",
            "services": {
                "gateway": {"build": {"context": dir()}, "image": "mine:latest", "container_name": "gw",
                            "ports": [{"target": 8000, "published": "80"}],
                            "environment": {"ORDERS_URL": "http://orders:9000/v1", "DATABASE_URL": "postgresql://db:5432/x",
                                            "OTHER_URL": "https://example.com"}},
                "orders": {"image": "python:3", "expose": ["9000"], "environment": {"SELF_URL": "http://orders:9000"}},
                "db": {"image": "postgres:17", "volumes": [{"type": "volume", "source": "data", "target": "/d"}]}
            },
            "networks": {"default": {"name": "cgm_default", "ipam": {}}},
            "volumes": {"data": {"name": "cgm_data"}}
        })
    }

    #[test]
    fn finds_only_calls_between_services() {
        let routes = routes(&shop());
        assert_eq!(routes.len(), 1);
        assert_eq!(
            (routes[0].caller.as_str(), routes[0].target.as_str(), routes[0].port),
            ("gateway", "orders", 9000)
        );
        assert_eq!(routes[0].suffix, "/v1");
        assert_eq!(entry(&shop(), &routes, None).unwrap(), "gateway");
        assert_eq!(container_port(&shop(), "gateway"), Some(8000));
        assert_eq!(container_port(&shop(), "orders"), Some(9000));
    }

    #[test]
    fn rewrites_without_exposing_or_reusing_anything() {
        let config = shop();
        let found = routes(&config);
        let out = rewrite(&config, &[("gateway".into(), 8000, 50001)], &found, &[50002]);
        let gateway = &out["services"]["gateway"];
        assert_eq!(
            gateway["environment"]["ORDERS_URL"],
            "http://host.docker.internal:50002/v1"
        );
        assert_eq!(gateway["ports"][0]["host_ip"], "127.0.0.1");
        assert_eq!(gateway["ports"][0]["published"], "50001");
        assert!(gateway.get("image").is_none() && gateway.get("container_name").is_none());
        assert_eq!(out["services"]["orders"]["image"], "python:3");
    }

    #[test]
    fn accepts_an_ordinary_project() {
        assert_eq!(problems(&shop(), "cgm", &dir()), Vec::<String>::new());
    }

    #[test]
    fn refuses_anything_that_reaches_the_computer() {
        for (key, value) in [
            ("privileged", json!(true)),
            ("network_mode", json!("host")),
            ("pid", json!("host")),
            ("cap_add", json!(["SYS_ADMIN"])),
            ("devices", json!(["/dev/x"])),
            ("use_api_socket", json!(true)),
            ("provider", json!({"type": "x"})),
            ("post_start", json!([{"command": "x"}])),
            ("volumes_from", json!(["x"])),
            ("some_future_setting", json!("x")),
            ("security_opt", json!(["seccomp:unconfined"])),
            (
                "volumes",
                json!([{"type": "bind", "source": "/var/run/docker.sock", "target": "/s"}]),
            ),
            (
                "volumes",
                json!([{"type": "bind", "source": dir().join(".."), "target": "/s"}]),
            ),
            ("build", json!({"context": "/"})),
            ("build", json!({"context": dir(), "privileged": true})),
        ] {
            let mut config = shop();
            config["services"]["orders"][key] = value.clone();
            assert!(!problems(&config, "cgm", &dir()).is_empty(), "{key}: {value}");
        }
    }

    #[test]
    fn refuses_volumes_that_could_be_real_data() {
        for volume in [
            json!({"name": "production_data"}),
            json!({"name": "cgm_data", "external": true}),
            json!({"name": "cgm_data", "driver_opts": {"device": "/", "o": "bind"}}),
        ] {
            let mut config = shop();
            config["volumes"]["data"] = volume.clone();
            assert!(!problems(&config, "cgm", &dir()).is_empty(), "{volume}");
        }
    }
}
