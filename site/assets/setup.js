// The "Add a game" page: pick your games, send one message to your AI, and see each game connect (collector/src/setup.js).
// The three panels are the three steps, in order; each one's block fills in once it's done.

import { h, timeAgo } from './format.js';
import { panel, notice } from './ui.js';
import { gameMark, shortName } from './games.js';

let made = null; // the message just made: { prompt, expiresAt }, kept until the page is left
let choices = null; // their games on Roblox: { games, partial } or { error }
let picked = new Set(); // universe ids ticked
let link = ''; // what's typed in the link box
let working = false;
export const setupBusy = () => working;
export function leaveSetup() {
  made = null;
  choices = null;
  picked = new Set();
  link = '';
}

const step = (number, done, title) => [h('span', { class: `step-block${done ? ' done' : ''}`, 'aria-hidden': 'true' }, done ? '✓' : String(number)), h('span', {}, title), done ? h('span', { class: 'sr-only' }, ' (done)') : null];
const sub = (text) => h('p', { class: 'card-sub' }, text);

// What's going on with a game, and what happens next
function stateOf(game) {
  if (game.state === 'live') return ['ok', `Live, ${game.playing} playing`, null];
  if (game.state === 'idle') return ['', 'No servers running', `Last heard ${timeAgo(game.heardAt)}. Its stats start again when someone plays.`];
  if (game.state === 'tested') return ['pending', 'Works in Studio', 'Now publish the game. Its stats start when a server runs the new version.'];
  if (game.connected) return ['pending', 'Your AI is adding it', 'Next it says hello from Studio, and shows up here.'];
  return ['pending', 'Waiting for your AI', null];
}

