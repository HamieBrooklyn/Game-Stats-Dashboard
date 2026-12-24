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

## Never block the collector

One slow thing in the collector's own thread stops everything: pages, sign-in, friends' stats coming in. Anything that
adds up a lot of data runs in `collector/src/build-worker.js` (its own thread and database connection, started by
`builder.js`). `db.entry` gives buckets without their dimension keys (`|C=SE`): only the file has those.
