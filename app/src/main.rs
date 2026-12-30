//! Game Stats for Mac and Windows: the dashboard in a window of its own, and who's playing in the menu bar or tray.
//!
//! The pages are the dashboard's own (../site), served from this computer under stats://localhost. Everything they ask
//! the collector for goes through server.rs, which keeps the last answers, so a page shows its numbers at once.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod count;
mod saved;
mod server;
mod signin;
mod site;
mod update;

use count::Now;
use reqwest::{Method, header};
use server::{Asked, News, Reply, Server};
use std::{
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{
    AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindowBuilder, Wry,
    async_runtime::{JoinHandle, spawn},
    http::{Request, Response},
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent},
    webview::NewWindowResponse,
};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tauri_plugin_opener::OpenerExt;

const HOME: &str = "https://stats.pokepon.org";
const COUNT_EVERY: Duration = Duration::from_secs(15); // as often as the collector reads it
const SITE_EVERY: Duration = Duration::from_secs(10 * 60);
const OLD: u64 = 5 * 60; // seconds: a count from before that isn't who's playing now

/// Where the pages are: a scheme of our own on a Mac, a name that's always this computer on Windows
const ORIGIN: &str = if cfg!(windows) {
    "http://stats.localhost"
} else {
    "stats://localhost"
};

struct Signing(Mutex<Option<JoinHandle<()>>>);

fn main() {
    let app = tauri::Builder::default()
        // (first: a second start only shows the window of the one that's running)
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show(app, None)))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_window_state::Builder::new().with_state_flags(window_state()).build())
        .register_asynchronous_uri_scheme_protocol("stats", |context, request, responder| {
            let app = context.app_handle().clone();
            spawn(async move { responder.respond(respond(&app, request).await) });
        })
        .setup(|app| {
            let handle = app.handle().clone();
            let home = std::env::var("GAME_STATS_URL").unwrap_or_else(|_| HOME.into());
            let dir = std::env::var_os("GAME_STATS_DATA").map_or_else(|| app.path().app_data_dir(), |dir| Ok(dir.into()))?;
            app.manage(Server::open(&home, dir, move |news| on_news(&handle, news)));
            app.manage(Signing(Mutex::new(None)));
            app.manage(update::Updates::default());
            open_window(app.handle())?;
            let tray = Tray::build(app.handle())?;
            spawn(keep_count(app.handle().clone(), tray));
            spawn(update::keep_looking(app.handle().clone()));
            let server = app.state::<Arc<Server>>().inner().clone();
            spawn(async move {
                loop {
                    server.renewed().await;
                    server.update_site().await;
                    tokio::time::sleep(SITE_EVERY).await;
                }
            });
            Ok(())
        })
        // Closing the window keeps the count going: Quit is in the menu bar or tray
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .build(tauri::generate_context!())
        .expect("Game Stats can't start");
    app.run(|_app, _event| {
        // A click on the Dock icon with no window open
        #[cfg(target_os = "macos")]
        if let RunEvent::Reopen {
            has_visible_windows: false,
            ..
        } = _event
        {
            show(_app, None);
        }
        #[cfg(not(target_os = "macos"))]
        let _: RunEvent = _event;
    });
}

fn window_state() -> tauri_plugin_window_state::StateFlags {
    use tauri_plugin_window_state::StateFlags;
    StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED | StateFlags::FULLSCREEN
}

// --- The window ---

fn open_window(app: &AppHandle) -> tauri::Result<()> {
    let (links, news) = (app.clone(), app.clone());
    let window = WebviewWindowBuilder::new(
        app,
        "main",
        WebviewUrl::CustomProtocol(Url::parse("stats://localhost/").expect("a fixed address")),
    )
    .title("Game Stats")
    .inner_size(1360.0, 880.0)
    .min_inner_size(380.0, 480.0)
    // Nothing but the dashboard is ever shown in it. (On a Mac this is asked for the frames in a page too: videos.)
    .on_navigation(move |url| {
        if url.as_str() == "about:blank" || url.host_str() == Some("www.youtube-nocookie.com") {
            return true;
        }
        if !url.as_str().starts_with(&format!("{ORIGIN}/")) {
            open_outside(&links, url.as_str());
            return false;
        }
        // The privacy policy and the terms are the website's
        if url.path() != "/" {
            open_outside(&links, &format!("{}{}", links.state::<Arc<Server>>().home, url.path()));
            return false;
        }
        true
    })
    .on_new_window(move |url, _| {
        if !url.as_str().starts_with(ORIGIN) {
            open_outside(&news, url.as_str());
        } else if url.path() == "/" {
            show(&news, url.fragment());
        } else {
            // A picture from a board or the chat: only this app is signed in for it, so it opens here
            let _ = WebviewWindowBuilder::new(&news, format!("file-{}", saved::now()), WebviewUrl::CustomProtocol(url))
                .title("Game Stats")
                .build();
        }
        NewWindowResponse::Deny
    })
    .on_page_load(|_window, _load| {
        // The end-to-end test (e2e/) drives the real window with a script, in debug builds only
        #[cfg(debug_assertions)]
        if let (tauri::webview::PageLoadEvent::Finished, Ok(script)) = (_load.event(), std::env::var("GAME_STATS_SCRIPT")) {
            let _ = _window.eval(std::fs::read_to_string(script).expect("no such script"));
        }
    });
    // (the test's window may be behind others, or the screen locked, where a page is slowed down)
    #[cfg(debug_assertions)]
    let window = match std::env::var("GAME_STATS_SCRIPT") {
        Ok(_) => window.background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled),
        Err(_) => window,
    };
    window.build()?;
    Ok(())
}

