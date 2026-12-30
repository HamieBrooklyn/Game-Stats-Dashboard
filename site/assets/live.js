// The one socket the page keeps open to the collector: the team chat, and boards other people are on too. What the
// collector knows about you (people, chats, boards) is in live.state, and comes again whenever it changes.

const WAITS = [500, 1500, 4000, 10000];
const handlers = new Map(); // type -> Set of functions
const waiting = new Map(); // rid -> { resolve, reject }
let socket = null, rid = 0, tries = 0, options = null, timer = null;

export const live = {
  state: null, // { me, people, contacts, asks, asked, others, rooms, boards, ai, link }
  up: false,
  // on('message', fn) -> a function that takes it off again. Types: what the collector sends, and 'up' / 'down'
  on(type, handler) {
    if (!handlers.has(type)) handlers.set(type, new Set());
    handlers.get(type).add(handler);
    return () => handlers.get(type).delete(handler);
  },
  send(message) {
    if (live.up) socket.send(JSON.stringify(message));
  },
  // Asks for something: resolves with the answer, or fails with what to say. error.offline: it never got there.
  ask(what, body = {}) {
    if (!live.up) return Promise.reject(Object.assign(new Error("You're offline. Trying to connect again…"), { offline: true }));
    return new Promise((resolve, reject) => {
      waiting.set(++rid, { resolve, reject });
      socket.send(JSON.stringify({ ...body, t: what, rid }));
    });
  },
  // url: ws(s)://.../v1/live; token(): the owner's session token, or null (a cookie says who it is); signedOut(): sign in
  start(given) {
    options = given;
    connect();
  },
  person: (id) => live.state?.people[id] || { id, name: 'Someone', username: null, face: null, online: false },
};

const emit = (type, message) => { for (const handler of [...(handlers.get(type) || [])]) handler(message); };

function connect() {
  clearTimeout(timer);
  if (socket && socket.readyState < 2) return;
  const made = new WebSocket(options.url);
  socket = made;
  made.addEventListener('open', () => made.send(JSON.stringify({ t: 'hello', token: options.token() || undefined })));
  made.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.rid !== undefined) {
      const asked = waiting.get(message.rid);
      waiting.delete(message.rid);
      if (message.error) asked?.reject(new Error(message.error));
      else asked?.resolve(message);
      return;
    }
    if (message.t === 'state') {
      live.state = message;
      if (!live.up) { live.up = true; tries = 0; emit('up', message); }
    }
    if (message.t === 'online' && live.state?.people[message.id]) live.state.people[message.id].online = message.on;
    emit(message.t, message);
  });
  made.addEventListener('close', (event) => {
    if (socket !== made) return;
    const was = live.up;
    live.up = false;
    for (const { reject } of waiting.values()) reject(Object.assign(new Error('The connection dropped. Try again.'), { offline: true }));
    waiting.clear();
    if (was) emit('down');
    if (event.code === 4001) return options.signedOut().then(connect, () => {});
    timer = setTimeout(connect, WAITS[Math.min(tries++, WAITS.length - 1)]);
  });
}
// Back from sleep or offline: at once, not at the next try
window.addEventListener('online', () => options && connect());
document.addEventListener('visibilitychange', () => { if (!document.hidden && options && !live.up) connect(); });

// --- Files ---
let base = '', headers = () => ({}), sendTo = null;
// to: where uploads go when that's somewhere else (the app: straight to the collector, so their progress shows)
export const setFiles = (api, auth, to = null) => { base = api; headers = auth; sendTo = to; };
export const fileUrl = (id) => `${base}/v1/plan/file/${encodeURIComponent(id)}`;

// Sends a picture or video; progress(0..1). Resolves to { id, kind, name }.
export function upload(file, scope, progress = () => {}) {
  return new Promise((resolve, reject) => {
    if (!/^(image|video)\//.test(file.type)) return reject(new Error('Only pictures and videos can be added.'));
    if (file.size > 95 * 1024 * 1024) return reject(new Error(`${file.name || 'That file'} is too big. 95 MB is the most.`));
    const request = new XMLHttpRequest();
    request.open('POST', `${sendTo?.base ?? base}/v1/plan/upload?scope=${encodeURIComponent(scope)}&name=${encodeURIComponent(file.name || 'Pasted picture')}`);
    for (const [name, value] of Object.entries((sendTo?.headers ?? headers)())) request.setRequestHeader(name, value);
    request.setRequestHeader('Content-Type', 'application/octet-stream');
    request.responseType = 'json';
    request.upload.addEventListener('progress', (event) => { if (event.lengthComputable) progress(event.loaded / event.total); });
    request.addEventListener('load', () => (request.status === 200 ? resolve(request.response) : reject(new Error(request.response?.error || `The upload failed (${request.status}).`))));
    request.addEventListener('error', () => reject(new Error("The upload didn't get through. Try again.")));
    request.send(file);
  });
}