// ctx: { data (GET /v1/setup), api, post, rerender, reload, leave(id) }
export function setupPage({ data, api, post, rerender, reload }) {
  const { games } = data;
  // Runs one change; the page is drawn again after it, with what it says when it fails
  const act = async (task) => {
    if (working) return;
    working = true;
    rerender();
    try {
      await task();
    } catch (error) {
      notice(error.message);
    }
    working = false;
    await reload();
  };

  if (!data.roblox) {
    return [panel('Add a game', h('p', {}, "Sign in with Roblox to add games. You're signed in with the dashboard secret, which has no Roblox account to look games up for."))];
  }
  if (!choices) {
    api('/v1/setup/choices').then(({ data: found }) => { choices = found; }, (error) => { choices = { games: [], error: error.message }; }).then(rerender);
  }

  // 1. Which games
  const free = (choices?.games || []).filter((game) => !game.added);
  const addPicked = h('button', { class: 'button primary', type: 'button', disabled: working || !picked.size, onclick: () => act(async () => {
    await post('/v1/setup/add', { universes: [...picked] });
    picked = new Set();
    choices = null;
  }) }, picked.size > 1 ? `Add ${picked.size} games` : 'Add game');
  const pick = (game) => h('label', { class: 'setup-game' },
    h('input', { type: 'checkbox', checked: picked.has(game.universeId), disabled: working, onchange: (event) => { if (event.target.checked) picked.add(game.universeId); else picked.delete(game.universeId); rerender(); } }),
    gameMark({ icon: game.icon, slot: (game.universeId % 9) + 1 }, 40),
    h('span', { class: 'setup-name' }, h('strong', {}, shortName(game.name)), h('span', { class: 'muted' }, game.owner === 'You' ? 'Your game' : game.owner)));
  const linkBox = h('input', { class: 'input', type: 'text', value: link, placeholder: 'https://www.roblox.com/games/…', 'aria-label': 'Game link', oninput: (event) => { link = event.target.value; } });
  const byLink = h('form', { class: 'invite-form', onsubmit: (event) => { event.preventDefault(); if (link.trim()) act(async () => { await post('/v1/setup/add', { link }); link = ''; choices = null; }); } },
    linkBox, h('button', { class: 'button', type: 'submit', disabled: working }, 'Add by link'));
  const list = !choices ? h('p', { class: 'note' }, 'Looking up your games on Roblox…')
    : free.length ? [h('div', { class: 'setup-games' }, free.map(pick)), h('div', {}, addPicked)]
      : h('p', { class: 'note' }, choices.error || (games.length ? 'All your public games are added.' : 'No public games found on your account or in groups where you have a role.'));
  const choosing = [list, choices?.partial ? h('p', { class: 'note' }, "Roblox didn't answer for everything. Reload to try again.") : null,
    h('p', { class: 'note' }, "Not in the list? Paste the game's link. It has to be yours, or belong to a group you're in."), byLink];
  const first = panel(step(1, games.length > 0, 'Choose your games'), sub('The games whose stats you want to see here.'),
    games.length ? h('details', { class: 'setup-more', open: picked.size > 0 || link ? true : null }, h('summary', {}, `${games.length} added. Add another`), h('div', { class: 'setup-choose' }, choosing)) : choosing);

  // 2. The message
  const making = h('button', { class: `button${made ? '' : ' primary'}`, type: 'button', disabled: working || !games.length, onclick: () => act(async () => { made = await post('/v1/setup/prompt', {}); }) }, made ? 'Make a new one' : 'Get the message');
  const message = made ? h('textarea', { class: 'input setup-message', readonly: true, rows: '13', 'aria-label': 'Message for your AI', onfocus: (event) => event.target.select() }, made.prompt) : null;
  const copy = made ? h('button', { class: 'button primary', type: 'button', onclick: async () => {
    try {
      await navigator.clipboard.writeText(made.prompt);
      copy.textContent = 'Copied';
    } catch {
      message.focus();
    }
  } }, 'Copy message') : null;
  const connected = games.length > 0 && games.every((game) => game.connected);
  const second = panel(step(2, connected, 'Send it to your AI'), sub('Any AI that can work on your game: Claude Code, Codex, Cursor, or one connected to Roblox Studio.'),
    made ? message : h('p', { class: 'note' }, games.length ? "The message has the package's link and a setup code. Your AI asks which game it's for, then does the rest." : 'Choose a game first.'),
    h('div', { class: 'filters' }, copy, making),
    made ? h('p', { class: 'note' }, `The code in it is yours alone and works until ${new Date(made.expiresAt * 1000).toLocaleString(undefined, { weekday: 'long', hour: '2-digit', minute: '2-digit' })}. A new message stops the one before.`) : null);

  // 3. Connected?
  const row = (game) => {
    const [dot, title, next] = stateOf(game);
    return h('li', { class: 'setup-row' }, gameMark(game, 40),
      h('div', { class: 'setup-name' }, h('strong', {}, shortName(game.name)), h('span', { class: 'status' }, h('span', { class: `dot ${dot}` }), title), next ? h('span', { class: 'note' }, next) : null),
      h('div', { class: 'filters' },
        game.firstStatsAt ? h('a', { class: 'button small', href: `#/overview?game=${encodeURIComponent(game.id)}` }, 'See its stats') : null,
        game.connected ? h('button', { class: 'button small', type: 'button', disabled: working, title: 'If its connection code got out: every copy of it stops working', onclick: () => {
          if (confirm(`Disconnect ${game.name}? Its stats stop coming in until your AI connects it again. What's here stays.`)) act(() => post('/v1/setup/cut-off', { game: game.id }));
        } }, 'Disconnect') : null,
        h('button', { class: 'button small danger', type: 'button', disabled: working, onclick: () => {
          if (confirm(`Remove ${game.name} and everything the dashboard has about it? The game keeps its own stats.`)) act(async () => { await post('/v1/setup/remove', { game: game.id }); choices = null; });
        } }, 'Remove')));
  };
  const third = panel(step(3, games.length > 0 && games.every((game) => game.firstStatsAt), 'Publish and watch'), sub('When your AI is done, publish the game. This page updates by itself.'),
    games.length ? h('ul', { class: 'setup-rows' }, games.map(row)) : h('p', { class: 'note' }, 'Your games show up here.'));
  return [first, second, third];
}