/// The browser, or Roblox. Only those: a link in a chat must not start anything else.
fn open_outside(app: &AppHandle, address: &str) {
    #[cfg(debug_assertions)]
    if test_browser(address) {
        return;
    }
    if ["https://", "http://", "roblox:"].iter().any(|start| address.starts_with(start)) {
        let _ = app.opener().open_url(address, None::<&str>);
    }
}

/// The end-to-end test's own browser: a program given the address
#[cfg(debug_assertions)]
fn test_browser(address: &str) -> bool {
    let Ok(browser) = std::env::var("GAME_STATS_BROWSER") else {
        return false;
    };
    let (program, script) = browser.split_once('|').expect("program|script");
    std::process::Command::new(program).args([script, address]).spawn().is_ok()
}

/// Brings the window to the front, on a page (what's after the # in its address) if one is given
fn show(app: &AppHandle, page: Option<&str>) {
    let Some(window) = app.get_webview_window("main") else { return };
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
    if let Some(page) = page {
        tell(app, "go", page);
    }
}

/// Says something to the page: STATS_APP.tell in page.js
fn tell(app: &AppHandle, what: &str, value: &str) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.eval(format!(
            "window.STATS_APP?.tell({}, {})",
            serde_json::json!(what),
            serde_json::json!(value)
        ));
    }
}

fn on_news(app: &AppHandle, news: News) {
    match news {
        News::Fresh(path) => tell(app, "fresh", &path),
        News::Offline => tell(app, "offline", ""),
        News::SignedOut => tell(app, "signed-out", ""),
        News::Site => tell(app, "site", ""),
    }
}

// --- What the pages ask for ---

async fn respond(app: &AppHandle, request: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let server = app.state::<Arc<Server>>().inner().clone();
    let (parts, body) = request.into_parts();
    let text = |name: header::HeaderName| parts.headers.get(name).and_then(|value| value.to_str().ok());
    let path = parts.uri.path();
    // A video from elsewhere in a page can't act as it
    if text(header::ORIGIN).is_some_and(|origin| origin != ORIGIN) {
        return response(Reply::error(403, "origin"));
    }
    if parts.method == "GET" || parts.method == "HEAD" {
        if path == "/config.js" {
            let page = include_str!("page.js");
            let version = app.package_info().version.to_string();
            let values = [
                ("HOME", server.home.as_str()),
                ("VERSION", version.as_str()),
                ("OS", std::env::consts::OS),
            ];
            let values: String = values
                .iter()
                .map(|(name, value)| format!("const {name} = {};\n", serde_json::json!(value)))
                .collect();
            return file(format!("{{\n{values}{page}}}\n").into_bytes(), "text/javascript; charset=utf-8");
        }
        let found = server.site.read().unwrap().get(path);
        if let Some((body, kind)) = found {
            return file(body.to_vec(), kind);
        }
    }
    let reply = match path {
        "/auth/options" => Reply::json(200, &serde_json::json!({ "roblox": true })),
        "/auth/logout" if parts.method == "POST" => {
            server.sign_out();
            Reply::json(200, &serde_json::json!({ "ok": true }))
        }
        _ if path.starts_with("/app/") => {
            // Only our own code can send this header: another origin would have to be let first
            if parts.method != "POST" || !parts.headers.contains_key("x-app") {
                return response(Reply::error(403, "app"));
            }
            for_the_page(app, &server, &path[5..], &body).await
        }
        _ if path.starts_with("/v1/") => {
            let pass = [header::CONTENT_TYPE, header::RANGE, header::ACCEPT];
            let asked = Asked {
                method: Method::from_bytes(parts.method.as_str().as_bytes()).unwrap_or(Method::GET),
                path: parts.uri.path_and_query().map_or(path, |whole| whole.as_str()).to_string(),
                headers: pass
                    .into_iter()
                    .filter_map(|name| Some((name.clone(), parts.headers.get(&name)?.clone())))
                    .collect(),
                etag: text(header::IF_NONE_MATCH).map(str::to_string),
                saved_will_do: parts.headers.contains_key("x-saved"),
                body,
            };
            server.answer(asked).await
        }
        _ => Reply::error(404, "not found"),
    };
    response(reply)
}

