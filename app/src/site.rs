//! The dashboard's own files. The program carries the ones it was built with; after that it keeps up with the collector's
//! (GET /app/site.json), so a change to the site reaches the app without a new version of it.

use crate::saved::{hex, write};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    path::{Component, Path, PathBuf},
    sync::Arc,
};

include!(concat!(env!("OUT_DIR"), "/bundled.rs"));

#[derive(Serialize, Deserialize, Clone)]
pub struct File {
    pub name: String,
    pub from: String,
    pub sha256: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct List {
    pub version: String,
    pub files: Vec<File>,
}

impl List {
    /// Only index.html and plain names in assets/: nothing the collector sends is ever written anywhere else
    pub fn is_sound(&self) -> bool {
        let plain = |text: &str| !text.is_empty() && text.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b));
        plain(&self.version)
            && self.version.starts_with(|c: char| c.is_ascii_alphanumeric())
            && self.files.len() < 1000
            && self.files.iter().any(|file| file.name == "index.html")
            && self.files.iter().all(|file| {
                file.from.starts_with('/')
                    && (file.name == "index.html"
                        || file
                            .name
                            .strip_prefix("assets/")
                            .is_some_and(|name| plain(name) && !name.starts_with('.')))
            })
    }
}

pub struct Site {
    pub version: String,
    files: HashMap<String, Arc<[u8]>>,
}

impl Site {
    fn bundled() -> Self {
        Self {
            version: "bundled".into(),
            files: BUNDLED.iter().map(|(name, body)| (name.to_string(), Arc::from(*body))).collect(),
        }
    }

    /// The newest whole copy on disk, or the one the program came with
    pub fn open(dir: &Path) -> Self {
        fs::read_to_string(dir.join("current"))
            .ok()
            .and_then(|version| Self::read(dir, version.trim()))
            .unwrap_or_else(Self::bundled)
    }

    pub fn read(dir: &Path, version: &str) -> Option<Self> {
        if !matches!(Path::new(version).components().collect::<Vec<_>>()[..], [Component::Normal(_)]) {
            return None;
        }
        let list: List = serde_json::from_slice(&fs::read(dir.join(version).join("site.json")).ok()?).ok()?;
        let mut files = HashMap::new();
        for file in list.is_sound().then_some(&list.files)? {
            let body = fs::read(dir.join(version).join(&file.name)).ok()?;
            if hex(&body) != file.sha256 {
                return None; // damaged: the bundled one works
            }
            files.insert(file.name.clone(), Arc::from(body));
        }
        Some(Self {
            version: list.version,
            files,
        })
    }

    /// What's already here of a new version, so only changed files are fetched
    pub fn having(&self, file: &File) -> Option<Arc<[u8]>> {
        self.files.get(&file.name).filter(|body| hex(body) == file.sha256).cloned()
    }

    /// "/" , "/assets/app.js" or "/assets-<version>/app.js"
    pub fn get(&self, path: &str) -> Option<(Arc<[u8]>, &'static str)> {
        let name = match path.trim_start_matches('/') {
            "" | "index.html" => "index.html".to_string(),
            rest => {
                let (dir, name) = rest.split_once('/')?;
                if dir != "assets" && !dir.starts_with("assets-") {
                    return None;
                }
                format!("assets/{name}")
            }
        };
        self.files.get(&name).map(|body| (body.clone(), kind(&name)))
    }
}

fn kind(name: &str) -> &'static str {
    match name.rsplit('.').next().unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "js" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "svg" => "image/svg+xml",
        "woff2" => "font/woff2",
        "webp" => "image/webp",
        "png" => "image/png",
        "webm" => "video/webm",
        _ => "text/plain; charset=utf-8",
    }
}

/// Puts a whole new version on disk and makes it the one to open; older ones go
pub fn keep(dir: &Path, list: &List, bodies: &[(String, Arc<[u8]>)]) -> std::io::Result<()> {
    let home: PathBuf = dir.join(&list.version);
    for (name, body) in bodies {
        write(&home.join(name), body)?;
    }
    write(&home.join("site.json"), &serde_json::to_vec(list)?)?;
    write(&dir.join("current"), list.version.as_bytes())?;
    for entry in fs::read_dir(dir)?.flatten() {
        if entry.path().is_dir() && entry.file_name() != list.version.as_str() {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn list(version: &str, names: &[(&str, &[u8])]) -> List {
        List {
            version: version.into(),
            files: names
                .iter()
                .map(|(name, body)| File {
                    name: name.to_string(),
                    from: "/x".into(),
                    sha256: hex(body),
                })
                .collect(),
        }
    }

    #[test]
    fn the_bundled_site_has_its_page_and_code() {
        let site = Site::bundled();
        assert_eq!(site.get("/").unwrap().1, "text/html; charset=utf-8");
        assert!(site.get("/assets/app.js").is_some());
        assert_eq!(
            site.get("/assets-0123456789/app.js").unwrap().0,
            site.get("/assets/app.js").unwrap().0
        );
        for path in [
            "/assets/../index.html",
            "/secret.txt",
            "/assets",
            "/other/app.js",
            "/assets/none.js",
        ] {
            assert!(site.get(path).is_none(), "{path}");
        }
    }

    #[test]
    fn a_new_version_is_kept_and_a_damaged_one_is_not_used() {
        let dir = std::env::temp_dir().join(format!("game-stats-site-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        assert_eq!(Site::open(&dir).version, "bundled");
        for (version, page) in [("v1", b"one"), ("v2", b"two")] {
            let list = list(version, &[("index.html", page), ("assets/app.js", b"ok()")]);
            keep(
                &dir,
                &list,
                &[
                    ("index.html".into(), Arc::from(&page[..])),
                    ("assets/app.js".into(), Arc::from(&b"ok()"[..])),
                ],
            )
            .unwrap();
        }
        let site = Site::open(&dir);
        assert_eq!((site.version.as_str(), &site.get("/").unwrap().0[..]), ("v2", &b"two"[..]));
        assert!(!dir.join("v1").exists(), "older versions go");
        fs::write(dir.join("v2/assets/app.js"), "changed").unwrap();
        assert_eq!(Site::open(&dir).version, "bundled");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_list_never_writes_outside_its_folder() {
        assert!(list("v1", &[("index.html", b"")]).is_sound());
        for name in ["../x", "assets/../../x", "assets/a/b.js", "assets/.x", "assets/a\\b", "other.html"] {
            assert!(!list("v1", &[("index.html", b""), (name, b"")]).is_sound(), "{name}");
        }
        assert!(!list("..", &[("index.html", b"")]).is_sound());
        assert!(!list("v1", &[("assets/app.js", b"")]).is_sound(), "no page");
    }
}
