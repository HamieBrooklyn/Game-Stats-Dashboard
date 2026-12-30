//! New versions of the app itself. (The dashboard's own pages come by themselves: site.rs.)
//!
//! Every release on GitHub has a latest.json: its version, and for each computer a file to download and its signature. It's
//! looked at soon after the start and every ten minutes. The page then has an Update button (../site/assets/update.js), and one
//! press downloads the new version, puts it in this one's place and starts it. A file that isn't signed with our own key
//! (its public half is in tauri.conf.json) is never installed.

use crate::{tell, window_state};
use serde::Serialize;
use std::{sync::Mutex, time::Duration};
use tauri::{AppHandle, Manager};
use tauri_plugin_updater::{Error, Update, UpdaterExt};
use tauri_plugin_window_state::AppHandleExt;

const FIRST: Duration = Duration::from_secs(5);
const EVERY: Duration = Duration::from_secs(10 * 60);
const ANSWER: Duration = Duration::from_secs(30);

#[derive(Clone, Copy, Default, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum State {
    /// There may be a version to get: Said.version
    #[default]
    Ready,
    Downloading,
    Restarting,
    Failed,
}

/// What the page is told
#[derive(Clone, Default, Serialize)]
pub struct Said {
    version: Option<String>,
    state: State,
    /// Of the download, in percent
    done: u64,
}

#[derive(Default)]
pub struct Updates {
    found: Mutex<Option<Update>>,
    said: Mutex<Said>,
}

impl Updates {
    pub fn said(&self) -> Said {
        self.said.lock().unwrap().clone()
    }
}

fn say(app: &AppHandle, change: impl FnOnce(&mut Said)) {
    let said = {
        let mut said = app.state::<Updates>().inner().said.lock().unwrap();
        change(&mut said);
        said.clone()
    };
    tell(app, "update", &serde_json::to_string(&said).unwrap_or_default());
}

async fn look(app: &AppHandle) -> Result<Option<Update>, Error> {
    // (a download that stops coming is given up on, however long the whole of it may take)
    let builder = app
        .updater_builder()
        .configure_client(|client| client.connect_timeout(ANSWER).read_timeout(ANSWER));
    // The tests' own releases
    #[cfg(debug_assertions)]
    let builder = match std::env::var("GAME_STATS_UPDATES") {
        Ok(address) => builder.endpoints(vec![address.parse().expect("an address")])?,
        Err(_) => builder,
    };
    builder.build()?.check().await
}

pub async fn keep_looking(app: AppHandle) {
    // (a build of one's own never replaces itself)
    if cfg!(debug_assertions) && std::env::var("GAME_STATS_UPDATES").is_err() {
        return;
    }
    tokio::time::sleep(FIRST).await;
    loop {
        let updates = app.state::<Updates>();
        let busy = matches!(updates.said().state, State::Downloading | State::Restarting);
        // (offline, or GitHub is: next time)
        let looked = look(&app)
            .await
            .inspect_err(|error| eprintln!("couldn't look for a new version: {error}"));
        if let (false, Ok(Some(update))) = (busy, looked) {
            let known = updates.said().version;
            let version = update.version.clone();
            *updates.found.lock().unwrap() = Some(update);
            if known.as_ref() != Some(&version) {
                say(&app, |said| said.version = Some(version));
            }
        }
        tokio::time::sleep(EVERY).await;
    }
}

/// Gets the new version and starts it. Only comes back when that didn't work.
pub async fn install(app: AppHandle) {
    let updates = app.state::<Updates>();
    let Some(known) = updates.found.lock().unwrap().clone() else {
        return;
    };
    {
        let mut said = updates.said.lock().unwrap();
        if matches!(said.state, State::Downloading | State::Restarting) {
            return;
        }
        said.state = State::Downloading;
    }
    say(&app, |said| said.done = 0);
    if let Err(error) = put_in_place(&app, known).await {
        eprintln!("the update failed: {error}");
        say(&app, |said| said.state = State::Failed);
        return;
    }
    // (on Windows the installer has ended this one already, and starts the new one)
    app.restart();
}

async fn put_in_place(app: &AppHandle, known: Update) -> Result<(), Error> {
    // There may be an even newer one since it was found
    let update = look(app).await.ok().flatten().unwrap_or(known);
    let (mut got, mut told) = (0, 0);
    let bytes = update
        .download(
            |chunk, total| {
                got += chunk as u64;
                let done = total.filter(|total| *total > 0).map_or(0, |total| (got * 100 / total).min(100));
                if done > told {
                    told = done;
                    say(app, |said| said.done = done);
                }
            },
            || {},
        )
        .await?;
    say(app, |said| {
        said.version = Some(update.version.clone());
        said.state = State::Restarting;
    });
    let _ = app.save_window_state(window_state());
    tauri::async_runtime::spawn_blocking(move || update.install(bytes))
        .await
        .map_err(|error| Error::Io(std::io::Error::other(error)))?
}
