//! `cg uninstall`: ends the saved connections and removes what `cg` put on this Mac.
//! It is a command of its own because Homebrew runs nothing when a formula is removed.

use std::path::{Path, PathBuf};

use tokio::process::Command;

use crate::{agent::Session, options, store, Result};

const FORMULA: &str = "elusiveparadox/tap/cascadegraph-measure";
const TAP: &str = "elusiveparadox/tap";
const IMAGE: &str = "cascadegraph-analyzer";

/// The `brew` that installed this copy, or `None` for one built by hand.
fn homebrew(program: &Path) -> Option<PathBuf> {
    let cellar = program.ancestors().find(|p| p.ends_with("Cellar"))?;
    program
        .starts_with(cellar.join("cascadegraph-measure"))
        .then(|| cellar.with_file_name("bin").join("brew"))
}

fn installed_by() -> Option<PathBuf> {
    // `cg` is a link into Homebrew's Cellar.
    homebrew(&std::env::current_exe().ok()?.canonicalize().ok()?)
}

pub fn describe() {
    println!("This disconnects this Mac from CascadeGraph and removes:");
    println!("  - the saved connection, site address and paths in your Keychain");
    println!("  - the analyzer's Docker image");
    match installed_by() {
        Some(_) => println!("  - cg itself and its Homebrew tap"),
        None => println!("This copy was not installed with Homebrew, so the program itself is kept."),
    }
    println!("Your projects are not touched.");
}

async fn disconnect() {
    let mut saved = match store::load() {
        Ok(saved) => saved,
        Err(error) => {
            println!("Could not read what was saved: {error}.");
            println!("Disconnect on the website: Measure tab, Disconnect computer.");
            return;
        }
    };
    saved.drop_expired(crate::now());
    for (directory, project) in &saved.projects {
        let Some(connection) = &project.connection else {
            continue;
        };
        let ended = match options::server_url(&connection.server) {
            Ok(server) => Session::disconnect(&server, &connection.token).await,
            Err(error) => Err(error),
        };
        match ended {
            Ok(()) => println!("Disconnected {directory}."),
            Err(error) => println!(
                "Could not disconnect {directory}: {error}.\n\
                 Disconnect it on the website (Measure tab), or it ends by itself within 6 hours."
            ),
        }
    }
}

async fn docker(arguments: &[&str]) -> Option<String> {
    let output = Command::new("docker").args(arguments).output().await.ok()?;
    output
        .status
        .success()
        .then(|| String::from_utf8_lossy(&output.stdout).into_owned())
}

async fn remove_images() {
    let list = ["image", "ls", "--format", "{{.Repository}}:{{.Tag}}", IMAGE];
    let Some(images) = docker(&list).await else {
        println!("Docker is not running, so its image was kept. Later: docker image ls {IMAGE}");
        return;
    };
    for image in images.lines() {
        match docker(&["image", "rm", image]).await {
            Some(_) => println!("Removed the Docker image {image}."),
            None => println!("Could not remove the Docker image {image}."),
        }
    }
}

async fn brew(program: &Path, arguments: &[&str]) -> Result<()> {
    match Command::new(program).args(arguments).status().await {
        Ok(status) if status.success() => Ok(()),
        _ => Err(format!("brew {} failed; run it yourself", arguments.join(" "))),
    }
}

pub async fn run() -> Result<()> {
    // Disconnect first: afterwards the tokens are gone.
    disconnect().await;
    match store::delete() {
        Ok(()) => println!("Removed what was saved in the Keychain."),
        Err(error) => println!("Could not remove the Keychain item: {error}."),
    }
    remove_images().await;
    if let Some(program) = installed_by() {
        // Every installed version, then the tap it came from.
        brew(&program, &["uninstall", "--force", FORMULA]).await?;
        brew(&program, &["untap", TAP]).await?;
    }
    println!("\nDone.");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_homebrew_copy_is_uninstalled_with_brew() {
        let installed = Path::new("/opt/homebrew/Cellar/cascadegraph-measure/0.3.1/bin/cascadegraph-measure");
        assert_eq!(homebrew(installed), Some(PathBuf::from("/opt/homebrew/bin/brew")));
        assert_eq!(
            homebrew(Path::new("/Users/a/repo/target/debug/cascadegraph-measure")),
            None
        );
        assert_eq!(homebrew(Path::new("/opt/homebrew/Cellar/other/1/bin/tool")), None);
    }
}
