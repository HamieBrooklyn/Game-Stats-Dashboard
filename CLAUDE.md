# Game Stats

## Always commit and push

Commit and push every change to `main` as soon as it's made and the tests pass (`cd collector && npm test`).
Don't wait to be asked and don't leave anything uncommitted. This is our own internal dashboard: it's checked
from other computers, never on the Mac that runs it, and a broken build is fine (fix it in the next push).

- The Mac pulls `main` every 10 minutes (deploy/update-mac.sh), runs the tests and restarts the collector. It
  skips updates while the Mac's checkout has uncommitted changes to tracked files, so anything left
  uncommitted there blocks every later update.
- To have a change live at once instead of within 10 minutes: on the Mac, `git pull --ff-only` in
  ~/Developer/Game-Stats-Dashboard, then `kill -TERM "$(cat collector/data/collector.pid)"` (launchd starts it
  again).

## Every change is a new version

The owner tries every change right away, with the green Update button. So every change raises the version, in the same
commit, and is released at once. One number for the pages and the apps, in `site/assets/version.json`:

- **major** (2.0.0): a redesign, or something big that changes how it's used. **minor** (1.3.0): something new, or something
  that works differently. **patch** (1.2.1): a fix or a small improvement. Pick it from what the change is; don't ask.
- `news` there is one plain sentence (140 characters at most) on what changed: it's shown right after updating.
- A change to `site/` or `collector/src/`: only that file. Also a change to `app/`: the same number in `app/Cargo.toml` (then
  `cargo check`, for Cargo.lock). Also a change to `phone/`: the same number in `phone/version.xcconfig`. The apps skip the
  numbers that weren't theirs.
- `npm test` fails when something changed and the number didn't (`collector/test/version.test.js`).
- Then push, and on the Mac restart the collector (above), so the button is there within a minute. For `app/` and `phone/`:
  watch the release until it's out, and say so with the version.

## Adding a game

- Add it to `collector/games.json`, and on the Mac to `collector/games.local.json` too (when that file exists,
  it's the one the collector reads), then restart the collector.
- Friends' games add themselves (Add a game) and send their own stats (`collector/src/pushed.js`): never in a games
  file, never read with our key, never counted with ours. What they send is somebody else's data: `cleanEntry` and
  friends decide what's kept. The package they use is the Game-Stats-Roblox repo; both sides of `/v1/ingest` change
  together. See "Friends' games" in the README.
- A new project that isn't ready to be with the others starts cached: `"cached": true` in its entry. The owner
  brings it out with **Bring out** under Cached in the games list; after that the dashboard's choice wins over
  the entry. See "Cached games" in the README.
- A dev place is a game of its own on Roblox (its own universe id): give it its own entry, in both files, with
  `"devOf": "<main game's id>"` and no `cached`. It's shown under its main game and never counted
  (`isDevPlace` / `isCached` in `collector/src/cached.js`). Anything new that adds up, compares or announces games goes
  through `mainGames`. Never copy data, settings or AI levels between the two. See "Dev places" in the README.

## Plans, chat and trends

- No npm packages, here either: the Mac only does `git pull`. The socket server is our own (`sockets.js`).
- Whatever a browser sends about a board is cleaned in `planitems.js`. A new kind of card needs its fields there, its
  look in `site/assets/cards.js`, and a line in `planai.js` (`itemText`) and both `labelOf`s.
- Every action in `plan.js` checks who's asking again. The AI only ever gets private stats everyone on the board may see,
  and never gets tools: a board is full of other people's text.

## The Mac and Windows app

- `app/` shows these same pages (see app/README.md). A change to `site/` reaches it by itself; a change to `app/` needs a
  higher `version` in `app/Cargo.toml` to be released. Installed apps then offer it themselves (`app/src/update.rs`); the key
  that signs updates must never change or get lost (app/README.md).
- In the app a page's address is only that computer's: links to send to people use `HOME` (`site/assets/native.js`), never
  `location.origin`. A new page needs its path in `pathOf` there to be fetched ahead.

## The phone apps

- `phone/` shows these same pages on Android (Kotlin) and iPhone (Swift), with a first screen and widgets of their own
  (see phone/README.md). No libraries in either. A change to `site/` reaches them by itself; a change to `phone/` needs a
  higher `MARKETING_VERSION` in `phone/version.xcconfig` to be released.
- What the app talks to the collector with is written three times: `app/src/server.rs`, `Server.kt`, `Server.swift`. Change
  one, change all. The widgets and first screens read `GET /v1/glance` (`glanceOf` in `collector/src/server.js`): add to it,
  never take away or rename, older apps still read it.
- A new page needs a name in `PAGES` (`MainActivity.kt`) and, when it isn't just the page's name with a capital, in `names`
  (`Main.swift`). Check pages at a phone's width.

## Never block the collector

One slow thing in the collector's own thread stops everything: pages, sign-in, friends' stats coming in. Anything that
adds up a lot of data runs in `collector/src/build-worker.js` (its own thread and database connection, started by
`builder.js`). `db.entry` gives buckets without their dimension keys (`|C=SE`): only the file has those.
