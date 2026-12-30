//! Against a made-up collector: what a page gets, what's asked for, and what's kept.

use super::*;
use std::sync::mpsc;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
};

/// How the collector answers: (method and path, the whole request) -> (status, etag, body)
type Answers = Arc<Mutex<Box<dyn FnMut(&str, &str) -> (u16, String, String) + Send>>>;

struct Collector {
    home: String,
    answers: Answers,
    asked: Arc<Mutex<Vec<String>>>,
}

async fn collector() -> Collector {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let home = format!("http://{}", listener.local_addr().unwrap());
    let answers: Answers = Arc::new(Mutex::new(Box::new(|_, _| (200, "\"1\"".into(), "one".into()))));
    let asked = Arc::new(Mutex::new(vec![]));
    let (all, seen) = (answers.clone(), asked.clone());
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            let (all, seen) = (all.clone(), seen.clone());
            tokio::spawn(async move {
                let mut request = Vec::new();
                let mut buffer = [0; 4096];
                while !request.windows(4).any(|four| four == b"\r\n\r\n") {
                    match stream.read(&mut buffer).await {
                        Ok(size) if size > 0 => request.extend_from_slice(&buffer[..size]),
                        _ => return,
                    }
                }
                let request = String::from_utf8_lossy(&request).to_lowercase();
                let what = request.split(" http/1.1").next().unwrap().to_string();
                let (status, etag, body) = (all.lock().unwrap())(&what, &request);
                seen.lock().unwrap().push(what);
                let etag = if etag.is_empty() {
                    String::new()
                } else {
                    format!("etag: {etag}\r\n")
                };
                let head = format!(
                    "HTTP/1.1 {status} x\r\n{etag}content-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n",
                    if status == 304 { 0 } else { body.len() }
                );
                let _ = stream
                    .write_all(format!("{head}{}", if status == 304 { "" } else { &body }).as_bytes())
                    .await;
            });
        }
    });
    Collector { home, answers, asked }
}

impl Collector {
    fn answer(&self, answer: impl FnMut(&str, &str) -> (u16, String, String) + Send + 'static) {
        *self.answers.lock().unwrap() = Box::new(answer);
    }
    fn count(&self) -> usize {
        self.asked.lock().unwrap().len()
    }
}

