// Who's on a board: inviting people from your chat, the link for everyone else, and which games a plan is for.

import { HOME } from './native.js';
import { h } from './format.js';
import { gameMark, shortName } from './games.js';
import { notice } from './ui.js';
import { live } from './live.js';
import { dialog, faceOf } from './planui.js';
import { addPeople } from './chat.js';

const boardOf = (id) => live.state?.boards.find((board) => board.id === id);
const roleName = { own: 'Made it', edit: 'Can change it', view: 'Can look' };

export function shareDialog(id) {
  let off = () => {};
  const shown = dialog('Plan together', (close, draw) => {
    const board = boardOf(id);
    if (!board) return [h('p', { class: 'note' }, 'That board isn’t there any more.')];
    const mine = board.role === 'own', on = new Set(board.people.map((entry) => entry.id));
    const act = (body, what = 'invite') => live.ask(what, { board: id, ...body }).catch((error) => { notice(error.message); draw(); });
    const row = (person, ...rest) => h('li', {}, faceOf(person), h('span', { class: 'pl-who' }, h('strong', {}, person.name, person.id === live.state.me.id ? ' (you)' : ''), h('small', {}, person.online ? 'Here now' : person.username ? `@${person.username}` : '')), rest);
    const people = h('ul', { class: 'pl-people' }, board.people.map((entry) => row(live.person(entry.id), mine && entry.role !== 'own'
      ? h('select', { class: 'select', 'aria-label': `What ${live.person(entry.id).name} can do`, onchange: (event) => act({ person: entry.id, role: event.target.value === 'off' ? null : event.target.value }) }, [['edit', 'Can change it'], ['view', 'Can look'], ['off', 'Take off the board']].map(([value, label]) => h('option', { value, selected: entry.role === value }, label)))
      : h('span', { class: 'note' }, roleName[entry.role]))));
    if (!mine) return [h('p', { class: 'note' }, `${live.person(board.owner).name} made this board and decides who’s on it.`), people, h('button', { type: 'button', class: 'button danger', onclick: () => { if (confirm(`Leave “${board.title}”?`)) act({}, 'leave').then(close); } }, 'Leave the board')];
    const others = live.state.contacts.filter((person) => !on.has(person));
    const address = board.code ? `${HOME}/#/plans?join=${board.code}` : '';
    return [people,
      h('h3', {}, 'Invite'),
      others.length ? h('ul', { class: 'pl-people' }, others.map((person) => row(live.person(person), h('button', { type: 'button', class: 'button small', onclick: () => act({ person, role: 'edit' }) }, 'Invite')))) : h('p', { class: 'note' }, live.state.contacts.length ? 'Everyone in your chat is on it.' : 'Nobody in your chat yet. Roblox friends show up once they’ve signed in here.'),
      h('div', {}, h('button', { type: 'button', class: 'button small', onclick: addPeople }, 'Add someone to your chat')),
      h('h3', {}, 'Or send a link'),
      board.code ? [h('div', { class: 'pl-row' }, h('input', { class: 'input', readonly: true, value: address, 'aria-label': 'Invite link', onfocus: (event) => event.target.select() }), h('button', { type: 'button', class: 'button primary', onclick: (event) => navigator.clipboard.writeText(address).then(() => { event.target.textContent = 'Copied'; }, () => notice('Select the link and copy it.')) }, 'Copy')),
        h('div', { class: 'filters' }, h('span', { class: 'note' }, `Anyone who signs in with it ${board.codeRole === 'view' ? 'can look at' : 'can change'} this board.`), h('button', { type: 'button', class: 'button small', onclick: () => act({ on: false }, 'link') }, 'Turn it off'))]
        : h('div', { class: 'filters' }, h('button', { type: 'button', class: 'button', onclick: () => act({ on: true, role: 'edit' }, 'link') }, 'Make a link to change it'), h('button', { type: 'button', class: 'button', onclick: () => act({ on: true, role: 'view' }, 'link') }, 'Make a link to look'))];
  });
  off = live.on('state', () => { if (!shown.box.contains(document.activeElement) || document.activeElement.localName !== 'select') shown.draw(); });
  shown.box.addEventListener('close', () => off());
}

// Ticking games. chosen: a Set of ids, changed in place.
export function gamePicks(games, chosen, changed = () => {}) {
  if (!games.length) return h('p', { class: 'note' }, 'You have no games here yet. You can still plan, and pick one later.');
  return h('div', { class: 'pl-game-picks', role: 'group', 'aria-label': 'Games' }, games.map((game) => h('button', { type: 'button', 'aria-pressed': String(chosen.has(game.id)), title: game.name, onclick: (event) => { if (chosen.has(game.id)) chosen.delete(game.id); else chosen.add(game.id); event.currentTarget.setAttribute('aria-pressed', String(chosen.has(game.id))); changed(); } }, gameMark(game, 32), h('span', {}, shortName(game.name)))));
}
export function gamesDialog(id, games) {
  const chosen = new Set(boardOf(id)?.games || []);
  dialog('Which games is this for?', (close) => [
    h('p', { class: 'note' }, 'The plan shows up under these games, and the AI gets their stats and feedback when everyone on the board can see them.'),
    gamePicks(games, chosen),
    h('button', { type: 'button', class: 'button primary', onclick: () => live.ask('edit', { board: id, games: [...chosen] }).then(close, (error) => notice(error.message)) }, 'Save'),
  ]);
}
