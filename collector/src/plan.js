// Planning and chat: boards people draw on together, the team chat that's on every page, and who knows whom. One
// socket per open page (sockets.js) carries it all. What a browser sends is { t: what, rid?, ... }; one with a rid is
// answered { rid, ok | error, ... }.
//
// Who sees what:
// - A board: whoever made it, and the people they invited (by picking them, or with the board's link). view | edit.
// - A chat between two people: they're friends on Roblox (both signed in here), or one added the other and they said
//   yes. A group: whoever is put in it by somebody who knows them. A board's chat: everyone on the board.
// - The AI (planai.js): only the owner can ask, everyone on the board reads along. So it's told a game's private stats
//   only when everybody on the board can see that game anyway.
// Every change is checked again here, whatever the page allows; and who somebody is, on every message (auth.js).

import crypto from 'node:crypto';
import { cleanItem, labelOf, ID, FILE } from './planitems.js';
import { SYSTEM, buildPrompt, describeTrends } from './planai.js';

const MOST_ITEMS = 4000;
const MOST_BOARDS = 100; // per person
const MOST_PEOPLE = 50; // on a board or in a group
const PAGE = 60; // messages at a time
const BURST = 400, PER_SECOND = 90; // messages from one page
const TRASH = 30 * 86400; // a deleted board can come back this long
const FRIENDS_EVERY = 1800;
const PEOPLE_COLORS = 8;

const random = (size = 9) => crypto.randomBytes(size).toString('base64url');
const pair = (a, b) => (String(a) < String(b) ? [String(a), String(b)] : [String(b), String(a)]);
const line = (value, most) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, most);
const no = (message) => { throw Object.assign(new Error(message), { plain: true }); };

