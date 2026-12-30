//! Everything between the app and the collector: the session, the requests the pages make, and the saved answers.

use crate::{
    count::Now,
    saved::{self, Answer, Saved},
    site::{self, List, Site},
};
use reqwest::{Client, Method, StatusCode, header};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::PathBuf,
    sync::{
        Arc, Mutex, RwLock,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};

const JUST_NOW: Duration = Duration::from_secs(2); // an answer this fresh isn't asked for again
const WARM: Duration = Duration::from_secs(60); // nor is one this fresh, when nobody's waiting for it
const RENEW: Duration = Duration::from_secs(6 * 3600);
pub const OFFLINE: &str = "Can't reach the collector. Is the Mac on and the tunnel running?";

/// What's kept of signing in. Only for the address it's from.
#[derive(Serialize, Deserialize, Clone)]
pub struct Session {
    pub home: String,
    pub token: String,
    /// The short one the pages use for the live connection and uploads
    pub pass: String,
    #[serde(default)]
    pub at: u64, // ms
}

/// A request a page made
pub struct Asked {
    pub method: Method,
    pub path: String, // with its query
    pub headers: Vec<(header::HeaderName, header::HeaderValue)>,
    pub etag: Option<String>,
    /// The page draws whatever is saved, and is told when there's something newer
    pub saved_will_do: bool,
    pub body: Vec<u8>,
}

#[derive(Debug, Default)]
pub struct Reply {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl Reply {
    pub fn json(status: u16, value: &impl Serialize) -> Self {
        Self {
            status,
            headers: vec![("content-type".into(), "application/json; charset=utf-8".into())],
            body: serde_json::to_vec(value).unwrap_or_default(),
        }
    }
    pub fn error(status: u16, text: &str) -> Self {
        Self::json(status, &serde_json::json!({ "error": text }))
    }
    fn offline() -> Self {
        let mut reply = Self::error(503, OFFLINE);
        reply.headers.push(("x-offline".into(), "1".into()));
        reply
    }
}

/// What the pages and the menu bar are told
#[derive(Debug, Clone, PartialEq)]
pub enum News {
    /// There's a newer answer for this path than the one the page got
    Fresh(String),
    Offline,
    SignedOut,
    /// A new version of the dashboard is ready
    Site,
}

pub struct Server {
    pub home: String, // no slash at the end
    dir: PathBuf,
    http: Client,
    session: RwLock<Option<Session>>,
    saved: Saved,
    pub site: RwLock<Site>,
    tell: Box<dyn Fn(News) + Send + Sync>,
    checking: tokio::sync::Mutex<()>,
    last_now: Mutex<Option<(String, Now)>>,
    /// When something was last changed from here, in ms: what was saved before may no longer be so
    changed: AtomicU64,
}

fn strong(etag: &str) -> &str {
    etag.strip_prefix("W/").unwrap_or(etag)
}

/// An answer that can be shown again later: numbers, which come with an etag, and who's signed in
fn keeps(path: &str) -> bool {
    path.starts_with("/v1/") && !path.starts_with("/v1/plan/") && path != "/v1/now"
}

impl Server {
    pub fn open(home: &str, dir: PathBuf, tell: impl Fn(News) + Send + Sync + 'static) -> Arc<Self> {
        let home = home.trim_end_matches('/').to_string();
        let session = fs::read(dir.join("session.json"))
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Session>(&bytes).ok())
            .filter(|session| session.home == home);
        let http = Client::builder()
            .user_agent(concat!("GameStats/", env!("CARGO_PKG_VERSION")))
            .connect_timeout(Duration::from_secs(10))
            .read_timeout(Duration::from_secs(30))
            .pool_idle_timeout(Duration::from_secs(90))
            .tcp_keepalive(Duration::from_secs(30))
            .redirect(reqwest::redirect::Policy::none()) // the token never follows one somewhere else
            .build()
            .expect("the HTTP client can't start");
        Arc::new(Self {
            home,
            http,
            session: RwLock::new(session),
            saved: Saved::open(dir.join("saved")),
            site: RwLock::new(Site::open(&dir.join("site"))),
            dir,
            tell: Box::new(tell),
            checking: tokio::sync::Mutex::new(()),
            last_now: Mutex::new(None),
            changed: AtomicU64::new(0),
        })
    }

