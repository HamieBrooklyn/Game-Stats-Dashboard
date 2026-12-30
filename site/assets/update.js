// The Update button, over the line with the connection. It's for two things, with one number for both (version.json):
// - these pages, in a browser and in the apps: a press loads the page again;
// - the Mac and Windows app itself, which finds its new versions (app/src/update.rs) and says how it goes:
//   { version, state: ready | downloading | restarting | failed, done: percent }. This one goes first: it brings both.

import { h } from './format.js';
import { notice } from './ui.js';
import { APP } from './native.js';

const RELEASES = 'https://github.com/HamieBrooklyn/Game-Stats-Dashboard/releases/latest';
const LOOK_EVERY = 60 * 1000;
const desktop = Boolean(APP) && !APP.phone;

let button = null, label = null, app = null, offered = null;
let mine = null, newest = null; // these pages' version.json, and the one there is now
let looked = 0;

const higher = (a, b) => {
  const [left, right] = [a, b].map((version) => version.split('.').map(Number));
  const at = left.findIndex((part, index) => part !== right[index]);
  return at >= 0 && left[at] > right[at];
};
const read = async (address) => {
  const response = await fetch(address, { cache: 'no-store' });
  if (!response.ok) throw new Error(`${response.status}`);
  const found = await response.json();
  if (!/^\d+\.\d+\.\d+$/.test(found.version)) throw new Error('not a version');
  return found;
};

const appBusy = () => app?.state === 'downloading' || app?.state === 'restarting';
const pagesNew = () => Boolean(mine && newest && higher(newest.version, mine.version));

function press() {
  if (appBusy()) return;
  if (app?.version) APP.call('install-update').catch((error) => notice(error.message));
  else if (pagesNew()) location.reload();
  else window.open(RELEASES);
}

function draw() {
  if (!button) return;
  const old = desktop && !APP.updates; // 1.0.0 can't update itself yet: once more by hand
  button.hidden = !(app?.version || pagesNew() || old);
  button.setAttribute('aria-disabled', String(appBusy()));
  button.style.setProperty('--done', `${app?.state === 'restarting' ? 100 : app?.state === 'downloading' ? app.done : 0}%`);
  if (app?.version) {
    button.replaceChildren({ downloading: `Downloading ${app.done}%`, restarting: 'Restarting…' }[app.state] || `Update the app to ${app.version}`);
    button.title = appBusy() ? '' : `Game Stats ${app.version} is ready. You have ${APP.version}. It downloads, then starts again by itself.`;
  } else if (pagesNew()) {
    button.replaceChildren(`Update to ${newest.version}`);
    button.title = newest.news || '';
  } else if (old) {
    button.replaceChildren('Get the new app');
    button.title = 'Download it one last time: from then on it updates by itself';
  }
  if (label && mine) {
    label.textContent = mine.version;
    label.title = `Game Stats ${mine.version}${desktop ? ` in app ${APP.version}` : ''}. ${mine.news || ''}`;
  }
}

// (the button is out of sight in a narrow window, so it's said once too)
function offer(version, text) {
  if (offered === version) return;
  offered = version;
  notice(text, { label: 'Update', run: press });
}

// What the app says about its own new version, as text
export function hearUpdate(text) {
  app = typeof text === 'string' ? JSON.parse(text) : text;
  draw();
  if (!app?.version) return;
  if (app.state === 'failed') notice("The update didn't work. Try again, or download it.", { label: 'Download', run: () => window.open(RELEASES) });
  else if (app.state === 'ready') offer(`app ${app.version}`, `Game Stats ${app.version} is ready`);
}

// Are there newer pages than these? `now`: don't wait for the next time
export async function lookForPages(now = false) {
  if (!mine || (!now && (document.hidden || Date.now() - looked < LOOK_EVERY / 2))) return;
  looked = Date.now();
  try { newest = await read(new URL(`assets/version.json?${looked}`, document.baseURI)); } catch { return; } // (offline, or it's just restarting: next time)
  draw();
  if (pagesNew() && !app?.version) offer(newest.version, `Game Stats ${newest.version} is ready`);
}

// The sign-in screen covers the list of games: there it's before `element` (whoever signs in loads the page again)
export const updatesBefore = (element) => button && element.before(button);

// Puts the button at the top of `foot`, and these pages' version in `where`
export async function startUpdates(foot, where) {
  label = where;
  button = h('button', { type: 'button', class: 'button app-update', hidden: true, onclick: press });
  foot.prepend(button);
  draw();
  if (desktop && APP.updates) APP.call('update').then(hearUpdate, () => {});
  try { mine = await read(new URL('version.json', import.meta.url)); } catch { return; }
  draw();
  // Just updated: say what's new, once
  try {
    const before = localStorage.getItem('version');
    if (before && higher(mine.version, before)) notice(`Updated to ${mine.version}. ${mine.news || ''}`, {});
    localStorage.setItem('version', mine.version);
  } catch {}
  setInterval(lookForPages, LOOK_EVERY);
  document.addEventListener('visibilitychange', () => lookForPages());
  lookForPages();
}
