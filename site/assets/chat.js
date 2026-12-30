// The team chat, on every page: a button at the bottom right with who's around, and a window with your people, your
// chats and what's being said. A board shows its own chat in its side panel with the same `thread`.

import { h } from './format.js';
import { notice } from './ui.js';
import { live, fileUrl, upload } from './live.js';
import { clock, closeMenu, dialog, faceOf, icon, iconButton, linked, menu, nearBottom } from './planui.js';

const mine = (id) => id === live.state?.me.id;
const roomOf = (id) => live.state?.rooms.find((room) => room.id === id) || null;
const directId = (id) => `d:${[live.state.me.id, id].sort((a, b) => (a < b ? -1 : 1)).join(':')}`;

export function roomName(room) {
  if (room.kind === 'direct') return live.person(room.people.find((id) => !mine(id))).name;
  return room.name || room.people.filter((id) => !mine(id)).map((id) => live.person(id).name).join(', ') || 'Only you';
}
const preview = (message) => (message ? `${mine(message.by) ? 'You: ' : ''}${message.text || (message.files.length ? 'Sent a picture' : message.ref ? `Shared from ${message.ref.title}` : '')}`.replace(/\s+/g, ' ') : 'No messages yet');

// --- One conversation ---
// openBoard(board, itemIds): follows a quote to where it came from. Returns { node, stop, attach(ref), focus }.
export function thread(room, { openBoard, placeholder = 'Message' } = {}) {
  const list = h('div', { class: 'ct-list', role: 'log', 'aria-live': 'polite', tabindex: '0' });
  const typing = h('div', { class: 'ct-typing', 'aria-live': 'polite' });
  const input = h('textarea', { class: 'ct-input', rows: '1', placeholder, 'aria-label': placeholder, maxlength: '4000' });
  const waitingFor = h('div', { class: 'ct-attached' });
  const pick = h('input', { type: 'file', accept: 'image/*,video/*', multiple: true, hidden: true });
  let messages = [], more = false, files = [], ref = null, sending = false, typedAt = 0, stopped = false;
  const typists = new Map();

  const bubble = (message, before) => {
    const own = mine(message.by), person = live.person(message.by);
    const follows = before && before.by === message.by && message.at - before.at < 300;
    const day = !before || new Date(before.at * 1000).toDateString() !== new Date(message.at * 1000).toDateString();
    return [day ? h('div', { class: 'ct-day' }, new Date(message.at * 1000).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })) : null,
      h('div', { class: `ct-message${own ? ' own' : ''}${follows && !day ? ' follows' : ''}` },
        own || (follows && !day) ? null : h('div', { class: 'ct-by' }, faceOf(person, 22), person.name),
        h('div', { class: 'ct-bubble', title: clock(message.at) },
          message.ref ? h('button', { type: 'button', class: 'ct-ref', onclick: () => openBoard?.(message.ref.board, message.ref.items.map((item) => item.id)) }, h('small', {}, `From ${message.ref.title}`), message.ref.items.slice(0, 4).map((item) => h('span', {}, item.label)), message.ref.items.length > 4 ? h('span', {}, `and ${message.ref.items.length - 4} more`) : null) : null,
          message.files.map((file) => (file.kind === 'video' ? h('video', { src: fileUrl(file.id), controls: true, preload: 'metadata', playsinline: true }) : h('a', { href: fileUrl(file.id), target: '_blank', rel: 'noopener' }, h('img', { src: fileUrl(file.id), alt: file.name, loading: 'lazy' })))),
          message.text ? h('p', {}, linked(message.text)) : null),
        own ? h('button', { type: 'button', class: 'ct-unsay', 'aria-label': 'Delete this message', title: 'Delete', onclick: () => live.ask('unsay', { id: message.id }).catch((error) => notice(error.message)) }, icon('trash')) : null)];
  };
  function draw(keep = false) {
    const stick = !keep && nearBottom(list), height = list.scrollHeight;
    list.replaceChildren(...[more ? h('button', { type: 'button', class: 'button small ct-older', onclick: older }, 'Show older') : null,
      messages.length ? messages.map((message, index) => bubble(message, messages[index - 1])) : h('p', { class: 'ct-empty' }, 'Nothing here yet. Say hi.')].flat(3).filter(Boolean));
    if (keep) list.scrollTop += list.scrollHeight - height;
    else if (stick) list.scrollTop = list.scrollHeight;
  }
  const seen = () => { const last = messages.at(-1); if (last && !document.hidden && list.isConnected && (roomOf(room)?.unread ?? 0) > 0) live.ask('read', { room, id: last.id }).catch(() => {}); };
  async function load() {
    try {
      const answer = await live.ask('history', { room });
      if (stopped) return;
      ({ messages, more } = answer);
      draw();
      list.scrollTop = list.scrollHeight;
      seen();
    } catch (error) {
      if (!error.offline) list.replaceChildren(h('p', { class: 'ct-empty' }, error.message));
    }
  }
  async function older() {
    const answer = await live.ask('history', { room, before: messages[0].id }).catch(() => null);
    if (!answer) return;
    messages = [...answer.messages, ...messages];
    more = answer.more;
    draw(true);
  }
  const grow = () => { input.style.height = 'auto'; input.style.height = `${Math.min(140, input.scrollHeight)}px`; };
  function drawAttached() {
    waitingFor.replaceChildren(...[
      ref ? h('span', { class: 'ct-chip' }, icon('link'), h('span', {}, ref.label), iconButton('close', 'Leave it out', () => { ref = null; drawAttached(); })) : null,
      ...files.map((file) => h('span', { class: 'ct-chip' }, h('span', {}, file.id ? file.name : `${file.name} ${Math.round(file.done * 100)}%`), iconButton('close', 'Leave it out', () => { files = files.filter((entry) => entry !== file); drawAttached(); })))].filter(Boolean));
  }
  function add(list) {
    for (const file of list) {
      const entry = { name: file.name || 'Picture', done: 0, id: null };
      files.push(entry);
      upload(file, `r:${room}`, (done) => { entry.done = done; drawAttached(); }).then((saved) => { entry.id = saved.id; }, (error) => { files = files.filter((other) => other !== entry); notice(error.message); }).then(drawAttached);
    }
    drawAttached();
  }
  async function send() {
    if (sending) return;
    if (files.some((file) => !file.id)) return notice('Still uploading. Send it in a moment.');
    const text = input.value.trim();
    if (!text && !files.length && !ref) return;
    sending = true;
    try {
      await live.ask('say', { room, text, files: files.map((file) => file.id), ref: ref && { board: ref.board, items: ref.items } });
      input.value = ''; files = []; ref = null;
      grow(); drawAttached();
      list.scrollTop = list.scrollHeight;
    } catch (error) {
      notice(error.message);
    }
    sending = false;
    input.focus();
  }
  input.addEventListener('input', () => { grow(); if (Date.now() - typedAt > 2500 && input.value) { typedAt = Date.now(); live.send({ t: 'typing', room }); } });
  input.addEventListener('keydown', (event) => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); send(); } });
  input.addEventListener('paste', (event) => { if (event.clipboardData.files.length) { event.preventDefault(); add(event.clipboardData.files); } });
  pick.addEventListener('change', () => { add(pick.files); pick.value = ''; });
  const drawTyping = () => { const names = [...typists.keys()].map((id) => live.person(id).name); typing.textContent = names.length ? `${names.join(' and ')} ${names.length > 1 ? 'are' : 'is'} typing…` : ''; };
  const off = [
    live.on('message', ({ message }) => { if (message.room !== room) return; clearTimeout(typists.get(message.by)); typists.delete(message.by); drawTyping(); messages.push(message); draw(); if (mine(message.by)) list.scrollTop = list.scrollHeight; }),
    live.on('unsaid', (message) => { if (message.room === room) { messages = messages.filter((entry) => entry.id !== message.id); draw(); } }),
    live.on('typing', (message) => { if (message.room !== room) return; clearTimeout(typists.get(message.id)); typists.set(message.id, setTimeout(() => { typists.delete(message.id); drawTyping(); }, 4000)); drawTyping(); }),
    live.on('state', seen), live.on('up', load),
  ];
  document.addEventListener('visibilitychange', seen);
  const node = h('div', { class: 'ct-thread' }, list, typing, h('div', { class: 'ct-write' }, waitingFor, h('div', { class: 'ct-line' }, iconButton('picture', 'Send a picture or video', () => pick.click()), pick, input, iconButton('send', 'Send', send, { class: 'icon-button ct-send' }))));
  node.addEventListener('dragover', (event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); });
  node.addEventListener('drop', (event) => { if (event.dataTransfer.files.length) { event.preventDefault(); event.stopPropagation(); add(event.dataTransfer.files); } });
  load();
  return {
    node, focus: () => input.focus(),
    attach(given) { ref = given; drawAttached(); input.focus(); },
    stop() { stopped = true; for (const undo of off) undo(); document.removeEventListener('visibilitychange', seen); for (const timer of typists.values()) clearTimeout(timer); },
  };
}