    pub fn session(&self) -> Option<Session> {
        self.session.read().unwrap().clone()
    }

    pub fn signed_in(&self) -> bool {
        self.session.read().unwrap().is_some()
    }

    fn keep_session(&self, session: Session) {
        if let Ok(bytes) = serde_json::to_vec(&session) {
            let _ = saved::write(&self.dir.join("session.json"), &bytes);
        }
        *self.session.write().unwrap() = Some(session);
    }

    pub fn sign_out(&self) {
        *self.session.write().unwrap() = None;
        *self.last_now.lock().unwrap() = None;
        let _ = fs::remove_file(self.dir.join("session.json"));
        self.saved.clear();
    }

    /// The collector turned this token down: signed out, unless there's another by now
    fn turned_down(&self, token: &str) {
        if self.session().is_some_and(|session| session.token == token) {
            self.sign_out();
            (self.tell)(News::SignedOut);
        }
    }

    async fn session_from(&self, path: &str, body: serde_json::Value, token: Option<&str>) -> Result<Session, StatusCode> {
        #[derive(Deserialize)]
        struct Given {
            token: String,
            pass: String,
        }
        let mut request = self
            .http
            .post(format!("{}{path}", self.home))
            .header(header::CONTENT_TYPE, "application/json")
            .body(body.to_string());
        if let Some(token) = token {
            request = request.bearer_auth(token);
        }
        let response = request.send().await.map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
        if response.status() != StatusCode::OK {
            return Err(response.status());
        }
        let bytes = response.bytes().await.map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
        let given: Given = serde_json::from_slice(&bytes).map_err(|_| StatusCode::BAD_GATEWAY)?;
        Ok(Session {
            home: self.home.clone(),
            token: given.token,
            pass: given.pass,
            at: saved::now(),
        })
    }

    /// The code the browser brought back, for a session
    pub async fn sign_in(&self, code: &str, verifier: &str) -> bool {
        match self
            .session_from("/auth/app/token", serde_json::json!({ "code": code, "verifier": verifier }), None)
            .await
        {
            Ok(session) => {
                self.saved.clear(); // somebody else's, if anybody's
                self.keep_session(session);
                true
            }
            Err(_) => false,
        }
    }

    /// The session, renewed when it's been a while. Offline, the old one stays.
    pub async fn renewed(&self) -> Option<Session> {
        let session = self.session()?;
        if Duration::from_millis(saved::now().saturating_sub(session.at)) < RENEW {
            return Some(session);
        }
        match self
            .session_from("/auth/app/renew", serde_json::json!({}), Some(&session.token))
            .await
        {
            // (signed out while it was on its way: stays that way)
            Ok(new) if self.session().is_some_and(|now| now.token == session.token) => self.keep_session(new),
            Err(StatusCode::UNAUTHORIZED) => self.turned_down(&session.token),
            _ => {}
        }
        self.session()
    }

    /// Asks the collector, with the session. Err: it never answered.
    async fn ask(&self, asked: &Asked, etag: Option<&str>) -> Result<Reply, ()> {
        let token = self.session().map(|session| session.token);
        let mut request = self.http.request(asked.method.clone(), format!("{}{}", self.home, asked.path));
        for (name, value) in &asked.headers {
            request = request.header(name, value);
        }
        if let Some(token) = &token {
            request = request.bearer_auth(token);
        }
        if let Some(etag) = etag {
            request = request.header(header::IF_NONE_MATCH, etag);
        }
        if !asked.body.is_empty() || asked.method == Method::POST {
            request = request.body(asked.body.clone());
        }
        let response = request.send().await.map_err(|_| ())?;
        let status = response.status();
        // Cloudflare answers 502 and up by itself while the collector or its tunnel is off
        if status.as_u16() >= 502 {
            return Err(());
        }
        let headers = [
            "content-type",
            "etag",
            "cache-control",
            "content-range",
            "accept-ranges",
            "content-disposition",
        ]
        .iter()
        .filter_map(|name| Some((name.to_string(), response.headers().get(*name)?.to_str().ok()?.to_string())))
        .collect();
        let body = response.bytes().await.map_err(|_| ())?.to_vec();
        if let (StatusCode::UNAUTHORIZED, Some(token)) = (status, &token) {
            self.turned_down(token);
        }
        Ok(Reply {
            status: status.as_u16(),
            headers,
            body,
        })
    }

