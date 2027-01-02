//! Bakes SITE_URL into the tool, so that `cg login` does not have to ask for the address.
//! It comes from the environment (releases) or the repository's `.env` (local builds).

use std::{env, fs};

const FILE: &str = "../../.env";

fn main() {
    println!("cargo:rerun-if-env-changed=SITE_URL");
    println!("cargo:rerun-if-changed={FILE}");
    let site = env::var("SITE_URL").ok().or_else(|| {
        // Only this line is read; the file also holds secrets.
        let text = fs::read_to_string(FILE).ok()?;
        let mut lines = text.lines().rev();
        lines.find_map(|line| line.trim().strip_prefix("SITE_URL=").map(String::from))
    });
    let site = site.as_deref().unwrap_or("").trim().trim_matches(['"', '\'']);
    if !site.is_empty() {
        println!("cargo:rustc-env=CG_SITE_URL={site}");
    }
}
