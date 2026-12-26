// The Trends page's side in the collector's own thread: starts trends-worker.js, keeps its latest pages ready, and
// passes questions on. When the thread stops it's started again.

import crypto from 'node:crypto';
import { Worker } from 'node:worker_threads';

const PATIENCE = 45000; // ms: the longest somebody waits for a word

export function createTrendsThread({ file, statsFile, log, onPages = () => {}, script = new URL('./trends-worker.js', import.meta.url) }) {
  let worker = null, stopped = false, nextId = 1, followed = [];
  let pages = {}; // scope -> { json, etag }
  const waiting = new Map();

  function start() {
    const made = new Worker(script, { workerData: { file, statsFile } });
    worker = made;
    made.on('message', (message) => {
      if (message.note) return log(message.note);
      if (message.pages) {
        pages = Object.fromEntries(Object.entries(message.pages).map(([scope, json]) => [scope, { json, etag: `"${crypto.createHash('sha1').update(json).digest('base64url')}"` }]));
        return onPages();
      }
      const asked = waiting.get(message.id);
      waiting.delete(message.id);
      if (message.error) asked?.reject(new Error(message.error));
      else asked?.resolve(message.result);
    });
    made.on('error', (error) => log(`the trends thread failed: ${error.stack || error}`));
    made.on('exit', () => {
      for (const { reject } of waiting.values()) reject(new Error('Try again in a minute.'));
      waiting.clear();
      if (!stopped) setTimeout(() => { if (!stopped) start(); }, 30000).unref();
    });
    made.postMessage({ job: 'followed', data: followed });
  }

  function ask(job, data) {
    if (!worker || stopped) return Promise.reject(new Error("Trends isn't running."));
    return new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => { waiting.delete(id); reject(new Error('That took too long. Try again.')); }, PATIENCE);
      const done = (finish) => (value) => { clearTimeout(timer); finish(value); };
      waiting.set(id, { resolve: done(resolve), reject: done(reject) });
      worker.postMessage({ id, job, data });
    });
  }

  return {
    start,
    stop() { stopped = true; return worker?.terminate(); },
    page: (scope) => pages[scope] || pages.all || null,
    lookup: (word, quick = false) => ask('lookup', { word, quick }),
    games: (ids) => ask('games', { ids }),
    follow(words) { followed = words; worker?.postMessage({ job: 'followed', data: words }); },
  };
}