    /// What a page gets for a /v1 request
    pub async fn answer(self: &Arc<Self>, asked: Asked) -> Reply {
        if !self.signed_in() {
            return Reply::error(401, "Sign in again.");
        }
        if asked.method != Method::GET || !keeps(&asked.path) || asked.headers.iter().any(|(name, _)| name == header::RANGE) {
            let reply = self.ask(&asked, asked.etag.as_deref()).await.unwrap_or_else(|()| Reply::offline());
            if asked.method != Method::GET && !asked.path.starts_with("/v1/plan/") {
                self.changed.store(saved::now(), Ordering::Relaxed);
            }
            return reply;
        }
        let known = self.saved.get(&asked.path);
        if let Some(answer) = &known {
            let age = answer.age();
            if (asked.saved_will_do || age < JUST_NOW) && answer.head.at > self.changed.load(Ordering::Relaxed) {
                if age >= JUST_NOW {
                    let (server, path) = (self.clone(), asked.path.clone());
                    tauri::async_runtime::spawn(async move { server.freshen(&path, true).await });
                }
                return given(answer, asked.etag.as_deref());
            }
        }
        let (path, etag, saved_will_do) = (asked.path.clone(), asked.etag.clone(), asked.saved_will_do);
        match self.fetch(asked, known).await {
            Ok(reply) => reply,
            // From before a change, but better than nothing
            Err(()) => match self.saved.get(&path).filter(|_| saved_will_do) {
                Some(answer) => {
                    (self.tell)(News::Offline);
                    given(&answer, etag.as_deref())
                }
                None => Reply::offline(),
            },
        }
    }

    /// Asks for an answer that's kept, sending what's saved of it along so that only a change comes back
    async fn fetch(&self, asked: Asked, known: Option<Answer>) -> Result<Reply, ()> {
        let token = self.session().map(|session| session.token);
        let reply = self.ask(&asked, known.as_ref().map(|answer| answer.head.etag.as_str())).await?;
        let mine = self.session().map(|session| session.token) == token; // not signed out, or in as another, meanwhile
        if let (304, Some(answer)) = (reply.status, &known) {
            if mine {
                self.saved.put(&answer.head.path, &answer.head.etag, &answer.body);
            }
            return Ok(given(answer, asked.etag.as_deref()));
        }
        let etag = reply
            .headers
            .iter()
            .find(|(name, _)| name == "etag")
            .map(|(_, etag)| strong(etag).to_string());
        // (who's signed in has no etag of the collector's: what it says is one)
        let etag = etag.or_else(|| (asked.path == "/v1/me").then(|| format!("\"{}\"", &saved::hex(&reply.body)[..24])));
        if let (200, Some(etag), true) = (reply.status, etag, mine) {
            self.saved.put(&asked.path, &etag, &reply.body);
            let answer = Answer {
                head: saved::Head {
                    path: asked.path,
                    etag,
                    at: saved::now(),
                },
                body: reply.body,
            };
            return Ok(given(&answer, asked.etag.as_deref()));
        }
        Ok(reply)
    }

    /// Brings a saved answer up to date; `tell`: a page has the old one
    async fn freshen(&self, path: &str, tell: bool) {
        let known = self.saved.get(path);
        let before = known.as_ref().map(|answer| answer.head.etag.clone());
        let asked = Asked {
            method: Method::GET,
            path: path.into(),
            headers: vec![],
            etag: None,
            saved_will_do: false,
            body: vec![],
        };
        let result = self.fetch(asked, known).await;
        if !tell {
            return;
        }
        match result {
            Err(()) => (self.tell)(News::Offline),
            Ok(reply) if reply.status == 401 => {} // (told already)
            // (also when it's gone, or not theirs any more: the page asks again and hears it)
            Ok(_) if self.saved.get(path).map(|answer| answer.head.etag) != before => (self.tell)(News::Fresh(path.into())),
            Ok(reply) if reply.status != 200 => (self.tell)(News::Fresh(path.into())),
            Ok(_) => {}
        }
    }

