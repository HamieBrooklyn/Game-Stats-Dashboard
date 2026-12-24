// The pages, built in a thread of their own (build-worker.js) so the collector can always answer. One job at a time;
// what someone is waiting for goes before the regular rebuild. A page that's a little old is shown while its new one
// is being built, instead of making the person wait for it.

import { Worker } from 'node:worker_threads';

const SOME_LEAST = 5000; // ms a person's pages are kept at least
const SOME_MOST = 60 * 1000; // and at most, when nothing changed (times and "ago" in them move on)
const WAIT = 1500; // how long someone waits for new pages when there are old ones to show
const TOO_OLD = 2 * 60 * 1000; // older than this isn't shown: wait for the new ones
const CUSTOM_KEPT = 60 * 1000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Runs jobs in the worker: run(job, data(), urgent) -> what it made. `data` is asked for when the job starts, so it's
// never older than what's in the database.
export function createWorker({ file, minutesFile = null, db, log, script = new URL('./build-worker.js', import.meta.url) }) {
  const waiting = [];
  let worker = null, active = null, nextId = 1, stopped = false;

  function open() {
    const made = new Worker(script, { workerData: { file, minutesFile } });
    const gone = (error) => {
      if (worker !== made) return;
      worker = null;
      if (stopped) return;
      log(`the page builder stopped: ${error.stack || error}`);
      const failed = active;
      active = null;
      failed?.reject(error);
      setTimeout(next, 1000);
    };
    made.on('message', ({ id, result, error, notes }) => {
      if (active?.id !== id) return;
      for (const note of notes) log(note);
      const done = active;
      active = null;
      if (error) done.reject(new Error(error));
      else done.resolve(result);
      next();
    });
    made.on('error', gone);
    made.on('exit', (code) => gone(new Error(`it ended (${code})`)));
    return made;
  }

  function next() {
    if (active || stopped || !waiting.length) return;
    const index = Math.max(waiting.findIndex((entry) => entry.urgent), 0);
    [active] = waiting.splice(index, 1);
    try {
      worker ||= open();
      worker.postMessage({ id: active.id, job: active.job, data: active.data(), changes: db.takeChanges() });
    } catch (error) {
      const failed = active;
      active = null;
      failed.reject(error);
      setTimeout(next, 0);
    }
  }

  return {
    run: (job, data, urgent = false) => new Promise((resolve, reject) => {
      waiting.push({ id: nextId++, job, data, urgent, resolve, reject });
      next();
    }),
    stop() {
      stopped = true;
      return worker?.terminate();
    },
  };
}

// worker: createWorker's. games: ours; friends: the friends' (pushed.js); both lists are changed in place elsewhere.
export function createBuilder({ worker, games, friends, log, gap = 5000 }) {
  // (A connection code's hash is nobody's business but pushed.js's)
  const plain = (list) => list.map(({ codes, ...game }) => structuredClone(game));
  const every = () => [...games, ...friends];
  const changed = new Map(); // friend's game id -> when its stats last changed (ms); ours all change with a rebuild
  let all = null, first = null, builtAt = 0, ownChanged = 0;
  let some = new Map(); // "<game ids>" -> { at, views, building }
  let custom = new Map(); // "<range key>|<game ids>" -> { at, views (a promise) }
  let queued = false, running = false, again = false;

  async function build(urgent = false) {
    const views = await worker.run('all', () => ({ games: plain(games), friends: plain(friends) }), urgent);
    all = views;
    builtAt = Date.now();
    ownChanged = builtAt;
    return views;
  }

  // Asks for new pages: at most one build at a time, `gap` ms apart
  function rebuild() {
    if (running) again = true;
    if (queued || running) return;
    queued = true;
    setTimeout(async () => {
      queued = false;
      running = true;
      try {
        await build();
      } catch (error) {
        log(`building views failed: ${error.stack || error}`);
      }
      running = false;
      if (again) {
        again = false;
        rebuild();
      }
    }, Math.max(0, gap - (Date.now() - builtAt)));
  }

  function someViews(ids) {
    const key = [...ids].sort().join(',');
    let saved = some.get(key);
    if (!saved) {
      if (some.size > 50) some = new Map();
      some.set(key, (saved = { at: 0, views: null, building: null }));
    }
    const age = Date.now() - saved.at;
    if (saved.views) {
      const news = Math.max(0, ...ids.map((id) => (friends.some((game) => game.id === id) ? changed.get(id) || 0 : ownChanged)));
      if (age < SOME_LEAST || (news <= saved.at && age < SOME_MOST)) return saved.views;
    }
    if (!saved.building) {
      const at = Date.now();
      saved.building = worker.run('some', () => ({ games: plain(every().filter((game) => ids.includes(game.id))) }), true)
        .then((views) => { [saved.at, saved.views] = [at, views]; return views; })
        .finally(() => { saved.building = null; });
      saved.building.catch((error) => log(`building views for ${key} failed: ${error.message}`));
    }
    if (!saved.views || age > TOO_OLD) return saved.building;
    return Promise.race([saved.building.catch(() => {}), sleep(WAIT)]).then(() => saved.views);
  }

  // A picked range: built when asked, for just the games asked about, kept a minute
  function customViews(range, ids) {
    const key = `${range.key}|${ids ? [...ids].sort().join(',') : '*'}`;
    const saved = custom.get(key);
    if (saved && Date.now() - saved.at < CUSTOM_KEPT) return saved.views;
    if (custom.size > 40) custom = new Map();
    const views = worker.run('custom', () => ({ games: plain(ids ? every().filter((game) => ids.includes(game.id)) : games), friends: ids ? [] : plain(friends), range }), true);
    custom.set(key, { at: Date.now(), views });
    views.catch(() => { if (custom.get(key)?.views === views) custom.delete(key); });
    return views;
  }

  return {
    rebuild, someViews, customViews,
    start() {
      first = build(true);
      first.catch((error) => {
        log(`building views failed: ${error.stack || error}`);
        first = null;
        setTimeout(rebuild, 1000);
      });
      return first;
    },
    // Our games' pages (the first time, once they're built)
    allViews: () => all || first || new Map(),
    // A friend's game sent something
    touch: (id) => changed.set(id, Date.now()),
    // After a change the owner made: resolves once every page has it
    async rebuildNow() {
      await build(true);
      some = new Map();
      custom = new Map(); // picked ranges were built with the games as they were
    },
    builtAt: () => Math.floor(builtAt / 1000),
    backup: (dir) => worker.run('backup', () => ({ dir })),
  };
}