fn file(body: Vec<u8>, kind: &str) -> Response<Vec<u8>> {
    let headers = vec![
        ("content-type".to_string(), kind.to_string()),
        ("cache-control".to_string(), "no-cache".to_string()),
    ];
    response(Reply {
        status: 200,
        headers,
        body,
    })
}

fn response(reply: Reply) -> Response<Vec<u8>> {
    let mut made = Response::builder().status(reply.status).header("x-content-type-options", "nosniff");
    for (name, value) in reply.headers {
        made = made.header(name, value);
    }
    made.body(reply.body).unwrap_or_else(|_| Response::new(Vec::new()))
}

/// POST /app/...: what only the app can do (call in page.js)
async fn for_the_page(app: &AppHandle, server: &Arc<Server>, what: &str, body: &[u8]) -> Reply {
    let done = Reply {
        status: 204,
        ..Reply::default()
    };
    match what {
        "sign-in" => match sign_in(app, server).await {
            Ok(()) => done,
            Err(error) => Reply::error(500, &format!("Sign-in couldn't start: {error}")),
        },
        // The short key for the live connection and uploads, which go straight to the collector
        "pass" => Reply::json(200, &server.renewed().await.map(|session| session.pass)),
        "warm" => {
            server.warm(serde_json::from_slice(body).unwrap_or_default()).await;
            done
        }
        // A new version of the app: what's known of one, and getting it
        "update" => Reply::json(200, &app.state::<update::Updates>().said()),
        "install-update" => {
            spawn(update::install(app.clone()));
            done
        }
        #[cfg(debug_assertions)]
        "log" => {
            let line = format!("page: {}", String::from_utf8_lossy(body));
            println!("{line}");
            if let Ok(file) = std::env::var("GAME_STATS_LOG") {
                use std::io::Write;
                let file = std::fs::OpenOptions::new().create(true).append(true).open(file);
                let _ = file.and_then(|mut file| writeln!(file, "{line}"));
            }
            done
        }
        #[cfg(debug_assertions)]
        "quit" => {
            app.exit(0);
            done
        }
        "copy" => {
            let text: String = serde_json::from_slice(body).unwrap_or_default();
            match arboard::Clipboard::new().and_then(|mut clipboard| clipboard.set_text(text)) {
                Ok(()) => done,
                Err(error) => Reply::error(500, &error.to_string()),
            }
        }
        // (nobody's there to press it in the test)
        #[cfg(debug_assertions)]
        "dialog" if std::env::var("GAME_STATS_SCRIPT").is_ok() => Reply::json(200, &true),
        "dialog" => {
            let asked: serde_json::Value = serde_json::from_slice(body).unwrap_or_default();
            let mut dialog = app.dialog().message(asked["text"].as_str().unwrap_or_default()).title("Game Stats");
            if asked["kind"] == "confirm" {
                dialog = dialog.buttons(MessageDialogButtons::OkCancel);
            }
            if let Some(window) = app.get_webview_window("main") {
                dialog = dialog.parent(&window);
            }
            let (answer, answered) = tokio::sync::oneshot::channel();
            dialog.show(move |yes| {
                let _ = answer.send(yes);
            });
            Reply::json(200, &answered.await.unwrap_or(false))
        }
        _ => Reply::error(404, "not found"),
    }
}

/// Opens the browser to sign in with Roblox. Starting again gives up on the one before.
async fn sign_in(app: &AppHandle, server: &Arc<Server>) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let signing = signin::SignIn::start(&server.home).await?;
    open_outside(app, &signing.address);
    let (app, server) = (app.clone(), server.clone());
    let waiting = app.clone();
    let task = spawn(async move {
        let result = match signing.code().await {
            Ok(code) if server.sign_in(&code, &signing.verifier).await => Ok(()),
            Ok(_) => Err("failed".to_string()),
            Err(why) => Err(why),
        };
        match result {
            Ok(()) => tell(&app, "signed-in", ""),
            Err(why) => tell(&app, "sign-in-failed", &why),
        }
        show(&app, None);
    });
    if let Some(before) = waiting.state::<Signing>().0.lock().unwrap().replace(task) {
        before.abort();
    }
    Ok(())
}

// --- The menu bar and tray ---

struct Tray {
    icon: TrayIcon,
    total: MenuItem<Wry>,
    games: Vec<(String, MenuItem<Wry>)>,
}

