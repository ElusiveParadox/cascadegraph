//! What `cg` remembers between runs. On macOS it is one Keychain item holding the
//! site address, each project's request path and, for at most six hours, the token
//! of its connection. Nothing is written to a file.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::Result;

#[derive(Default, Serialize, Deserialize)]
pub struct Saved {
    pub server: Option<String>,
    /// By project folder.
    pub projects: BTreeMap<String, Project>,
}

#[derive(Default, Serialize, Deserialize)]
pub struct Project {
    pub path: String,
    pub connection: Option<Connection>,
}

#[derive(Serialize, Deserialize)]
pub struct Connection {
    pub server: String,
    pub token: String,
    /// Seconds since 1970.
    pub expires: u64,
    pub entry: String,
    pub targets: Vec<String>,
}

impl Saved {
    /// Deletes every connection whose time is over. True if there was one.
    pub fn drop_expired(&mut self, now: u64) -> bool {
        let mut dropped = false;
        for project in self.projects.values_mut() {
            dropped |= project.connection.take_if(|c| c.expires <= now).is_some();
        }
        dropped
    }

    pub fn forget(&mut self, directory: &str) {
        if let Some(project) = self.projects.get_mut(directory) {
            project.connection = None;
        }
    }

    /// The project's token, only for the site that issued it and the same services.
    pub fn token(&self, directory: &str, server: &str, entry: &str, targets: &[String]) -> Option<&str> {
        let connection = self.projects.get(directory)?.connection.as_ref()?;
        (connection.server == server && connection.entry == entry && connection.targets == targets)
            .then_some(connection.token.as_str())
    }
}

pub fn load() -> Result<Saved> {
    // Something unreadable, such as from another version, is replaced.
    Ok(keychain::read()?
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default())
}

pub fn save(saved: &Saved) -> Result<()> {
    keychain::write(&serde_json::to_vec(saved).map_err(|e| e.to_string())?)
}

/// Removes a connection from what is stored now, and stores nothing if it is all gone,
/// so a tool still running cannot bring back what `cg uninstall` removed.
pub fn forget(directory: &str) -> Result<()> {
    if keychain::read()?.is_some() {
        let mut saved = load()?;
        saved.forget(directory);
        save(&saved)?;
    }
    Ok(())
}

pub fn delete() -> Result<()> {
    keychain::delete()
}

#[cfg(target_os = "macos")]
mod keychain {
    use security_framework::passwords::{delete_generic_password, get_generic_password, set_generic_password};

    use crate::Result;

    const SERVICE: &str = "cascadegraph-cg";
    const ACCOUNT: &str = "cg";
    const NOT_FOUND: i32 = -25300;

    pub fn read() -> Result<Option<Vec<u8>>> {
        match get_generic_password(SERVICE, ACCOUNT) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(error) if error.code() == NOT_FOUND => Ok(None),
            Err(error) => Err(format!("the Keychain refused: {error}")),
        }
    }

    pub fn write(bytes: &[u8]) -> Result<()> {
        set_generic_password(SERVICE, ACCOUNT, bytes).map_err(|e| format!("the Keychain refused: {e}"))
    }

    pub fn delete() -> Result<()> {
        match delete_generic_password(SERVICE, ACCOUNT) {
            Err(error) if error.code() != NOT_FOUND => Err(format!("the Keychain refused: {error}")),
            _ => Ok(()),
        }
    }
}

/// Only macOS is supported; elsewhere the tool builds but remembers nothing.
#[cfg(not(target_os = "macos"))]
mod keychain {
    use crate::Result;

    pub fn read() -> Result<Option<Vec<u8>>> {
        Ok(None)
    }

    pub fn write(_: &[u8]) -> Result<()> {
        Err("saving needs the macOS Keychain".into())
    }

    pub fn delete() -> Result<()> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn saved(expires: u64) -> Saved {
        let connection = Connection {
            server: "https://example.com/".into(),
            token: "id.secret".into(),
            expires,
            entry: "gateway".into(),
            targets: vec!["orders".into()],
        };
        let project = Project {
            path: "/checkout".into(),
            connection: Some(connection),
        };
        Saved {
            server: None,
            projects: BTreeMap::from([("/shop".into(), project)]),
        }
    }

    #[test]
    fn a_connection_is_deleted_when_its_time_is_over() {
        let mut memory = saved(100);
        assert!(!memory.drop_expired(99));
        assert!(memory.drop_expired(100));
        assert!(memory.projects["/shop"].connection.is_none());
        // The path is kept; only the token goes.
        assert_eq!(memory.projects["/shop"].path, "/checkout");
    }

    #[test]
    fn a_token_is_only_used_for_the_site_and_services_it_was_made_for() {
        let memory = saved(100);
        let orders = ["orders".to_string()];
        let token = |directory, server, entry, targets| memory.token(directory, server, entry, targets);
        assert_eq!(
            token("/shop", "https://example.com/", "gateway", &orders),
            Some("id.secret")
        );
        assert_eq!(token("/other", "https://example.com/", "gateway", &orders), None);
        assert_eq!(token("/shop", "https://evil.example/", "gateway", &orders), None);
        assert_eq!(token("/shop", "https://example.com/", "edge", &orders), None);
        assert_eq!(token("/shop", "https://example.com/", "gateway", &[]), None);
    }
}
