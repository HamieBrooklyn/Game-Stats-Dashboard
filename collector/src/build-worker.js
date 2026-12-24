// The thread that builds the pages (builder.js starts it). Adding up a few months of every game takes seconds, and in
// the collector's own thread nothing else happens meanwhile: no page is answered and no game's stats are taken in.
// It has its own connection to the database, and forgets what the collector says has changed before every job.

import { parentPort, workerData } from 'node:worker_threads';
import { openDatabase } from './db.js';
import { openMinutes } from './minutes.js';
import { trackMilestones } from './milestones.js';
import { buildViews, buildCustomViews, friendRow, gameStatus } from './views.js';
import * as S from './stats.js';

const db = openDatabase(workerData.file);
const minutes = workerData.minutesFile ? openMinutes(workerData.minutesFile) : null;

// What the owner's list shows of the friends' games. One that can't be shown is left out: it never stops our own pages.
function friendRows(friends, notes) {
  return friends.flatMap((game) => {
    try {
      return [friendRow(game, db)];
    } catch (error) {
      notes.push(`${game.id}: can't be listed: ${error.message}`);
      return [];
    }
  });
}

// Milestones reached since the last build are saved before it, so they show at once. Only games reading normally are
// checked: a game that's still loading would look like it had nothing yet.
function milestones(games, notes) {
  try {
    const at = S.now();
    const sources = db.sources();
    const added = trackMilestones(games, db, at, (game) => gameStatus(game, sources, (key) => db.entry(game.id, key)?.value, at).state === 'ok');
    for (const item of added) if (!item.quiet) notes.push(`milestone: ${item.game} reached ${item.kind} ${item.value}`);
  } catch (error) {
    notes.push(`checking milestones failed: ${error.stack || error}`);
  }
}

const jobs = {
  all({ games, friends }, notes) {
    milestones(games, notes);
    return db.snapshot(() => buildViews(games, db, S.now(), friendRows(friends, notes)));
  },
  // The pages of someone who sees only some games. With several, only the pages about all of them together: a single
  // game's page is the same for everyone who sees it (viewGate).
  some({ games }) {
    const views = db.snapshot(() => buildViews(games, db));
    if (games.length > 1) for (const key of [...views.keys()]) if (key.startsWith('/v1/games/')) views.delete(key);
    return views;
  },
  custom: ({ games, friends, range }, notes) => db.snapshot(() => buildCustomViews(games, db, range, S.now(), minutes, friendRows(friends, notes))),
  backup: ({ dir }) => db.backup(dir),
};

parentPort.on('message', ({ id, job, data, changes }) => {
  const notes = [];
  try {
    db.forget(changes);
    const result = jobs[job](data, notes);
    parentPort.postMessage({ id, result, notes });
    db.saveSlim();
  } catch (error) {
    parentPort.postMessage({ id, error: String(error?.stack || error), notes });
  }
});