impl Tray {
    fn build(app: &AppHandle) -> tauri::Result<Self> {
        let total = MenuItem::with_id(app, "open", "Game Stats", true, None::<&str>)?;
        let mut builder = TrayIconBuilder::with_id("count")
            .menu(&menu(app, &total, &[])?)
            .tooltip("Game Stats");
        #[cfg(target_os = "macos")]
        {
            builder = builder.icon_templated(tauri::include_image!("icons/menubar.png"));
        }
        #[cfg(not(target_os = "macos"))]
        {
            let (pixels, side) = count::icon(None);
            // On Windows a click opens the app, and the other button the menu
            builder = builder
                .icon(tauri::image::Image::new_owned(pixels, side, side))
                .show_menu_on_left_click(false);
        }
        let icon = builder
            .on_menu_event(|app, event| match event.id().as_ref() {
                "quit" => app.exit(0),
                "open" => show(app, None),
                id => show(
                    app,
                    id.strip_prefix("game:").map(|game| format!("/overview?game={game}")).as_deref(),
                ),
            })
            .on_tray_icon_event(|icon, event| {
                if let (
                    false,
                    TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    },
                ) = (cfg!(target_os = "macos"), event)
                {
                    show(icon.app_handle(), None);
                }
            })
            .build(app)?;
        Ok(Self {
            icon,
            total,
            games: vec![],
        })
    }

    fn draw(&mut self, app: &AppHandle, now: Option<&Now>, signed_in: bool) -> tauri::Result<()> {
        let online = now.and_then(|now| now.online);
        let line = match (signed_in, now) {
            (false, _) => "Sign in to see who's playing".to_string(),
            (true, None) => "Can't reach your stats".to_string(),
            (true, Some(_)) => format!("{} playing now", count::shown(online)),
        };
        #[cfg(debug_assertions)]
        println!("count: {line}, {} games", now.map_or(0, |now| now.games.len()));
        self.total.set_text(&line)?;
        self.icon.set_tooltip(Some(format!("Game Stats: {line}")))?;
        #[cfg(target_os = "macos")]
        self.icon.set_title(signed_in.then(|| online.map_or("–".into(), count::short)))?;
        #[cfg(not(target_os = "macos"))]
        {
            let (pixels, side) = count::icon(online);
            self.icon.set_icon(Some(tauri::image::Image::new_owned(pixels, side, side)))?;
        }
        let games = now.map(|now| now.games.as_slice()).unwrap_or_default();
        // (the same menu while it lists the same games: a new one would close it in someone's hands)
        if !self.games.iter().map(|(id, _)| id).eq(games.iter().map(|game| &game.id)) {
            self.games = games
                .iter()
                .map(|game| {
                    Ok((
                        game.id.clone(),
                        MenuItem::with_id(app, format!("game:{}", game.id), "", true, None::<&str>)?,
                    ))
                })
                .collect::<tauri::Result<_>>()?;
            self.icon.set_menu(Some(menu(app, &self.total, &self.games)?))?;
        }
        for (game, (_, item)) in games.iter().zip(&self.games) {
            // (& marks a shortcut key in a menu)
            item.set_text(format!("{}   {}", game.name.replace('&', "&&"), count::shown(game.online)))?;
        }
        Ok(())
    }
}

fn menu(app: &AppHandle, total: &MenuItem<Wry>, games: &[(String, MenuItem<Wry>)]) -> tauri::Result<Menu<Wry>> {
    let menu = Menu::with_items(app, &[total, &PredefinedMenuItem::separator(app)?])?;
    for (_, item) in games {
        menu.append(item)?;
    }
    if !games.is_empty() {
        menu.append(&PredefinedMenuItem::separator(app)?)?;
    }
    menu.append(&MenuItem::with_id(app, "quit", "Quit Game Stats", true, None::<&str>)?)?;
    Ok(menu)
}

/// Keeps the count right, whether the window is open or not
async fn keep_count(app: AppHandle, mut tray: Tray) {
    let server = app.state::<Arc<Server>>().inner().clone();
    let mut last: Option<Now> = None;
    let mut drawn = None;
    loop {
        let signed_in = server.signed_in();
        match server.now().await {
            _ if !signed_in => last = None,
            Ok(now) => last = Some(now),
            // One that doesn't get through isn't news: what's known stays until it's old
            Err(()) => {}
        }
        let current = last.clone().filter(|now| now.at + OLD > saved::now() / 1000);
        let state = Some((current, signed_in));
        if drawn != state {
            if let Some((current, _)) = &state {
                let _ = tray.draw(&app, current.as_ref(), signed_in);
            }
            drawn = state;
        }
        // Sooner after signing in or out
        for _ in 0..COUNT_EVERY.as_secs() {
            tokio::time::sleep(Duration::from_secs(1)).await;
            if server.signed_in() != signed_in {
                break;
            }
        }
    }
}