// --- Adding people ---
export function addPeople() {
  let said = '';
  dialog('Add someone', (close, draw) => {
    const { others, asked, link } = live.state;
    const name = h('input', { class: 'input', placeholder: '@username or profile link', 'aria-label': 'Roblox username', autocomplete: 'off', spellcheck: 'false' });
    const add = async (body) => {
      try {
        const answer = await live.ask('add', body);
        said = answer.yes ? `${answer.name} is in your chat now.` : answer.here ? `Asked ${answer.name}. You can chat once they say yes.` : `${answer.name} hasn't been on Game Stats yet. They'll see it when they sign in${link ? ` at ${link.replace(/^https?:\/\//, '')}` : ''}.`;
      } catch (error) { said = error.message; }
      setTimeout(draw, 200); // (with the new list)
    };
    return [
      h('p', { class: 'note' }, 'Your Roblox friends who use Game Stats are in your chat by themselves. Add anyone else here.'),
      h('form', { class: 'pl-row', onsubmit: (event) => { event.preventDefault(); if (name.value.trim()) add({ name: name.value }); } }, name, h('button', { class: 'button primary', type: 'submit' }, 'Add')),
      said ? h('p', { class: 'note', role: 'status' }, said) : null,
      others.length ? [h('h3', {}, 'Signed in here'), h('ul', { class: 'pl-people' }, others.map((id) => h('li', {}, faceOf(live.person(id)), h('span', { class: 'pl-who' }, h('strong', {}, live.person(id).name), h('small', {}, `@${live.person(id).username || '?'}`)), h('button', { type: 'button', class: 'button small', onclick: () => add({ person: id }) }, 'Add'))))] : null,
      asked.length ? [h('h3', {}, 'Waiting for their answer'), h('ul', { class: 'pl-people' }, asked.map((entry) => h('li', {}, faceOf(entry), h('span', { class: 'pl-who' }, h('strong', {}, entry.name)), h('button', { type: 'button', class: 'button small', onclick: () => live.ask('drop', { person: entry.id }).then(() => setTimeout(draw, 200)) }, 'Take back'))))] : null,
    ];
  });
}

function makeGroup(open, room = null) {
  const chosen = new Set();
  let title = room?.name || '';
  dialog(room ? 'Add to the group' : 'New group', (close, draw) => {
    const people = live.state.contacts.filter((id) => !room?.people.includes(id));
    if (!people.length) return [h('p', { class: 'note' }, room ? 'Everyone you know is in it.' : 'Add someone first, then you can make a group.'), h('button', { type: 'button', class: 'button', onclick: () => { close(); addPeople(); } }, 'Add someone')];
    return [
      h('input', { class: 'input', value: title, placeholder: 'Name (optional)', 'aria-label': 'Group name', maxlength: '60', oninput: (event) => { title = event.target.value; } }),
      h('ul', { class: 'pl-people' }, people.map((id) => h('li', {}, h('label', {}, h('input', { type: 'checkbox', checked: chosen.has(id), onchange: (event) => { if (event.target.checked) chosen.add(id); else chosen.delete(id); draw(); } }), faceOf(live.person(id)), h('span', { class: 'pl-who' }, h('strong', {}, live.person(id).name)))))),
      h('button', { type: 'button', class: 'button primary', disabled: !chosen.size && title === (room?.name || ''), onclick: async () => {
        try {
          const answer = room ? await live.ask('group-edit', { room: room.id, name: title, add: [...chosen] }) : await live.ask('group', { name: title, people: [...chosen] });
          close();
          if (!room) open(answer.room);
        } catch (error) { notice(error.message); }
      } }, room ? 'Save' : 'Make the group'),
    ];
  });
}

// --- The window ---
// boardChat(board): shows that board's chat beside it, when it's the one that's up (then true)
export function startChat({ openBoard, boardChat = () => false }) {
  const badge = h('span', { class: 'ct-badge', hidden: true });
  const faces = h('span', { class: 'ct-faces' });
  const button = h('button', { type: 'button', class: 'ct-button', 'aria-label': 'Chat', 'aria-expanded': 'false', onclick: () => toggle() }, icon('chat'), h('span', {}, 'Chat'), faces, badge);
  const head = h('header', { class: 'ct-head' }), body = h('div', { class: 'ct-body' });
  const win = h('section', { class: 'ct-window', hidden: true, tabindex: '-1', 'aria-label': 'Chat' }, head, body);
  const root = h('div', { class: 'ct-root', hidden: true }, win, button);
  document.body.append(root);
  let current = null; // { id, thread }

  function toggle(open = win.hidden) {
    win.hidden = !open;
    root.classList.toggle('open', open);
    button.setAttribute('aria-expanded', String(open));
    if (open && !current) drawList();
    if (!open && current) { show(null); }
    if (open) (win.querySelector('.ct-input') || win).focus({ preventScroll: true });
  }
  function show(id) {
    current?.thread.stop();
    current = null;
    if (!id) { drawList(); return null; }
    current = { id, thread: thread(id, { openBoard: (board, items) => { if (matchMedia('(max-width: 860px)').matches) toggle(false); openBoard(board, items); } }) };
    drawHead();
    body.replaceChildren(current.thread.node);
    if (win.hidden) toggle(true);
    current.thread.focus();
    return current.thread;
  }
  function drawHead() {
    if (!current) {
      head.replaceChildren(h('h2', {}, 'Chat'), iconButton('people', 'New group', () => makeGroup(show)), iconButton('plus', 'Add someone', addPeople), iconButton('close', 'Close the chat', () => { toggle(false); button.focus(); }));
      return;
    }
    const room = roomOf(current.id) || { id: current.id, kind: { d: 'direct', g: 'group', b: 'board' }[current.id[0]], people: current.id.startsWith('d:') ? current.id.slice(2).split(':') : [] };
    const other = room.kind === 'direct' ? live.person(room.people.find((id) => !mine(id))) : null;
    head.replaceChildren(iconButton('back', 'All chats', () => show(null)),
      h('div', { class: 'ct-title' }, h('strong', {}, roomName(room)), h('small', {}, other ? (other.online ? 'Here now' : 'Not here right now') : room.kind === 'board' ? 'Everyone on the board' : `${room.people.length} people`)),
      room.kind === 'board' ? iconButton('fit', 'Open the board', () => openBoard(room.id.slice(2))) : iconButton('more', 'More', (event) => menu(event.currentTarget, room.kind === 'group' ? [
        { label: 'Name and people', icon: 'people', run: () => makeGroup(show, room) },
        { label: 'Leave the group', icon: 'close', danger: true, run: () => { if (confirm(`Leave ${roomName(room)}?`)) live.ask('group-leave', { room: room.id }).then(() => show(null), (error) => notice(error.message)); } },
      ] : [{ label: `Remove ${other.name}`, icon: 'close', danger: true, run: () => { if (confirm(`Remove ${other.name} from your chat? You can't message each other until you add them again.`)) live.ask('drop', { person: other.id }).then(() => show(null), (error) => notice(error.message)); } }])),
      iconButton('close', 'Close the chat', () => { toggle(false); button.focus(); }));
  }
  function drawList() {
    drawHead();
    const { rooms, contacts, asks } = live.state || { rooms: [], contacts: [], asks: [] };
    const talked = new Set(rooms.filter((room) => room.kind === 'direct').flatMap((room) => room.people));
    const answer = (id, yes) => live.ask('add-answer', { person: id, yes }).catch((error) => notice(error.message));
    const row = (id, picture, title, text, { unread = 0, at = null, online = false } = {}) => h('button', { type: 'button', class: `ct-row${unread ? ' unread' : ''}`, onclick: () => show(id) }, h('span', { class: `ct-face${online ? ' on' : ''}` }, picture), h('span', { class: 'ct-about' }, h('strong', {}, title), h('small', {}, text)), at ? h('time', {}, clock(at).split(', ')[0]) : null, unread ? h('span', { class: 'ct-badge' }, String(unread)) : null);
    const rest = contacts.filter((id) => !talked.has(id)).map((id) => live.person(id)).sort((a, b) => b.online - a.online || a.name.localeCompare(b.name));
    const scroll = body.querySelector('.ct-rooms')?.scrollTop || 0;
    body.replaceChildren(h('div', { class: 'ct-rooms' },
      asks.map((id) => h('div', { class: 'ct-ask' }, faceOf(live.person(id)), h('span', { class: 'ct-about' }, h('strong', {}, live.person(id).name), h('small', {}, 'wants to chat with you')), h('button', { type: 'button', class: 'button small primary', onclick: () => answer(id, true) }, 'Yes'), h('button', { type: 'button', class: 'button small', onclick: () => answer(id, false) }, 'No'))),
      rooms.map((room) => { const other = room.kind === 'direct' ? live.person(room.people.find((id) => !mine(id))) : null; return row(room.id, other ? faceOf(other, 36) : h('span', { class: 'ct-group' }, icon(room.kind === 'board' ? 'note' : 'people')), roomName(room), preview(room.last), { unread: room.unread, at: room.last?.at, online: other?.online }); }),
      rest.length ? h('h3', {}, rooms.length ? 'People' : 'Your people') : null,
      rest.map((person) => row(directId(person.id), faceOf(person, 36), person.name, person.online ? 'Here now' : 'Say hi', { online: person.online })),
      !rooms.length && !rest.length ? h('div', { class: 'ct-none' }, h('p', {}, 'Nobody to chat with yet. Roblox friends show up here once they sign in to Game Stats.'), h('button', { type: 'button', class: 'button primary', onclick: addPeople }, 'Add someone')) : null));
    body.firstChild.scrollTop = scroll;
  }
  function drawButton() {
    const { rooms = [], asks = [], contacts = [] } = live.state || {};
    const unread = rooms.reduce((sum, room) => sum + room.unread, 0) + asks.length;
    badge.hidden = !unread;
    badge.textContent = unread > 99 ? '99+' : String(unread);
    button.setAttribute('aria-label', unread ? `Chat, ${unread} new` : 'Chat');
    faces.replaceChildren(...contacts.map((id) => live.person(id)).filter((person) => person.online).slice(0, 3).map((person) => faceOf(person, 22)));
    document.title = `${unread ? `(${unread}) ` : ''}${document.title.replace(/^\(\d+\) /, '')}`;
  }
  const update = () => { root.hidden = false; drawButton(); if (!win.hidden) { if (current) drawHead(); else if (!body.contains(document.activeElement) || document.activeElement.closest('.ct-ask')) drawList(); else drawList(); } };
  live.on('state', update);
  live.on('online', update);
  live.on('message', ({ message }) => {
    // Said while the chat is closed: a word about it, unless it's on the board you're looking at
    if (mine(message.by) || (current?.id === message.room && !win.hidden) || document.querySelector(`.pl-side [data-room="${CSS.escape(message.room)}"]`)) return;
    notice(`${live.person(message.by).name}: ${preview(message).slice(0, 90)}`, { label: 'Open', run: () => { if (!(message.room.startsWith('b:') && boardChat(message.room.slice(2)))) show(message.room); } });
  });
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !win.hidden && win.contains(document.activeElement)) { closeMenu(); toggle(false); button.focus(); } });
  return {
    open: show, retitle: drawButton,
    // "Send to chat": pick who, then write
    share(anchor, ref) {
      const rooms = [`b:${ref.board}`, ...live.state.rooms.map((room) => room.id), ...live.state.contacts.map(directId)];
      menu(anchor, [...new Set(rooms)].slice(0, 12).map((id) => {
        const room = roomOf(id), other = id.startsWith('d:') ? live.person(id.slice(2).split(':').find((person) => !mine(person))) : null;
        return { label: other ? other.name : id === `b:${ref.board}` ? 'This board’s chat' : roomName(room), icon: other ? faceOf(other, 20) : icon(id.startsWith('b:') ? 'note' : 'people'), run: () => (id === `b:${ref.board}` && ref.here ? ref.here(ref) : show(id).attach(ref)) };
      }));
    },
  };
}
