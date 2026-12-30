# The Mac and Windows app

The dashboard in a window of its own, with who's playing in the menu bar (Mac) or tray (Windows). Download: [the latest release](https://github.com/HamieBrooklyn/Game-Stats-Dashboard/releases/latest). Built with [Tauri](https://tauri.app): Rust, and the same pages as the website.

## Why it's fast

- **The pages are on the computer.** The app comes with `site/` and serves it to its own window. It compares its copy with the collector's every 10 minutes (`GET /app/site.json`) and fetches what changed, so **a change to `site/` reaches the app by itself**. No new version needed.
- **The last numbers are too.** A page is drawn from what was saved at once; the app asks for newer ones at the same time and the page redraws if there are any. The next pages are fetched before they're clicked.
- After a change made in the app (a POST), saved numbers from before it aren't shown.

## What's where

| File | What it does |
|---|---|
| `src/main.rs` | The window, links, the menu bar and tray, what the pages may ask the app for |
| `src/server.rs` | Requests to the collector, the session, when a saved answer will do |
| `src/saved.rs`, `src/site.rs` | The saved answers, and the dashboard's own files, on disk |
| `src/signin.rs` | Sign in with Roblox through the browser |
| `src/count.rs` | The number in the menu bar, and drawn on the Windows icon |
| `src/page.js` | Served as `config.js`: tells the pages they're in the app, fills in what a Mac's webview lacks |
| `../site/assets/native.js` | The pages' side of it. In a browser it does nothing. |

**Signing in:** the browser opens `/auth/app`, Roblox sign-in goes as always, and the browser hands a single-use code to the app on `127.0.0.1`. The code is worth nothing without the app's secret half (PKCE). The app's own token lasts 60 days, renews itself, and never reaches the pages: they get one that lasts 12 hours. Removing someone on People works at once here too.

**On disk:** `~/Library/Application Support/org.pokepon.stats` (Mac), `%APPDATA%\org.pokepon.stats` (Windows): the session, saved numbers and the site. Signing out deletes the session and the numbers.

## Working on it

```sh
cd app
cargo test                              # needs rustup: it gets the right Rust by itself
cargo build && node e2e/run.mjs         # the real window against the demo collector (Node 24)
GAME_STATS_URL=http://127.0.0.1:8090 cargo run   # against another collector
cargo tauri build                       # an installer (cargo install tauri-cli)
```

`.github/workflows/app.yml` does all of it on a Mac and on Windows for every push that touches `app/`. **To put out a new version, raise `version` in `Cargo.toml`** (and run `cargo check`, so `Cargo.lock` has it too): it's released once everything passes.
