//! The last answers, kept on disk, so a page shows its numbers at once and brings them up to date after.
//! One file per path: a line of JSON (path, etag, when), then the answer as it came. Signing out empties it.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs, io,
    path::{Path, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

const KEPT: Duration = Duration::from_secs(14 * 86400);
const MOST: usize = 400; // answers

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Head {
    pub path: String,
    pub etag: String,
    /// When the collector last said this is how it is, in ms
    pub at: u64,
}

pub struct Answer {
    pub head: Head,
    pub body: Vec<u8>,
}

impl Answer {
    pub fn age(&self) -> Duration {
        Duration::from_millis(now().saturating_sub(self.head.at))
    }
}

pub struct Saved {
    dir: PathBuf,
}

pub fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

pub fn hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Writes a file whole or not at all: a half-written one is never read. Only this user can open it.
pub fn write(path: &Path, bytes: &[u8]) -> io::Result<()> {
    use io::Write;
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let draft = path.with_extension(format!("part{}", NEXT.fetch_add(1, Ordering::Relaxed)));
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(&draft)?.write_all(bytes)?;
    fs::rename(&draft, path)
}

impl Saved {
    pub fn open(dir: PathBuf) -> Self {
        let saved = Self { dir };
        saved.prune();
        saved
    }

    fn file(&self, path: &str) -> PathBuf {
        self.dir.join(&hex(path.as_bytes())[..32])
    }

    pub fn get(&self, path: &str) -> Option<Answer> {
        let mut bytes = fs::read(self.file(path)).ok()?;
        let end = bytes.iter().position(|byte| *byte == b'\n')?;
        let head: Head = serde_json::from_slice(&bytes[..end]).ok()?;
        if head.path != path {
            return None;
        }
        Some(Answer {
            head,
            body: bytes.split_off(end + 1),
        })
    }

    pub fn put(&self, path: &str, etag: &str, body: &[u8]) {
        let head = Head {
            path: path.into(),
            etag: etag.into(),
            at: now(),
        };
        let mut bytes = serde_json::to_vec(&head).unwrap_or_default();
        bytes.push(b'\n');
        bytes.extend_from_slice(body);
        let _ = write(&self.file(path), &bytes); // (a full disk only makes it slower)
    }

    pub fn clear(&self) {
        let _ = fs::remove_dir_all(&self.dir);
    }

    fn prune(&self) {
        let Ok(entries) = fs::read_dir(&self.dir) else { return };
        let mut files: Vec<_> = entries
            .flatten()
            .filter_map(|entry| Some((entry.metadata().ok()?.modified().ok()?, entry.path())))
            .collect();
        files.sort_by(|a, b| b.0.cmp(&a.0));
        for (index, (modified, path)) in files.iter().enumerate() {
            if index >= MOST || modified.elapsed().is_ok_and(|age| age > KEPT) || path.extension().is_some() {
                let _ = fs::remove_file(path);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("game-stats-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn an_answer_comes_back_as_it_was() {
        let saved = Saved::open(dir("saved"));
        assert!(saved.get("/v1/overview?range=7d").is_none());
        saved.put("/v1/overview?range=7d", "\"a\"", b"{\"n\":1}\n{}");
        let answer = saved.get("/v1/overview?range=7d").unwrap();
        assert_eq!(
            (answer.head.etag.as_str(), answer.body.as_slice()),
            ("\"a\"", b"{\"n\":1}\n{}".as_slice())
        );
        assert!(answer.age() < Duration::from_secs(5));
        assert!(saved.get("/v1/overview?range=24h").is_none());
        saved.clear();
        assert!(saved.get("/v1/overview?range=7d").is_none(), "signed out: nothing is left");
    }

    #[test]
    fn a_broken_file_is_no_answer() {
        let saved = Saved::open(dir("broken"));
        saved.put("/v1/me", "\"a\"", b"{}");
        fs::write(saved.file("/v1/me"), b"half a li").unwrap();
        assert!(saved.get("/v1/me").is_none());
        saved.clear();
    }
}