    /// Fetches pages before anybody opens them, a few at a time
    pub async fn warm(self: &Arc<Self>, paths: Vec<String>) {
        let cold = paths
            .into_iter()
            .take(100)
            .filter(|path| keeps(path) && self.saved.get(path).is_none_or(|answer| answer.age() > WARM));
        let queue = Arc::new(Mutex::new(cold.collect::<Vec<_>>().into_iter()));
        for _ in 0..3 {
            let (server, queue) = (self.clone(), queue.clone());
            tauri::async_runtime::spawn(async move {
                loop {
                    let Some(path) = queue.lock().unwrap().next() else { break };
                    server.freshen(&path, false).await;
                }
            });
        }
    }

    /// Who's playing. Err: can't say (offline, or signed out).
    pub async fn now(&self) -> Result<Now, ()> {
        let last = self.last_now.lock().unwrap().clone();
        let asked = Asked {
            method: Method::GET,
            path: "/v1/now".into(),
            headers: vec![],
            etag: None,
            saved_will_do: false,
            body: vec![],
        };
        let reply = self.ask(&asked, last.as_ref().map(|(etag, _)| etag.as_str())).await?;
        if let (304, Some((_, now))) = (reply.status, last) {
            return Ok(now);
        }
        if reply.status != 200 {
            return Err(());
        }
        let now: Now = serde_json::from_slice(&reply.body).map_err(|_| ())?;
        if let Some((_, etag)) = reply.headers.iter().find(|(name, _)| name == "etag") {
            *self.last_now.lock().unwrap() = Some((strong(etag).to_string(), now.clone()));
        }
        Ok(now)
    }

    /// Gets the dashboard's newest files, when they've changed. They're used the next time the page loads.
    pub async fn update_site(&self) {
        let _one = self.checking.lock().await;
        if let Ok(Some(new)) = self.newer_site().await {
            *self.site.write().unwrap() = new;
            (self.tell)(News::Site);
        }
    }

    async fn newer_site(&self) -> Result<Option<Site>, Box<dyn std::error::Error + Send + Sync>> {
        let get = async |path: &str| {
            self.http
                .get(format!("{}{path}", self.home))
                .send()
                .await?
                .error_for_status()?
                .bytes()
                .await
        };
        let list: List = serde_json::from_slice(&get("/app/site.json").await?)?;
        if list.version == self.site.read().unwrap().version {
            return Ok(None);
        }
        if !list.is_sound() {
            return Err("not a list of the site's files".into());
        }
        let mut bodies = Vec::new();
        for file in &list.files {
            let here = self.site.read().unwrap().having(file);
            let body = match here {
                Some(body) => body,
                None => Arc::from(&get(&file.from).await?[..]),
            };
            if saved::hex(&body) != file.sha256 {
                return Err(format!("{} changed on the way", file.name).into()); // (the collector restarted: next time)
            }
            bodies.push((file.name.clone(), body));
        }
        let dir = self.dir.join("site");
        site::keep(&dir, &list, &bodies)?;
        Ok(Site::read(&dir, &list.version))
    }
}

/// A saved answer as the page asked for it: nothing but "the same" when it already has it
fn given(answer: &Answer, etag: Option<&str>) -> Reply {
    let same = etag.map(strong) == Some(answer.head.etag.as_str());
    Reply {
        status: if same { 304 } else { 200 },
        headers: vec![
            ("content-type".into(), "application/json; charset=utf-8".into()),
            ("etag".into(), answer.head.etag.clone()),
        ],
        body: if same { vec![] } else { answer.body.clone() },
    }
}

#[cfg(test)]
#[path = "server_tests.rs"]
mod tests;
