// The thread the Trends page's work runs in (trends.js starts it): adding up a month of 4,000 games takes a second or
// two, which would stop everything in the collector's own thread.

import { parentPort, workerData } from 'node:worker_threads';
import { createTrends } from './trendcore.js';

const log = (message) => parentPort.postMessage({ note: message });
const trends = createTrends({ file: workerData.file, statsFile: workerData.statsFile, log });
let followed = [];
let pages = null;

function publish() {
  pages = trends.build();
  parentPort.postMessage({ pages: Object.fromEntries(Object.entries(pages).map(([scope, page]) => [scope, JSON.stringify({ scope, ...page })])) });
}

const attempt = async (name, task) => {
  try {
    await task();
    return true;
  } catch (error) {
    log(`trends: ${name} failed: ${error.message}`);
    return false;
  }
};

const at = () => Math.floor(Date.now() / 1000);
// The icons of the games the page shows
async function icons() {
  const shown = Object.values(pages || {}).flatMap((page) => [...page.fresh, ...page.climbing].map((game) => game.universe).concat(page.words.slice(0, 80).map((row) => row.top?.universe).filter(Boolean)));
  await trends.readIcons(shown);
  publish();
}
async function main() {
  if (trends.state('readAt') && await attempt('building', publish)) await attempt('icons', icons); // what's known already, at once
  let read = trends.state('readAt', 0), web = 0;
  for (;;) {
    if (at() - read >= 3600) {
      // (first the genre games' weeks of history and the charts, so there's a page in seconds)
      if (!trends.state('readAt')) { await attempt('history', async () => { trends.copyPeers(); await trends.readCharts(); publish(); await icons(); }); }
      if (await attempt('charts', trends.hourly)) read = at();
      else read = at() - 3000; // again in 10 minutes
      if (at() - web >= 3600) { await attempt('Google feed', trends.readWeb); web = at(); }
      await attempt('building', publish);
      await attempt('icons', icons);
    }
    if (at() - trends.state('searchesAt', 0) >= 6 * 3600 && await attempt('searches', trends.readSearches)) await attempt('building', publish);
    await attempt('search interest', () => trends.nextWord(followed, pages?.all));
    await new Promise((resolve) => setTimeout(resolve, 75 * 1000));
  }
}
main();

const jobs = {
  lookup: ({ word, quick }) => trends.lookup(word, { quick }),
  games: ({ ids }) => trends.gameInfo(ids),
};
parentPort.on('message', async ({ id, job, data }) => {
  if (job === 'followed') { followed = data; return; }
  try {
    parentPort.postMessage({ id, result: await jobs[job](data) });
  } catch (error) {
    parentPort.postMessage({ id, error: error.message });
  }
});
