// The Mac and Windows app's Update button, over the line with the connection. The app (app/src/update.rs) finds new versions
// and says how it goes: { version, state: ready | downloading | restarting | failed, done: percent }.

import { h } from './format.js';
import { notice } from './ui.js';
import { APP } from './native.js';

const RELEASES = 'https://github.com/HamieBrooklyn/Game-Stats-Dashboard/releases/latest';

let button = null, now = null, offered = null;

function press() {
  if (now?.state === 'downloading' || now?.state === 'restarting') return;
  APP.call('install-update').catch((error) => notice(error.message));
}

// What the app says, as text
export function hearUpdate(text) {
  now = typeof text === 'string' ? JSON.parse(text) : text;
  if (!button || !now?.version) return;
  const busy = now.state === 'downloading' || now.state === 'restarting';
  button.hidden = false;
  button.setAttribute('aria-disabled', String(busy));
  button.style.setProperty('--done', `${now.state === 'restarting' ? 100 : now.state === 'downloading' ? now.done : 0}%`);
  button.replaceChildren({ downloading: `Downloading ${now.done}%`, restarting: 'Restarting…' }[now.state] || `Update to ${now.version}`);
  button.title = busy ? '' : `Game Stats ${now.version} is ready. You have ${APP.version}. It downloads, then starts again by itself.`;
  if (now.state === 'failed') notice("The update didn't work. Try again, or download it.", { label: 'Download', run: () => window.open(RELEASES) });
  // (the button is out of sight in a narrow window)
  else if (now.state === 'ready' && offered !== now.version) notice(`Game Stats ${now.version} is ready`, { label: 'Update', run: press });
  offered = now.version;
}

// The sign-in screen covers the list of games: there it's before `element` (whoever signs in loads the page again)
export const updatesBefore = (element) => button && element.before(button);

// Puts the button at the top of `foot`
export function startUpdates(foot) {
  if (!APP || APP.phone) return;
  button = h('button', { type: 'button', class: 'button app-update', hidden: true, onclick: () => (APP.updates ? press() : window.open(RELEASES)) });
  foot.prepend(button);
  if (APP.updates) APP.call('update').then(hearUpdate, () => {});
  else {
    // 1.0.0 can't update itself yet: once more by hand
    button.hidden = false;
    button.textContent = 'Get the new app';
    button.title = 'Download it one last time: from then on it updates by itself';
  }
}