// people: { member(id), members(), games(id): the game ids they see, null = every one }
// friendsOf(id): their Roblox friends' ids (null: can't be looked up); findUser(name): { id, name } or null; facesOf(ids)
// gameFacts(gameId): { text, feedback } about one of our games, for the AI
export function createPlan({ store, files, people, ai, trends, gameFacts = async () => null, friendsOf = async () => null, findUser = async () => null, facesOf = async () => ({}), publicUrl = '', log = () => {}, now = () => Math.floor(Date.now() / 1000) }) {
  const clients = new Set(); // every open page
  const live = new Map(); // board id -> { items: Map, dirty: Set, gone: Set }: the boards somebody has open
  const asking = new Map(); // board id -> { stop, text, id }

  // --- People ---
  // The secret is the owner's own key: with one owner on the People page, that's who it is
  function identify(principal) {
    if (!principal) return null;
    let { id, name } = principal;
    if (id === 'owner') {
      const owners = people.members().filter((member) => member.role === 'owner');
      if (owners.length === 1) { id = owners[0].id; name = owners[0].displayName || owners[0].username || id; }
    }
    return { id: String(id), name, owner: principal.role === 'owner' };
  }
  const nameOf = (id) => { const member = people.member(id); return member ? member.displayName || member.username || id : id === 'owner' ? 'Owner' : null; };
  const online = (id) => [...clients].some((client) => client.me.id === id);
  const face = (id) => store.one('SELECT url FROM faces WHERE person = ?', id)?.url || null;
  const person = (id) => ({ id, name: nameOf(id) || 'Someone who left', username: people.member(id)?.username || null, face: face(id), online: online(id), here: nameOf(id) !== null });

  function contactState(a, b) {
    const [x, y] = pair(a, b);
    return store.one('SELECT * FROM contacts WHERE a = ? AND b = ?', x, y);
  }
  function areContacts(a, b) {
    if (a === b) return false;
    const [x, y] = pair(a, b), row = contactState(a, b);
    if (row?.state === 'no') return false;
    return row?.state === 'yes' || Boolean(store.one('SELECT 1 FROM friends WHERE a = ? AND b = ?', x, y));
  }
  function contactsOf(id) {
    const ids = new Set();
    for (const row of store.all('SELECT a, b FROM friends WHERE a = ? OR b = ?', id, id)) ids.add(row.a === id ? row.b : row.a);
    for (const row of store.all("SELECT a, b FROM contacts WHERE state = 'yes' AND (a = ? OR b = ?)", id, id)) ids.add(row.a === id ? row.b : row.a);
    return [...ids].filter((other) => nameOf(other) !== null && areContacts(id, other));
  }

  // Their Roblox friends who are here too, looked up now and then
  const friendsAt = new Map();
  async function readFriends(id) {
    if (!/^\d+$/.test(id) || now() - (friendsAt.get(id) || 0) < FRIENDS_EVERY) return;
    friendsAt.set(id, now());
    try {
      const found = await friendsOf(id);
      if (!found) return;
      const here = new Set(people.members().map((member) => String(member.id)));
      const wanted = new Set(found.map(String).filter((other) => here.has(other) && other !== id));
      const before = new Set(store.all('SELECT a, b FROM friends WHERE a = ? OR b = ?', id, id).map((row) => (row.a === id ? row.b : row.a)));
      if (wanted.size === before.size && [...wanted].every((other) => before.has(other))) return;
      store.transaction(() => {
        store.run('DELETE FROM friends WHERE a = ? OR b = ?', id, id);
        for (const other of wanted) store.run('INSERT OR IGNORE INTO friends (a, b) VALUES (?, ?)', ...pair(id, other));
      });
      refresh([id, ...wanted, ...before]);
    } catch (error) {
      friendsAt.delete(id);
      log(`reading Roblox friends failed: ${error.message}`);
    }
  }
  async function readFaces() {
    const due = people.members().map((member) => String(member.id)).filter((id) => /^\d+$/.test(id) && now() - (store.one('SELECT at FROM faces WHERE person = ?', id)?.at || 0) > 86400).slice(0, 100);
    if (!due.length) return;
    try {
      const found = await facesOf(due);
      for (const id of due) store.run('INSERT INTO faces (person, url, at) VALUES (?, ?, ?) ON CONFLICT (person) DO UPDATE SET url = COALESCE(excluded.url, url), at = excluded.at', id, found[id] || null, now());
      if (Object.keys(found).length) refresh();
    } catch (error) {
      log(`reading avatars failed: ${error.message}`);
    }
  }

  // --- Boards ---
  const boardRow = (id, deleted = false) => { const row = typeof id === 'string' ? store.one('SELECT * FROM boards WHERE id = ?', id) : null; return row && (deleted || !row.deleted_at) ? row : null; };
  const boardPeople = (id) => store.all('SELECT person, role FROM board_people WHERE board = ? ORDER BY at', id);
  // own | edit | view | null
  function roleOn(board, id) {
    if (!board) return null;
    if (board.owner === id) return 'own';
    return store.one('SELECT role FROM board_people WHERE board = ? AND person = ?', board.id, id)?.role || null;
  }
  // The board, when this person may (at least) `least` it
  function need(id, me, least = 'view') {
    const board = boardRow(id), role = roleOn(board, me.id);
    if (!role) no("That board isn't there, or you're not on it.");
    if (least === 'edit' && role === 'view') no('You can look at this board, but not change it.');
    if (least === 'own' && role !== 'own') no('Only whoever made the board can do that.');
    return board;
  }
  const everyoneOn = (board) => [board.owner, ...boardPeople(board.id).map((row) => row.person)];
  const gamesOf = (board) => JSON.parse(board.games);
  function boardView(board, me) {
    const role = roleOn(board, me.id);
    return {
      id: board.id, title: board.title, games: gamesOf(board), role, owner: board.owner, createdAt: board.created_at, updatedAt: board.updated_at,
      people: [{ id: board.owner, role: 'own' }, ...boardPeople(board.id).map((row) => ({ id: row.person, role: row.role }))],
      ...(role === 'own' ? { code: board.code, codeRole: board.code_role } : {}),
    };
  }
  const boardsOf = (id) => store.all('SELECT * FROM boards b WHERE deleted_at IS NULL AND (owner = ? OR EXISTS (SELECT 1 FROM board_people p WHERE p.board = b.id AND p.person = ?)) ORDER BY updated_at DESC', id, id);

  function open(id) {
    let board = live.get(id);
    if (!board) {
      const items = new Map(store.all('SELECT id, value FROM items WHERE board = ?', id).map((row) => [row.id, JSON.parse(row.value)]));
      live.set(id, (board = { items, dirty: new Set(), gone: new Set() }));
    }
    return board;
  }
  // Moving something sends dozens of changes a second; the file gets the last of them
  function flush() {
    for (const [id, board] of live) {
      if (board.dirty.size || board.gone.size) {
        store.transaction(() => {
          for (const item of board.dirty) if (board.items.has(item)) store.run('INSERT INTO items (board, id, value) VALUES (?, ?, ?) ON CONFLICT (board, id) DO UPDATE SET value = excluded.value', id, item, JSON.stringify(board.items.get(item)));
          for (const item of board.gone) store.run('DELETE FROM items WHERE board = ? AND id = ?', id, item);
          store.run('UPDATE boards SET updated_at = ? WHERE id = ?', now(), id);
        });
        board.dirty.clear();
        board.gone.clear();
      }
      if (![...clients].some((client) => client.board === id) && !asking.has(id)) live.delete(id);
    }
  }

  // Applies changes; answers what really changed, for everyone else
  function change(board, me, { set = [], del = [] }) {
    if (!Array.isArray(set) || !Array.isArray(del) || set.length > 1000 || del.length > MOST_ITEMS) no('Too much at once.');
    const { items, dirty, gone } = open(board.id);
    const done = { set: [], del: [] };
    for (const entry of set) {
      const before = items.get(entry?.id);
      const clean = cleanItem(entry, before);
      if (!clean) continue;
      if (!before && items.size >= MOST_ITEMS) no(`A board holds ${MOST_ITEMS} things at most. Start another one.`);
      if (clean.file && clean.file !== before?.file) {
        // A picture from another board or a chat: only when they can see it there
        if (!files.info(clean.file) || !mayRead(clean.file, me)) continue;
        files.share(clean.file, `b:${board.id}`);
      }
      const item = before ? { ...before, ...clean } : { ...clean, by: me.id, at: now() };
      items.set(item.id, item);
      gone.delete(item.id);
      dirty.add(item.id);
      done.set.push(before ? clean : item);
    }
    const removed = new Set(del.filter((id) => items.has(id)));
    // Arrows go with what they point at
    if (removed.size) for (const item of items.values()) if (item.kind === 'link' && (removed.has(item.from) || removed.has(item.to))) removed.add(item.id);
    for (const id of removed) { items.delete(id); dirty.delete(id); gone.add(id); done.del.push(id); }
    return done;
  }

  // A drawing of the board for its card in the list: boxes and their colours
  function miniature(id) {
    const items = live.get(id)?.items.values() || store.all('SELECT value FROM items WHERE board = ? LIMIT 400', id).map((row) => JSON.parse(row.value));
    return [...items].filter((item) => item.kind !== 'link').sort((a, b) => (b.kind === 'frame') - (a.kind === 'frame') || b.w * b.h - a.w * a.h).slice(0, 90)
      .map((item) => [Math.round(item.x), Math.round(item.y), Math.round(item.w), Math.round(item.h), item.kind, item.color || null]);
  }

  // --- Chat ---
  const directId = (a, b) => `d:${pair(a, b).join(':')}`;
  function roomPeople(room) {
    if (typeof room !== 'string') return [];
    if (room.startsWith('d:')) { const two = room.slice(2).split(':'); return two.length === 2 && directId(...two) === room ? two : []; } // (one name per pair)
    if (room.startsWith('b:')) { const board = boardRow(room.slice(2)); return board ? everyoneOn(board) : []; }
    return store.all('SELECT person FROM room_people WHERE room = ?', room).map((row) => row.person);
  }
  const inRoom = (room, me) => roomPeople(room).includes(me.id);
  const messageView = (row) => ({ id: row.id, room: row.room, by: row.person, text: row.text, files: JSON.parse(row.files), ref: row.ref ? JSON.parse(row.ref) : null, at: row.at });
  function roomsOf(id) {
    const rooms = new Set(store.all('SELECT room FROM room_people WHERE person = ?', id).map((row) => row.room));
    for (const board of boardsOf(id)) if (store.one('SELECT 1 FROM messages WHERE room = ?', `b:${board.id}`)) rooms.add(`b:${board.id}`);
    return [...rooms].map((room) => {
      const last = store.one('SELECT * FROM messages WHERE room = ? ORDER BY id DESC LIMIT 1', room);
      const read = store.one('SELECT message FROM reads WHERE room = ? AND person = ?', room, id)?.message || 0;
      const row = store.one('SELECT * FROM rooms WHERE id = ?', room);
      return {
        id: room, kind: { d: 'direct', g: 'group', b: 'board' }[room[0]], name: room[0] === 'b' ? boardRow(room.slice(2))?.title : row?.name || null, people: roomPeople(room), madeBy: row?.made_by || null,
        last: last ? messageView(last) : null, unread: store.one('SELECT COUNT(*) AS n FROM messages WHERE room = ? AND id > ? AND person != ?', room, read, id).n, at: last?.at || row?.at || 0,
      };
    }).sort((a, b) => b.at - a.at);
  }
  function mayRead(file, me) {
    const row = files.info(file);
    if (!row) return false;
    if (row.person === me.id) return true;
    return files.scopes(file).some((scope) => (scope.startsWith('b:') && roleOn(boardRow(scope.slice(2)), me.id)) || (scope.startsWith('r:') && inRoom(scope.slice(2), me)));
  }

  // --- What each page knows ---
  function stateFor(me) {
    const contacts = contactsOf(me.id), rooms = roomsOf(me.id), boards = boardsOf(me.id).map((board) => boardView(board, me));
    const asks = store.all("SELECT * FROM contacts WHERE state = 'asked' AND (a = ? OR b = ?)", me.id, me.id);
    const known = new Set([me.id, ...contacts, ...rooms.flatMap((room) => room.people), ...boards.flatMap((board) => board.people.map((entry) => entry.id)), ...asks.filter((row) => row.by !== me.id).map((row) => row.by)]);
    const others = me.owner ? people.members().map((member) => String(member.id)).filter((id) => id !== me.id && !contacts.includes(id) && !asks.some((row) => [row.a, row.b].includes(id))) : [];
    for (const id of others) known.add(id);
    return {
      t: 'state', me: { id: me.id, name: me.name, owner: me.owner }, people: Object.fromEntries([...known].map((id) => [id, person(id)])),
      contacts, rooms, boards, others,
      asks: asks.filter((row) => row.by !== me.id).map((row) => row.by), asked: asks.filter((row) => row.by === me.id).map((row) => ({ id: row.a === me.id ? row.b : row.a, name: row.name })),
      ai: me.owner ? ai.options().map(({ id, name }) => ({ id, name })) : [], link: publicUrl,
    };
  }
  // Tells these people's pages (everyone's when not said) what's new for them, at most a few times a second
  let due = null;
  const stale = new Set();
  function refresh(ids = [...clients].map((client) => client.me.id)) {
    for (const id of ids) stale.add(String(id));
    due ||= setTimeout(() => {
      due = null;
      const list = new Set(stale);
      stale.clear();
      for (const client of clients) if (list.has(client.me.id)) client.socket.send(stateFor(client.me));
    }, 120);
  }
  const toPeople = (ids, message) => { const text = JSON.stringify(message); for (const client of clients) if (ids.includes(client.me.id)) client.socket.send(text); };
  const toBoard = (id, message, except = null) => { const text = JSON.stringify(message); for (const client of clients) if (client.board === id && client !== except) client.socket.send(text); };
  const whoIsOn = (id) => [...clients].filter((client) => client.board === id).map((client) => ({ page: client.page, id: client.me.id, name: client.me.name, face: face(client.me.id), color: client.color }));
  const sayWho = (id) => toBoard(id, { t: 'here', board: id, here: whoIsOn(id) });

  function leaveBoard(client) {
    const id = client.board;
    if (!id) return;
    client.board = null;
    sayWho(id);
  }
  // Somebody was taken off a board while looking at it
  function putOff(id, personId) {
    for (const client of clients) if (client.board === id && client.me.id === personId) { client.board = null; client.socket.send({ t: 'off', board: id }); }
    sayWho(id);
  }

  // --- The AI ---
  async function answer(board, me, { text, option, about }) {
    const items = [...open(board.id).items.values()];
    const selected = items.filter((item) => about.includes(item.id)).slice(0, 60);
    const everyone = everyoneOn(board);
    const known = gamesOf(board), facts = [];
    for (const game of [...new Set([...known, ...items.filter((item) => item.kind === 'game' && item.game).map((item) => item.game)])].slice(0, 6)) {
      // (the answer is read by everyone on the board)
      if (!everyone.every((id) => { const games = id === 'owner' ? null : people.games(id); return !games || games.includes(game); })) continue;
      const fact = await gameFacts(game).catch(() => null);
      if (fact) facts.push(fact);
    }
    const publicIds = [...new Set(items.filter((item) => item.kind === 'game' && item.universe).map((item) => item.universe))].slice(0, 20);
    const publicGames = publicIds.length ? await trends.games(publicIds).catch(() => []) : [];
    const images = selected.filter((item) => item.kind === 'image').map((item) => ({ ...files.info(item.file), path: files.path(item.file) })).filter((file) => file.type && file.type !== 'image/avif' && file.size < 3.5 * 1024 * 1024).slice(0, 4);
    const history = store.all('SELECT * FROM ai WHERE board = ? AND failed = 0 ORDER BY id DESC LIMIT 13', board.id).reverse().slice(0, -1);
    const prompt = buildPrompt({
      board, items, selected, question: text, who: me.name,
      trends: describeTrends(JSON.parse(trends.page('all')?.json || 'null')),
      games: [...facts.map((fact) => fact.text), ...publicGames.map((game) => `${JSON.stringify(game.name)} on Roblox: ${game.playing} playing now, ${game.visits} visits, ${game.favorites} favorites, genre ${game.genre || 'unknown'}${game.created ? `, made ${new Date(game.created * 1000).toISOString().slice(0, 10)}` : ''}`)].join('\n\n'),
      feedback: facts.map((fact) => fact.feedback).filter(Boolean).join('\n\n').slice(0, 12000),
      earlier: history.map((row) => ({ who: row.person ? nameOf(row.person) || 'Someone' : 'You', text: row.text.slice(0, 3000) })),
    });
    const stopper = new AbortController();
    const running = { stop: () => stopper.abort(), text: '', option };
    asking.set(board.id, running);
    toBoard(board.id, { t: 'ai-writing', board: board.id, text: '', option });
    let said = 0, last = null;
    const show = () => { said = Date.now(); last = null; toBoard(board.id, { t: 'ai-writing', board: board.id, text: running.text, option }); };
    let reply, failed = 0;
    try {
      reply = await ai.ask({ option, system: SYSTEM, prompt, images, signal: stopper.signal, onText: (soFar) => { running.text = soFar; last ||= setTimeout(show, Math.max(0, 120 - (Date.now() - said))); } });
    } catch (error) {
      reply = error.stopped && error.text ? `${error.text}\n\n(stopped)` : error.message;
      failed = error.stopped && error.text ? 0 : 1;
    } finally {
      clearTimeout(last);
      asking.delete(board.id);
    }
    const id = Number(store.run('INSERT INTO ai (board, person, provider, text, failed, at) VALUES (?, NULL, ?, ?, ?, ?)', board.id, option, reply, failed, now()).lastInsertRowid);
    toBoard(board.id, { t: 'ai', board: board.id, message: aiView(store.one('SELECT * FROM ai WHERE id = ?', id)) });
  }
  const aiView = (row) => ({ id: row.id, by: row.person, option: row.provider, text: row.text, refs: JSON.parse(row.refs), failed: row.failed === 1, at: row.at });
  const aiHistory = (id) => store.all('SELECT * FROM ai WHERE board = ? ORDER BY id DESC LIMIT 60', id).reverse().map(aiView);

  // --- What a page can ask for ---
  const actions = {
    // Boards
    boards: (client) => ({ boards: boardsOf(client.me.id).map((board) => ({ ...boardView(board, client.me), mini: miniature(board.id) })) }),
    make({ me }, { title, games = [], items = [] }) {
      if (store.one('SELECT COUNT(*) AS n FROM boards WHERE owner = ? AND deleted_at IS NULL', me.id).n >= MOST_BOARDS) no(`You have ${MOST_BOARDS} boards. Delete one first.`);
      const id = random();
      store.run('INSERT INTO boards (id, title, owner, games, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', id, line(title, 120) || 'Untitled plan', me.id, JSON.stringify(cleanGames(games, me)), now(), now());
      const board = boardRow(id);
      change(board, me, { set: items });
      flush();
      refresh([me.id]);
      return { board: boardView(board, me) };
    },
    edit({ me }, { board: id, title, games }) {
      const board = need(id, me, 'edit');
      if (title !== undefined) store.run('UPDATE boards SET title = ?, updated_at = ? WHERE id = ?', line(title, 120) || 'Untitled plan', now(), id);
      // (games only some of them see stay as they are when somebody else changes the rest)
      if (games !== undefined) store.run('UPDATE boards SET games = ?, updated_at = ? WHERE id = ?', JSON.stringify([...new Set([...gamesOf(board).filter((game) => !sees(me, game)), ...cleanGames(games, me)])]), now(), id);
      refresh(everyoneOn(board));
      return {};
    },
    bin({ me }, { board: id }) {
      const board = need(id, me, 'own'), ids = everyoneOn(board);
      store.run('UPDATE boards SET deleted_at = ? WHERE id = ?', now(), id);
      for (const other of ids) if (other !== me.id) putOff(id, other);
      refresh(ids);
      return {};
    },
    unbin({ me }, { board: id }) {
      const board = boardRow(id, true);
      if (!board || board.owner !== me.id) no("That board isn't there.");
      store.run('UPDATE boards SET deleted_at = NULL WHERE id = ?', id);
      refresh(everyoneOn(board));
      return {};
    },
    copy({ me }, { board: id }) {
      const board = need(id, me);
      return actions.make({ me }, { title: `${board.title} (copy)`, games: gamesOf(board), items: [...open(id).items.values()].slice(0, 1000) });
    },
    leave({ me }, { board: id }) {
      const board = need(id, me);
      if (board.owner === me.id) no('This board is yours. Delete it instead.');
      store.run('DELETE FROM board_people WHERE board = ? AND person = ?', id, me.id);
      putOff(id, me.id);
      refresh([...everyoneOn(board), me.id]);
      return {};
    },
    // role: edit | view | null (off the board)
    invite({ me }, { board: id, person: other, role = 'edit' }) {
      const board = need(id, me, 'own');
      const before = roleOn(board, String(other));
      if (String(other) === me.id) no('This board is yours already.');
      if (role === null) {
        store.run('DELETE FROM board_people WHERE board = ? AND person = ?', id, String(other));
        putOff(id, String(other));
        refresh([...everyoneOn(board), String(other)]);
        return {};
      }
      if (!['edit', 'view'].includes(role)) no('Choose whether they can change it or only look.');
      if (!before && !areContacts(me.id, String(other))) no('Add them in the chat first, or send them the link.');
      if (!before && boardPeople(id).length >= MOST_PEOPLE) no(`${MOST_PEOPLE} people is the most.`);
      store.run('INSERT INTO board_people (board, person, role, at) VALUES (?, ?, ?, ?) ON CONFLICT (board, person) DO UPDATE SET role = excluded.role', id, String(other), role, now());
      if (!before) toPeople([String(other)], { t: 'invited', board: id, title: board.title, by: me.name });
      for (const client of clients) if (client.board === id && client.me.id === String(other)) client.socket.send({ t: 'role', board: id, role });
      refresh(everyoneOn(board));
      return {};
    },
    // The link that lets anyone signed in onto the board; on: true makes a new one (the old stops), false stops it
    link({ me }, { board: id, on, role = 'edit' }) {
      need(id, me, 'own');
      store.run('UPDATE boards SET code = ?, code_role = ? WHERE id = ?', on ? random(18) : null, role === 'view' ? 'view' : 'edit', id);
      refresh([me.id]);
      return { code: boardRow(id).code };
    },
    'use-link'({ me }, { code }) {
      const board = typeof code === 'string' && code.length > 10 ? store.one('SELECT * FROM boards WHERE code = ? AND deleted_at IS NULL', code) : null;
      if (!board) no("That link doesn't work any more. Ask for a new one.");
      if (!roleOn(board, me.id)) {
        if (boardPeople(board.id).length >= MOST_PEOPLE) no('That board is full.');
        store.run('INSERT INTO board_people (board, person, role, at) VALUES (?, ?, ?, ?)', board.id, me.id, board.code_role, now());
        toPeople([board.owner], { t: 'joined', board: board.id, title: board.title, by: me.name });
        refresh(everyoneOn(board));
      }
      return { board: board.id };
    },
    // Being on one
    open(client, { board: id }) {
      const board = need(id, client.me);
      if (client.board !== id) {
        leaveBoard(client);
        client.board = id;
        const taken = new Set(whoIsOn(id).filter((entry) => entry.page !== client.page).map((entry) => entry.color));
        client.color = [...Array(PEOPLE_COLORS).keys()].find((color) => !taken.has(color)) ?? Math.floor(Math.random() * PEOPLE_COLORS);
      }
      const running = asking.get(id);
      const answered = { board: boardView(board, client.me), items: [...open(id).items.values()], here: whoIsOn(id), page: client.page, ai: aiHistory(id), writing: running ? { text: running.text, option: running.option } : null };
      sayWho(id);
      return answered;
    },
    close(client) { leaveBoard(client); return {}; },
    ops(client, { board: id, set, del }) {
      const board = need(id, client.me, 'edit');
      const done = change(board, client.me, { set, del });
      if (done.set.length || done.del.length) toBoard(id, { t: 'ops', board: id, page: client.page, ...done }, client);
      return {};
    },
    // The AI
    ask({ me }, { board: id, text, option, about = [], refs = [] }) {
      const board = need(id, me);
      if (!me.owner) no("The AI runs on the owner's own Claude and Codex, so only they can ask it.");
      const question = String(text ?? '').trim().slice(0, 8000);
      if (!question) no('Type a question first.');
      if (asking.has(id)) no("It's still answering. Wait for it, or stop it.");
      const chosen = ai.options().find((entry) => entry.id === option)?.id || ai.options()[0]?.id;
      if (chosen === undefined) no('Neither Claude nor Codex is on this Mac. Install one and sign in to it there.');
      const quoted = (Array.isArray(refs) ? refs : []).slice(0, 60).filter((ref) => ID.test(ref?.id || '')).map((ref) => ({ id: ref.id, label: line(ref.label, 100) }));
      const row = store.run('INSERT INTO ai (board, person, provider, text, refs, at) VALUES (?, ?, ?, ?, ?, ?)', id, me.id, chosen, question, JSON.stringify(quoted), now());
      toBoard(id, { t: 'ai', board: id, message: aiView(store.one('SELECT * FROM ai WHERE id = ?', Number(row.lastInsertRowid))) });
      answer(board, me, { text: question, option: chosen, about: Array.isArray(about) ? about : [] }).catch((error) => log(`the board's AI failed: ${error.stack || error}`));
      return {};
    },
    'ask-stop'({ me }, { board: id }) { need(id, me); if (me.owner) asking.get(id)?.stop(); return {}; },
    'ask-clear'({ me }, { board: id }) {
      need(id, me);
      if (!me.owner) no('Only the owner can clear it.');
      store.run('DELETE FROM ai WHERE board = ?', id);
      toBoard(id, { t: 'ai-cleared', board: id });
      return {};
    },
    // Chat
    history({ me }, { room, before }) {
      if (!inRoom(room, me)) no("You're not in that chat.");
      const rows = store.all('SELECT * FROM messages WHERE room = ? AND id < ? ORDER BY id DESC LIMIT ?', room, Number.isSafeInteger(before) ? before : Number.MAX_SAFE_INTEGER, PAGE);
      return { messages: rows.reverse().map(messageView), more: rows.length === PAGE };
    },
    say({ me }, { room, text, files: sent = [], ref = null }) {
      const members = roomPeople(room);
      if (!members.includes(me.id)) no("You're not in that chat.");
      if (room.startsWith('d:') && !areContacts(...members)) no("You two aren't friends on Roblox or added here (any more), so this can't be sent.");
      const body = String(text ?? '').replace(/\r\n?/g, '\n').trim().slice(0, 4000);
      const pictures = (Array.isArray(sent) ? sent : []).slice(0, 10).filter((id) => FILE.test(id) && mayRead(id, me)).map((id) => { files.share(id, `r:${room}`); const { type, name } = files.info(id); return { id, kind: type.startsWith('video/') ? 'video' : 'image', name }; });
      let about = null;
      if (ref && roleOn(boardRow(ref.board), me.id)) {
        const items = open(ref.board).items;
        about = { board: ref.board, title: boardRow(ref.board).title, items: (Array.isArray(ref.items) ? ref.items : []).slice(0, 20).filter((id) => items.has(id)).map((id) => ({ id, kind: items.get(id).kind, label: labelOf(items.get(id)) })) };
      }
      if (!body && !pictures.length && !about) no('Type a message first.');
      store.run('INSERT OR IGNORE INTO rooms (id, made_by, at) VALUES (?, ?, ?)', room, me.id, now());
      if (room.startsWith('d:')) for (const id of members) store.run('INSERT OR IGNORE INTO room_people (room, person) VALUES (?, ?)', room, id);
      const id = Number(store.run('INSERT INTO messages (room, person, text, files, ref, at) VALUES (?, ?, ?, ?, ?, ?)', room, me.id, body, JSON.stringify(pictures), about ? JSON.stringify(about) : null, now()).lastInsertRowid);
      store.run('INSERT INTO reads (room, person, message) VALUES (?, ?, ?) ON CONFLICT (room, person) DO UPDATE SET message = excluded.message', room, me.id, id);
      toPeople(members, { t: 'message', message: messageView(store.one('SELECT * FROM messages WHERE id = ?', id)) });
      refresh(members);
      return { id };
    },
    unsay({ me }, { id }) {
      const row = store.one('SELECT * FROM messages WHERE id = ?', Number(id));
      if (!row || row.person !== me.id) no('You can only delete your own messages.');
      store.run('DELETE FROM messages WHERE id = ?', row.id);
      const members = roomPeople(row.room);
      toPeople(members, { t: 'unsaid', room: row.room, id: row.id });
      refresh(members);
      return {};
    },
    read({ me }, { room, id }) {
      if (!inRoom(room, me) || !Number.isSafeInteger(id)) return {};
      store.run('INSERT INTO reads (room, person, message) VALUES (?, ?, ?) ON CONFLICT (room, person) DO UPDATE SET message = MAX(message, excluded.message)', room, me.id, id);
      refresh([me.id]);
      return {};
    },
    typing({ me }, { room }) {
      const members = roomPeople(room);
      if (members.includes(me.id)) toPeople(members.filter((id) => id !== me.id), { t: 'typing', room, id: me.id });
      return {};
    },
    // Somebody by their Roblox name. Their yes makes it so; two who both ask have both said it.
    async add({ me }, { name, person: known }) {
      let other = known && nameOf(String(known)) !== null && me.owner ? { id: String(known), name: nameOf(String(known)) } : null;
      if (!other) {
        const wanted = String(name ?? '').trim().replace(/^@/, '');
        const id = /roblox\.com\/(?:[a-z-]+\/)?users\/(\d+)/i.exec(wanted)?.[1];
        if (!id && !/^\w{3,20}$/.test(wanted)) no('Type their Roblox username (the one with the @), or paste a link to their profile.');
        const member = people.members().find((entry) => (id ? String(entry.id) === id : entry.username?.toLowerCase() === wanted.toLowerCase()));
        other = member ? { id: String(member.id), name: member.displayName || member.username } : await findUser(id ? { id } : { name: wanted });
        if (!other) no(`Roblox doesn't know ${id ? 'that profile' : `“${wanted}”`}.`);
      }
      if (other.id === me.id) no("That's you.");
      const row = contactState(me.id, other.id), [a, b] = pair(me.id, other.id);
      if (areContacts(me.id, other.id)) no(`${other.name} is in your chat already.`);
      if (row?.state === 'asked' && row.by === me.id) no(`You've asked ${other.name} already. They see it when they're here.`);
      if (row?.state === 'no' && row.by !== me.id) no(`${other.name} can't be added.`);
      const yes = row?.state === 'asked' || row?.state === 'no';
      if (!yes && store.one("SELECT COUNT(*) AS n FROM contacts WHERE by = ? AND state = 'asked'", me.id).n >= 50) no('50 people still have to answer you. Wait for some of them first.');
      store.run('INSERT INTO contacts (a, b, state, by, name, at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (a, b) DO UPDATE SET state = excluded.state, by = excluded.by, name = excluded.name, at = excluded.at', a, b, yes ? 'yes' : 'asked', me.id, line(other.name, 60), now());
      refresh([me.id, other.id]);
      return { name: other.name, yes, here: nameOf(other.id) !== null };
    },
    'add-answer'({ me }, { person: other, yes }) {
      const row = contactState(me.id, String(other));
      if (row?.state !== 'asked' || row.by === me.id) no("They haven't asked, or took it back.");
      if (yes) store.run("UPDATE contacts SET state = 'yes', at = ? WHERE a = ? AND b = ?", now(), row.a, row.b);
      else store.run('DELETE FROM contacts WHERE a = ? AND b = ?', row.a, row.b);
      refresh([me.id, String(other)]);
      return {};
    },
    // Off the list (also takes back what you asked)
    drop({ me }, { person: other }) {
      const [a, b] = pair(me.id, String(other)), row = contactState(me.id, String(other));
      if (row?.state === 'asked' && row.by === me.id) store.run('DELETE FROM contacts WHERE a = ? AND b = ?', a, b);
      else if (areContacts(me.id, String(other))) store.run("INSERT INTO contacts (a, b, state, by, at) VALUES (?, ?, 'no', ?, ?) ON CONFLICT (a, b) DO UPDATE SET state = 'no', by = excluded.by, at = excluded.at", a, b, me.id, now());
      refresh([me.id, String(other)]);
      return {};
    },
    group({ me }, { name, people: ids = [] }) {
      const members = [...new Set((Array.isArray(ids) ? ids : []).map(String))].filter((id) => areContacts(me.id, id)).slice(0, MOST_PEOPLE - 1);
      if (!members.length) no('Pick at least one person.');
      const room = `g:${random()}`;
      store.run('INSERT INTO rooms (id, name, made_by, at) VALUES (?, ?, ?, ?)', room, line(name, 60) || null, me.id, now());
      for (const id of [me.id, ...members]) store.run('INSERT INTO room_people (room, person) VALUES (?, ?)', room, id);
      refresh([me.id, ...members]);
      return { room };
    },
    'group-edit'({ me }, { room, name, add = [] }) {
      if (typeof room !== 'string' || !room.startsWith('g:') || !inRoom(room, me)) no("You're not in that group.");
      if (name !== undefined) store.run('UPDATE rooms SET name = ? WHERE id = ?', line(name, 60) || null, room);
      for (const id of (Array.isArray(add) ? add : []).map(String)) if (areContacts(me.id, id) && roomPeople(room).length < MOST_PEOPLE) store.run('INSERT OR IGNORE INTO room_people (room, person) VALUES (?, ?)', room, id);
      refresh(roomPeople(room));
      return {};
    },
    'group-leave'({ me }, { room }) {
      if (typeof room !== 'string' || !room.startsWith('g:') || !inRoom(room, me)) no("You're not in that group.");
      const members = roomPeople(room);
      store.run('DELETE FROM room_people WHERE room = ? AND person = ?', room, me.id);
      refresh(members);
      return {};
    },
  };
  const sees = (me, game) => { const games = me.owner ? null : people.games(me.id); return !games || games.includes(game); };
  const cleanGames = (list, me) => [...new Set((Array.isArray(list) ? list : []).filter((game) => typeof game === 'string' && /^[\w-]{1,80}$/.test(game) && sees(me, game)))].slice(0, 12);

  // --- Sockets ---
  // whoNow(token): the principal behind this page's session, asked again for every message
  function connect(socket, whoNow) {
    let client = null, tokens = BURST, filled = Date.now();
    const hello = setTimeout(() => socket.close(4001, 'sign in'), 10000);
    socket.onClose = () => {
      clearTimeout(hello);
      if (!client) return;
      const { me } = client;
      clients.delete(client);
      leaveBoard(client);
      if (!online(me.id)) sayOnline(me.id);
      flush();
    };
    socket.onMessage = async (message) => {
      tokens = Math.min(BURST, tokens + ((Date.now() - filled) / 1000) * PER_SECOND);
      filled = Date.now();
      if (--tokens < 0) { if (message.t === 'cursor') return; return socket.close(4008, 'too fast'); }
      if (!client) {
        const me = message.t === 'hello' ? identify(whoNow(message.token)) : null;
        if (!me) return socket.close(4001, 'sign in');
        clearTimeout(hello);
        client = { socket, me, page: random(6), board: null, color: 0, token: message.token };
        const first = !online(me.id);
        clients.add(client);
        socket.send(stateFor(me));
        if (first) sayOnline(me.id);
        readFriends(me.id);
        readFaces();
        return;
      }
      if (message.t === 'cursor') { // the busiest one: straight on to the others
        if (!client.board || message.board !== client.board) return;
        const place = (value) => (Number.isFinite(value) ? Math.round(Math.max(-1e6, Math.min(1e6, value))) : null);
        return toBoard(client.board, { t: 'cursor', page: client.page, x: place(message.x), y: place(message.y), picked: (Array.isArray(message.picked) ? message.picked : []).filter((id) => ID.test(id)).slice(0, 50), editing: ID.test(message.editing || '') ? message.editing : null }, client);
      }
      const me = identify(whoNow(client.token));
      if (!me || me.id !== client.me.id) return socket.close(4001, 'sign in');
      client.me = me;
      const answerWith = (body) => { if (message.rid !== undefined) socket.send({ rid: message.rid, ...body }); };
      if (!Object.hasOwn(actions, message.t)) return answerWith({ error: "The page is out of date. Reload it." });
      try {
        answerWith({ ok: true, ...(await actions[message.t](client, message)) });
      } catch (error) {
        if (!error.plain) log(`plan: ${message.t} failed: ${error.stack || error}`);
        answerWith({ error: error.plain ? error.message : "That didn't work. Try again." });
      }
    };
  }
  function sayOnline(id) {
    const on = online(id);
    for (const client of clients) if (client.me.id !== id && knows(client.me.id, id)) client.socket.send({ t: 'online', id, on });
  }
  const knows = (a, b) => areContacts(a, b) || roomsOf(a).some((room) => room.people.includes(b)) || boardsOf(a).some((board) => everyoneOn(board).includes(b));

  // Followed words (the Trends page)
  const wordsOf = (id) => store.all('SELECT word FROM followed WHERE person = ? ORDER BY at DESC', id).map((row) => row.word);
  const allWords = () => store.all('SELECT word FROM followed GROUP BY word ORDER BY MAX(at) DESC LIMIT 100').map((row) => row.word);
  function follow(me, word, on) {
    const clean = line(word, 60).toLowerCase();
    if (!clean) no('Which word?');
    if (on && wordsOf(me.id).length >= 20) no('You follow 20 words. Stop following one first.');
    if (on) store.run('INSERT OR IGNORE INTO followed (person, word, at) VALUES (?, ?, ?)', me.id, clean, now());
    else store.run('DELETE FROM followed WHERE person = ? AND word = ?', me.id, clean);
    trends.follow(allWords());
    return wordsOf(me.id);
  }

  function tidy() {
    flush();
    for (const { id } of store.all('SELECT id FROM boards WHERE deleted_at < ?', now() - TRASH)) {
      store.transaction(() => {
        for (const table of ['items', 'board_people', 'ai']) store.run(`DELETE FROM ${table} WHERE board = ?`, id);
        for (const table of ['messages', 'reads']) store.run(`DELETE FROM ${table} WHERE room = ?`, `b:${id}`);
        store.run('DELETE FROM file_scopes WHERE scope IN (?, ?)', `b:${id}`, `r:b:${id}`);
        store.run('DELETE FROM boards WHERE id = ?', id);
      });
    }
    const used = new Set();
    for (const row of store.all("SELECT value FROM items WHERE value LIKE '%\"file\":%'")) used.add(JSON.parse(row.value).file);
    for (const row of store.all("SELECT files FROM messages WHERE files != '[]'")) for (const file of JSON.parse(row.files)) used.add(file.id);
    files.tidy(used);
  }
  const timers = [];
  return {
    connect, identify, mayRead, wordsOf, follow, flush, tidy, stateFor,
    // Where an upload may go: a board they can change (b:id) or a chat they're in (r:room)
    mayUpload(scope, me) {
      if (/^b:/.test(scope)) return ['own', 'edit'].includes(roleOn(boardRow(scope.slice(2)), me.id));
      return /^r:/.test(scope) && inRoom(scope.slice(2), me);
    },
    start() {
      ai.check?.();
      timers.push(setInterval(() => ai.check?.(), 3600 * 1000));
      trends.follow(allWords());
      timers.push(setInterval(flush, 600), setInterval(tidy, 6 * 3600 * 1000), setInterval(() => { for (const id of new Set([...clients].map((client) => client.me.id))) readFriends(id); }, 60000));
      setTimeout(tidy, 60000).unref();
    },
    stop() { for (const timer of timers) clearInterval(timer); for (const { stop } of asking.values()) stop(); flush(); },
  };
}