fn app(home: &str, name: &str) -> (Arc<Server>, mpsc::Receiver<News>) {
    let dir = std::env::temp_dir().join(format!("game-stats-server-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    let (sender, news) = mpsc::channel();
    let server = Server::open(home, dir, move |item| {
        let _ = sender.send(item);
    });
    server.keep_session(Session {
        home: home.into(),
        token: "long".into(),
        pass: "short".into(),
        at: saved::now(),
    });
    (server, news)
}

fn get(path: &str, etag: Option<&str>, saved_will_do: bool) -> Asked {
    Asked {
        method: Method::GET,
        path: path.into(),
        headers: vec![],
        etag: etag.map(str::to_string),
        saved_will_do,
        body: vec![],
    }
}

/// Makes what's saved a while old
fn age(server: &Server, path: &str) {
    let file = server.dir.join("saved").join(&saved::hex(path.as_bytes())[..32]);
    let text = fs::read_to_string(&file).unwrap();
    let (head, body) = text.split_once('\n').unwrap();
    let mut head: saved::Head = serde_json::from_str(head).unwrap();
    head.at -= 5 * 60 * 1000;
    fs::write(file, format!("{}\n{body}", serde_json::to_string(&head).unwrap())).unwrap();
}

async fn next(news: &mpsc::Receiver<News>) -> Option<News> {
    for _ in 0..100 {
        if let Ok(item) = news.try_recv() {
            return Some(item);
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    None
}

#[tokio::test]
async fn a_page_gets_the_saved_answer_at_once_and_hears_of_a_newer_one() {
    let collector = collector().await;
    let (server, news) = app(&collector.home, "saved");
    let path = "/v1/overview?range=7d";
    collector.answer(|_, request| {
        assert!(request.contains("authorization: bearer long"));
        (200, "W/\"1\"".into(), "one".into())
    });
    let first = server.answer(get(path, None, true)).await;
    assert_eq!(
        (first.status, first.body.as_slice()),
        (200, &b"one"[..]),
        "nothing saved yet: the collector's"
    );

    age(&server, path);
    collector.answer(|_, request| {
        assert!(request.contains("if-none-match: \"1\""), "only a change comes back");
        (200, "\"2\"".into(), "two".into())
    });
    let saved = server.answer(get(path, None, true)).await;
    assert_eq!(saved.body, b"one");
    assert_eq!(next(&news).await, Some(News::Fresh(path.into())));
    let asked = collector.count();
    let fresh = server.answer(get(path, Some("\"1\""), false)).await;
    assert_eq!((fresh.status, fresh.body.as_slice()), (200, &b"two"[..]));
    assert_eq!(server.answer(get(path, Some("\"2\""), false)).await.status, 304);
    assert_eq!(collector.count(), asked, "it had only just come: not asked for again");
    server.sign_out();
}

#[tokio::test]
async fn nothing_changed_is_no_news() {
    let collector = collector().await;
    let (server, news) = app(&collector.home, "same");
    server.answer(get("/v1/money?range=7d", None, true)).await;
    age(&server, "/v1/money?range=7d");
    collector.answer(|_, _| (304, "\"1\"".into(), String::new()));
    assert_eq!(server.answer(get("/v1/money?range=7d", None, true)).await.body, b"one");
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(news.try_recv().is_err());
    assert!(
        server.saved.get("/v1/money?range=7d").unwrap().age() < Duration::from_secs(5),
        "known to be right as of now"
    );
    server.sign_out();
}

#[tokio::test]
async fn after_a_change_the_old_numbers_are_not_shown() {
    let collector = collector().await;
    let (server, _news) = app(&collector.home, "changed");
    server.answer(get("/v1/overview?range=7d", None, true)).await;
    tokio::time::sleep(Duration::from_millis(5)).await;
    let change = Asked {
        method: Method::POST,
        body: b"{}".to_vec(),
        ..get("/v1/admin/games/cached", None, false)
    };
    collector.answer(|_, _| (200, String::new(), "{}".into()));
    server.answer(change).await;
    collector.answer(|_, _| (200, "\"2\"".into(), "two".into()));
    assert_eq!(server.answer(get("/v1/overview?range=7d", None, true)).await.body, b"two");
    server.sign_out();
}

#[tokio::test]
async fn offline_the_saved_numbers_still_show_and_the_page_is_told() {
    let collector = collector().await;
    let (server, news) = app(&collector.home, "offline");
    server.answer(get("/v1/overview?range=7d", None, true)).await;
    age(&server, "/v1/overview?range=7d");
    collector.answer(|_, _| (530, String::new(), "<html>Cloudflare".into()));
    assert_eq!(server.answer(get("/v1/overview?range=7d", None, true)).await.body, b"one");
    assert_eq!(next(&news).await, Some(News::Offline));
    let refresh = server.answer(get("/v1/overview?range=7d", Some("\"1\""), false)).await;
    assert_eq!(refresh.status, 503, "a refresh says it didn't get through");
    assert!(refresh.headers.iter().any(|(name, _)| name == "x-offline"));
    assert!(server.now().await.is_err());
    server.sign_out();
}

#[tokio::test]
async fn turned_down_means_signed_out_with_nothing_left() {
    let collector = collector().await;
    let (server, news) = app(&collector.home, "out");
    server.answer(get("/v1/overview?range=7d", None, true)).await;
    collector.answer(|_, _| (401, String::new(), "{}".into()));
    assert_eq!(server.answer(get("/v1/money?range=7d", None, true)).await.status, 401);
    assert_eq!(next(&news).await, Some(News::SignedOut));
    assert!(!server.signed_in() && server.saved.get("/v1/overview?range=7d").is_none() && !server.dir.join("session.json").exists());
    let asked = collector.count();
    assert_eq!(server.answer(get("/v1/me", None, true)).await.status, 401);
    assert_eq!(collector.count(), asked, "signed out: the collector isn't asked");
}

#[tokio::test]
async fn a_session_is_renewed_when_it_is_old_and_only_used_where_it_is_from() {
    let collector = collector().await;
    let (server, _news) = app(&collector.home, "renew");
    assert_eq!(server.renewed().await.unwrap().token, "long");
    server.keep_session(Session {
        at: 0,
        ..server.session().unwrap()
    });
    collector.answer(|what, request| {
        assert_eq!((what, request.contains("bearer long")), ("post /auth/app/renew", true));
        (200, String::new(), r#"{"token":"longer","pass":"new","expires":1}"#.into())
    });
    let session = server.renewed().await.unwrap();
    assert_eq!((session.token.as_str(), session.pass.as_str()), ("longer", "new"));
    let dir = server.dir.clone();
    assert!(Server::open(&collector.home, dir.clone(), |_| {}).signed_in(), "kept for next time");
    assert!(!Server::open("https://elsewhere.example", dir, |_| {}).signed_in());
    server.sign_out();
}

#[tokio::test]
async fn pages_are_fetched_ahead_once() {
    let collector = collector().await;
    let (server, _news) = app(&collector.home, "warm");
    let paths: Vec<String> = (0..8)
        .map(|n| format!("/v1/games/{n}/overview"))
        .chain(["/auth/app/renew".into()])
        .collect();
    server.warm(paths.clone()).await;
    for _ in 0..100 {
        if collector.count() == 8 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    tokio::time::sleep(Duration::from_millis(100)).await;
    server.warm(paths).await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(collector.count(), 8, "only pages, and not again so soon");
    server.sign_out();
}

#[tokio::test]
async fn the_dashboards_new_files_are_taken_whole_or_not_at_all() {
    let collector = collector().await;
    let (server, news) = app(&collector.home, "site");
    let list = |page: &str| {
        let files = [("index.html", "/", page), ("assets/app.js", "/assets-1/app.js", "ok()")];
        let files: Vec<_> = files
            .iter()
            .map(|(name, from, body)| serde_json::json!({ "name": name, "from": from, "sha256": saved::hex(body.as_bytes()) }))
            .collect();
        serde_json::json!({ "version": "abc", "files": files }).to_string()
    };
    let (good, bad) = (list("page"), list("another page"));
    let answer = |list: String| {
        move |what: &str, _: &str| {
            let body = match what {
                "get /app/site.json" => list.clone(),
                "get /" => "page".into(),
                _ => "ok()".into(),
            };
            (200, String::new(), body)
        }
    };
    collector.answer(answer(bad));
    server.update_site().await;
    assert_eq!(
        server.site.read().unwrap().version,
        "bundled",
        "a file that isn't what the list says"
    );
    collector.answer(answer(good));
    server.update_site().await;
    assert_eq!(next(&news).await, Some(News::Site));
    assert_eq!(&server.site.read().unwrap().get("/").unwrap().0[..], b"page");
    server.update_site().await;
    assert!(news.try_recv().is_err(), "the same version is no news");
    let _ = fs::remove_dir_all(&server.dir);
}
