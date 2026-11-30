// The observer (Live page -> Watch live): one game server, live, from the observe relay (relay/) that the server's
// Spotlight Admin pushes to. A top-down map of the place with everyone on it, their paths, and where people left.
// Drag to look round (free cam), scroll or pinch to zoom; pick a player to follow them, with what they're doing and
// what they've done this visit. Positions are drawn DELAY seconds behind the newest sample, smoothed between samples.
//
// The relay only streams a server while someone watches it, and a server checks in every 20 seconds while nobody
// does, so the first live frames come within about 20 seconds. Until then the last check-in's positions show.

import { format, h, timeAgo } from './format.js';

const DELAY = 0.7; // seconds behind the newest frame
const LIVE_GAP = 3; // seconds without frames before it's no longer "live"
const STATE_TEXT = ['Standing', 'Running', 'Jumping', 'Falling', 'Climbing', 'Swimming', 'Sitting', 'Dead', 'Knocked over', 'Flying'];
const MAX_FEED = 200;
const MAX_SAMPLES = 80;

let view = null; // the open observer

const readable = (text) => String(text || '').replace(/_/g, ' ').replace(/([a-z])([A-Z0-9])/g, '$1 $2').replace(/([0-9])([A-Z])/g, '$1 $2');
const nameOf = (player) => player?.d || player?.n || (player?.u ? `User ${player.u}` : 'Someone');

function eventText(event) {
  const x = readable(event.x);
  switch (event.k) {
    case 'join': return 'Joined the server';
    case 'leave': return `Left after ${format(event.len || 0, 'dur')}${x ? `, furthest: ${x}` : ''}`;
    case 'step': return `Reached ${x}`;
    case 'repeat': return x;
    case 'count': return `${x}${event.a && event.a !== 1 ? ` ×${format(event.a, 'big')}` : ''}`;
    case 'prompt': return `Purchase prompt: ${x}`;
    case 'buy': return `Bought ${x}${event.a ? ` (R$ ${format(event.a, 'big')})` : ''}`;
    case 'cur': return `${event.a > 0 ? '+' : ''}${format(event.a || 0, 'big')} ${x}`;
    case 'tool': return x ? `Holding ${x}` : 'Put their tool away';
    case 'status': return x || 'No status';
    case 'died': return 'Died';
    default: return `${event.k} ${x}`;
  }
}

const EVENT_TONE = { buy: 'good', join: 'good', leave: 'bad', died: 'bad', prompt: 'warn', step: 'step' };

function cssColors() {
  const style = getComputedStyle(document.documentElement);
  const get = (name) => style.getPropertyValue(name).trim();
  return { bg: get('--background'), card: get('--card'), fg: get('--foreground'), muted: get('--muted-foreground'), faint: get('--faint'), border: get('--border'), grid: get('--grid'), primary: get('--primary'), success: get('--success'), error: get('--error'), warning: get('--warning') };
}

// The relay's map ({ bounds, height, w, h, cells }) as a canvas, lit from the north-west by its slopes
function decodeMap(map) {
  const { w, h: rows, cells, bounds, height } = map;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = rows;
  const g = canvas.getContext('2d');
  const image = g.createImageData(w, rows);
  const heights = new Float32Array(w * rows);
  const colors = new Uint16Array(w * rows);
  const range = height[1] - height[0];
  for (let i = 0; i < w * rows; i++) {
    colors[i] = parseInt(cells.substr(i * 8, 4), 16);
    const value = parseInt(cells.substr(i * 8 + 4, 4), 16);
    heights[i] = value ? height[0] + ((value - 1) / 65534) * range : NaN;
  }
  const cell = (bounds[2] - bounds[0]) / w;
  const light = [-1, 1.6, -1];
  const length = Math.hypot(...light);
  const at = (x, y, fallback) => {
    const value = heights[Math.min(rows - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))];
    return Number.isNaN(value) ? fallback : value;
  };
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const o = i * 4;
      if (Number.isNaN(heights[i])) continue; // nothing there: the page shows through
      const here = heights[i];
      const dx = (at(x + 1, y, here) - at(x - 1, y, here)) / (2 * cell);
      const dz = (at(x, y + 1, here) - at(x, y - 1, here)) / (2 * cell);
      const normal = [-dx, 1, -dz];
      const shade = Math.max(0, (normal[0] * light[0] + normal[1] * light[1] + normal[2] * light[2]) / (Math.hypot(...normal) * length));
      const factor = 0.45 + 0.7 * shade;
      const c = colors[i];
      image.data[o] = Math.min(255, (((c >> 11) & 31) * 255 / 31) * factor);
      image.data[o + 1] = Math.min(255, (((c >> 5) & 63) * 255 / 63) * factor);
      image.data[o + 2] = Math.min(255, ((c & 31) * 255 / 31) * factor);
      image.data[o + 3] = 255;
    }
  }
  g.putImageData(image, 0, 0);
  return { canvas, bounds, place: map.place, version: map.version };
}

function lerpAngle(a, b, t) {
  const diff = ((b - a + 540) % 360) - 180;
  return a + diff * t;
}

// A player's spot at render time: between the two samples around it, else the newest known
function spotOf(player, t) {
  const samples = player.samples;
  if (samples.length) {
    if (t <= samples[0][0]) return { x: samples[0][1], z: samples[0][3], yaw: samples[0][4], st: samples[0][5] };
    for (let i = samples.length - 1; i >= 0; i--) {
      if (samples[i][0] <= t) {
        const a = samples[i];
        const b = samples[i + 1];
        if (!b) return { x: a[1], z: a[3], yaw: a[4], st: a[5] };
        const k = (t - a[0]) / Math.max(0.001, b[0] - a[0]);
        return { x: a[1] + (b[1] - a[1]) * k, z: a[3] + (b[3] - a[3]) * k, yaw: lerpAngle(a[4], b[4], k), st: k < 0.5 ? a[5] : b[5] };
      }
    }
  }
  return player.p ? { x: player.p[0], z: player.p[2], yaw: player.p[3] || 0, st: player.st } : null;
}

function addTrailPoint(player, t, x, z) {
  const last = player.trail[player.trail.length - 1];
  if (last && Math.hypot(x - last[1], z - last[2]) < 2 && t - last[0] < 4) return;
  player.trail.push([t, x, z]);
  if (player.trail.length > 2000) player.trail.splice(0, player.trail.length - 2000);
}

// --- Drawing ---
function resize() {
  const { canvas } = view;
  const rect = canvas.getBoundingClientRect();
  const ratio = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(rect.width * ratio) || canvas.height !== Math.round(rect.height * ratio)) {
    canvas.width = Math.round(rect.width * ratio);
    canvas.height = Math.round(rect.height * ratio);
  }
  view.size = { w: rect.width, h: rect.height, ratio };
}

const toScreen = (x, z) => [(x - view.cam.x) * view.cam.scale + view.size.w / 2, (z - view.cam.z) * view.cam.scale + view.size.h / 2];
const toWorld = (sx, sy) => [(sx - view.size.w / 2) / view.cam.scale + view.cam.x, (sy - view.size.h / 2) / view.cam.scale + view.cam.z];

function renderTime() {
  return view.offset === null ? Date.now() / 1000 : Date.now() / 1000 - view.offset - DELAY;
}

function avatarImage(u) {
  if (view.images.has(u)) return view.images.get(u);
  const url = view.people.get(String(u))?.Headshot;
  let image = null;
  if (url) {
    image = new Image();
    image.referrerPolicy = 'no-referrer';
    image.src = url;
  }
  view.images.set(u, image);
  return image;
}

function kindOf(player) {
  const known = view.people.get(String(player.u))?.Kind;
  if (known && known !== 'unknown') return known;
  if (player.nw === true) return 'new';
  if (player.v > 1) return 'returning';
  return 'unknown';
}

function fitCamera() {
  const points = [];
  if (view.map) points.push([view.map.bounds[0], view.map.bounds[1]], [view.map.bounds[2], view.map.bounds[3]]);
  else for (const player of view.players.values()) if (player.p) points.push([player.p[0], player.p[2]]);
  resize();
  if (!points.length) return;
  const xs = points.map((p) => p[0]);
  const zs = points.map((p) => p[1]);
  const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
  view.cam.x = (x0 + x1) / 2;
  view.cam.z = (z0 + z1) / 2;
  const span = Math.max(x1 - x0, z1 - z0, 80);
  view.cam.scale = Math.min(view.size.w, view.size.h) / (span * 1.1);
  view.fitted = true;
}

function draw(now) {
  if (!view) return;
  const dt = Math.min(0.1, (now - (view.lastFrame || now)) / 1000);
  view.lastFrame = now;
  resize();
  const { canvas, colors } = view;
  const g = canvas.getContext('2d');
  const { w, h: height, ratio } = view.size;
  g.setTransform(ratio, 0, 0, ratio, 0, 0);
  g.clearRect(0, 0, w, height);
  g.fillStyle = colors.bg;
  g.fillRect(0, 0, w, height);

  const t = renderTime();
  const spots = new Map();
  for (const player of view.players.values()) {
    const spot = spotOf(player, t);
    if (spot) spots.set(player.u, spot);
  }
  // The camera eases onto the followed player
  const followed = view.follow && spots.get(view.follow);
  if (followed) {
    const k = 1 - Math.exp(-dt * 6);
    view.cam.x += (followed.x - view.cam.x) * k;
    view.cam.z += (followed.z - view.cam.z) * k;
  }

  if (view.map) {
    const [x0, z0, x1, z1] = view.map.bounds;
    const [sx, sy] = toScreen(x0, z0);
    g.imageSmoothingEnabled = view.cam.scale < 4;
    g.drawImage(view.map.canvas, sx, sy, (x1 - x0) * view.cam.scale, (z1 - z0) * view.cam.scale);
  } else {
    // No map yet: a grid every 50 studs (or more when zoomed out)
    let step = 50;
    while (step * view.cam.scale < 40) step *= 2;
    const [wx0, wz0] = toWorld(0, 0);
    const [wx1, wz1] = toWorld(w, height);
    g.strokeStyle = colors.grid;
    g.lineWidth = 1;
    g.beginPath();
    for (let x = Math.floor(wx0 / step) * step; x <= wx1; x += step) { const [sx] = toScreen(x, 0); g.moveTo(sx, 0); g.lineTo(sx, height); }
    for (let z = Math.floor(wz0 / step) * step; z <= wz1; z += step) { const [, sy] = toScreen(0, z); g.moveTo(0, sy); g.lineTo(w, sy); }
    g.stroke();
  }

  const line = (points, color, width, dash = []) => {
    if (points.length < 2) return;
    g.strokeStyle = color;
    g.lineWidth = width;
    g.setLineDash(dash);
    g.lineJoin = 'round';
    g.beginPath();
    points.forEach((point, index) => { const [sx, sy] = toScreen(point[1], point[2]); if (index) g.lineTo(sx, sy); else g.moveTo(sx, sy); });
    g.stroke();
    g.setLineDash([]);
  };

  // Paths: everyone faintly, the followed player strongly, a picked leaver dashed to where they left
  g.globalAlpha = 0.35;
  for (const player of view.players.values()) if (player.u !== view.follow) line(player.trail, colors.muted, 1.5);
  g.globalAlpha = 1;
  const picked = view.pickedLeft && view.left.find((player) => player.u === view.pickedLeft);
  if (picked) line(picked.trail || [], colors.error, 2.5, [6, 5]);
  const followedPlayer = view.follow && view.players.get(view.follow);
  if (followedPlayer && followed) line([...followedPlayer.trail, [t, followed.x, followed.z]], colors.primary, 3);

  // Where people left: a cross, labelled when picked or zoomed in
  for (const player of view.left) {
    if (!player.p) continue;
    const [sx, sy] = toScreen(player.p[0], player.p[2]);
    const isPicked = player.u === view.pickedLeft;
    g.strokeStyle = colors.error;
    g.globalAlpha = isPicked ? 1 : 0.55;
    g.lineWidth = isPicked ? 3 : 2;
    const r = isPicked ? 7 : 5;
    g.beginPath();
    g.moveTo(sx - r, sy - r); g.lineTo(sx + r, sy + r);
    g.moveTo(sx + r, sy - r); g.lineTo(sx - r, sy + r);
    g.stroke();
    g.globalAlpha = 1;
    if (isPicked) label(g, `${nameOf(player)} left here`, sx, sy + 18, colors.error);
  }

  // Players
  const many = view.players.size > 25;
  view.hit = [];
  for (const player of view.players.values()) {
    const spot = spots.get(player.u);
    if (!spot) continue;
    const [sx, sy] = toScreen(spot.x, spot.z);
    const isFollowed = player.u === view.follow;
    const r = isFollowed ? 14 : 11;
    view.hit.push({ u: player.u, x: sx, y: sy, r: r + 4 });
    const kind = kindOf(player);
    const ring = isFollowed ? colors.primary : kind === 'new' ? colors.success : kind === 'returning' ? colors.primary : colors.faint;
    const dead = spot.st === 7;
    g.globalAlpha = dead ? 0.45 : 1;
    // facing
    const yaw = (spot.yaw * Math.PI) / 180;
    const fx = Math.sin(yaw);
    const fy = -Math.cos(yaw);
    g.fillStyle = ring;
    g.beginPath();
    g.moveTo(sx + fx * (r + 8), sy + fy * (r + 8));
    g.lineTo(sx + fx * (r + 1) - fy * 5, sy + fy * (r + 1) + fx * 5);
    g.lineTo(sx + fx * (r + 1) + fy * 5, sy + fy * (r + 1) - fx * 5);
    g.closePath();
    g.fill();
    // avatar in a ring
    g.beginPath();
    g.arc(sx, sy, r + 2.5, 0, Math.PI * 2);
    g.fillStyle = ring;
    g.fill();
    g.save();
    g.beginPath();
    g.arc(sx, sy, r, 0, Math.PI * 2);
    g.fillStyle = colors.card;
    g.fill();
    g.clip();
    const image = avatarImage(player.u);
    if (image && image.complete && image.naturalWidth) g.drawImage(image, sx - r, sy - r, r * 2, r * 2);
    else {
      g.fillStyle = colors.muted;
      g.font = `600 ${Math.round(r)}px ${getComputedStyle(document.body).fontFamily}`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(nameOf(player).slice(0, 1).toUpperCase(), sx, sy + 1);
    }
    g.restore();
    g.globalAlpha = 1;
    if (isFollowed || player.u === view.hover || !many) label(g, nameOf(player), sx, sy + r + 13, isFollowed ? colors.primary : colors.fg);
  }
  view.raf = requestAnimationFrame(draw);
}

function label(g, text, x, y, color) {
  g.font = `600 11px ${getComputedStyle(document.body).fontFamily}`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  const width = g.measureText(text).width + 10;
  g.fillStyle = view.colors.card;
  g.globalAlpha = 0.85;
  g.beginPath();
  g.roundRect(x - width / 2, y - 8, width, 16, 8);
  g.fill();
  g.globalAlpha = 1;
  g.fillStyle = color;
  g.fillText(text, x, y + 0.5);
}

// --- The panel beside the map ---
function avatarChip(player, size = 32) {
  const url = view.people.get(String(player.u))?.Headshot;
  return h('span', { class: `pl-img pl-${kindOf(player)}`, style: `--size:${size}px` },
    url ? h('img', { src: url, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', width: size, height: size }) : h('span', { class: 'pl-initial', 'aria-hidden': 'true' }, nameOf(player).slice(0, 1).toUpperCase()));
}

function eventRow(event, withName) {
  const who = withName ? (view.players.get(event.u) || view.left.find((player) => player.u === event.u) || { u: event.u }) : null;
  return h('li', { class: `ob-event ${EVENT_TONE[event.k] || ''}` },
    h('span', { class: 'ob-event-time muted', title: new Date(event.t * 1000).toLocaleTimeString() }, timeAgo(event.t).replace(' ago', '')),
    h('span', { class: 'ob-event-text' }, withName ? h('strong', {}, `${nameOf(who)} `) : null, eventText(event)));
}

function visitText(player) {
  if (player.nw) return 'First visit';
  if (player.v) return `Visit ${player.v}`;
  return null;
}

function panel() {
  const nodes = [];
  const followed = view.follow && view.players.get(view.follow);
  if (followed) {
    const spot = spotOf(followed, renderTime());
    nodes.push(h('section', { class: 'ob-card ob-follow' },
      h('div', { class: 'ob-who' }, avatarChip(followed, 44),
        h('div', { class: 'ob-who-text' },
          h('strong', {}, nameOf(followed)), h('span', { class: 'muted' }, `@${followed.n}`),
          h('span', { class: 'ob-status' }, followed.s || STATE_TEXT[spot?.st ?? followed.st] || '')),
        h('button', { class: 'button small', type: 'button', onclick: () => setFollow(null) }, 'Free cam')),
      h('div', { class: 'ob-facts' },
        fact('This visit', format(Math.max(0, Date.now() / 1000 - followed.j), 'dur')),
        fact('Visit', visitText(followed) || '—'),
        fact('Doing', STATE_TEXT[spot?.st ?? followed.st] || '—'),
        fact('Holding', followed.tool || 'Nothing'),
        fact('Furthest step', readable(followed.f) || '—'),
        fact('Health', `${followed.hp ?? 100}%`)),
      h('h4', { class: 'ob-sub' }, 'What they did this visit'),
      followed.ev.length ? h('ol', { class: 'ob-events' }, [...followed.ev].reverse().slice(0, 40).map((event) => eventRow(event, false))) : h('p', { class: 'note' }, 'Nothing yet.')));
  }
  const players = [...view.players.values()].sort((a, b) => a.j - b.j);
  nodes.push(h('section', { class: 'ob-card' },
    h('h4', { class: 'ob-sub' }, `Players here (${players.length})`),
    players.length ? h('ul', { class: 'ob-list' }, players.map((player) => h('li', {},
      h('button', { class: 'ob-row', type: 'button', 'aria-pressed': String(player.u === view.follow), onclick: () => setFollow(player.u === view.follow ? null : player.u) },
        avatarChip(player, 28),
        h('span', { class: 'ob-row-text' }, h('span', { class: 'ob-row-name' }, nameOf(player)), h('span', { class: 'muted' }, player.s || readable(player.f) || visitText(player) || '')),
        h('span', { class: 'muted ob-row-meta' }, format(Math.max(0, Date.now() / 1000 - player.j), 'dur'))))))
      : h('p', { class: 'note' }, 'Nobody here.')));
  if (view.left.length) {
    nodes.push(h('section', { class: 'ob-card' },
      h('h4', { class: 'ob-sub' }, 'Left recently'),
      h('p', { class: 'note' }, 'Pick one to see their path and where they left (the red cross).'),
      h('ul', { class: 'ob-list' }, [...view.left].reverse().map((player) => h('li', {},
        h('button', { class: 'ob-row', type: 'button', 'aria-pressed': String(player.u === view.pickedLeft), onclick: () => pickLeft(player.u === view.pickedLeft ? null : player.u) },
          avatarChip(player, 28),
          h('span', { class: 'ob-row-text' }, h('span', { class: 'ob-row-name' }, nameOf(player)),
            h('span', { class: 'muted' }, `after ${format(player.len || 0, 'dur')}${player.f ? ` · ${readable(player.f)}` : ''}`)),
          h('span', { class: 'muted ob-row-meta' }, timeAgo(player.t))))))));
  }
  nodes.push(h('section', { class: 'ob-card' },
    h('h4', { class: 'ob-sub' }, 'Everything happening'),
    view.feed.length ? h('ol', { class: 'ob-events' }, [...view.feed].reverse().slice(0, 80).map((event) => eventRow(event, true))) : h('p', { class: 'note' }, 'Nothing yet.')));
  view.panel.replaceChildren(...nodes);
}

const fact = (label, value) => h('div', { class: 'fact' }, h('div', { class: 'fact-label' }, label), h('div', { class: 'fact-value' }, value));

function setFollow(u) {
  view.follow = u;
  view.pickedLeft = null;
  if (u && view.cam.scale < 2) view.cam.scale = 2.5;
  panel();
}

function pickLeft(u) {
  view.pickedLeft = u;
  view.follow = null;
  const player = view.left.find((entry) => entry.u === u);
  if (player?.p) {
    view.cam.x = player.p[0];
    view.cam.z = player.p[2];
  }
  panel();
}

// --- The header ---
function header() {
  const servers = view.servers;
  const current = servers.find((server) => server.id === view.server);
  const live = view.lastFrames && Date.now() / 1000 - view.lastFrames < LIVE_GAP;
  const status = !view.connected ? ['pending', 'Connecting…']
    : live ? ['ok', 'Live']
      : current ? ['pending', 'Going live: the server checks in every 20 seconds']
        : ['stale', "This server hasn't checked in"];
  const select = h('select', { class: 'select', 'aria-label': 'Server', onchange: (event) => watch(event.target.value) },
    (current ? servers : [{ id: view.server, players: 0, missing: true }, ...servers]).map((server) => h('option', { value: server.id, selected: server.id === view.server ? true : null },
      `${server.id.slice(0, 8)}${server.missing ? '' : ` · ${server.players} player${server.players === 1 ? '' : 's'}`}${server.private ? ' · private' : ''}`)));
  const place = current?.place;
  const key = JSON.stringify([status, servers.map((server) => [server.id, server.players, server.private]), view.server, view.follow && nameOf(view.players.get(view.follow)), place, view.connected]);
  if (key === view.headKey) return;
  view.headKey = key;
  view.head.replaceChildren(
    h('div', { class: 'ob-title' }, h('strong', {}, view.gameName), h('span', { class: 'muted' }, view.follow ? `following ${nameOf(view.players.get(view.follow))}` : 'free cam')),
    select,
    h('span', { class: 'status ob-live' }, h('span', { class: `dot ${status[0]}` }), status[1]),
    h('span', { class: 'spacer' }),
    place ? h('a', { class: 'button small', href: `roblox://experiences/start?placeId=${place}&gameInstanceId=${encodeURIComponent(view.server)}`, title: 'Opens Roblox and asks to join this server (Roblox sometimes puts you in another one)' }, 'Join in Roblox') : null,
    h('button', { class: 'button small', type: 'button', onclick: () => { fitCamera(); setFollow(null); } }, 'Whole map'),
    h('button', { class: 'button icon-button pd-close', type: 'button', 'aria-label': 'Close', onclick: () => view.dialog.close() }, '✕'));
  view.note.hidden = Boolean(view.server && current) || !view.connected;
  view.note.textContent = view.connected && !current
    ? "This server hasn't reached the relay. Servers running the game's new version check in within 20 seconds; servers that started before it never will."
    : '';
}

// --- The relay ---
function resetServer() {
  view.players = new Map();
  view.left = [];
  view.feed = [];
  view.offset = null;
  view.lastFrames = 0;
  view.fitted = false;
  view.hasSnapshot = false;
}

function watch(server) {
  if (server !== view.server) {
    view.server = server;
    view.follow = null;
    view.pickedLeft = null;
    view.wantPlayer = null;
    resetServer();
  }
  if (view.ws?.readyState === WebSocket.OPEN) view.ws.send(JSON.stringify({ type: 'watch', server }));
  header();
  panel();
}

function playerFrom(info, full) {
  const player = { u: info.u, n: info.n, d: info.d, j: info.j, v: info.v, nw: info.nw, f: info.f, s: info.s, tool: info.tool, p: info.p, st: info.st, hp: info.hp, samples: [], trail: [], ev: [] };
  if (full) {
    player.trail = (info.trail || []).slice();
    player.ev = (info.ev || []).slice();
  }
  return player;
}

function onMessage(message) {
  if (message.type === 'hello' || message.type === 'servers') {
    view.servers = message.servers || [];
    const here = view.servers.some((server) => server.id === view.server);
    if (here && !view.hasSnapshot && view.ws?.readyState === WebSocket.OPEN) view.ws.send(JSON.stringify({ type: 'watch', server: view.server }));
    return header();
  }
  if (message.type === 'map') {
    if (!view.map || view.map.place !== message.place || view.map.version !== message.version) {
      view.map = decodeMap(message);
      if (!view.follow) fitCamera();
    }
    return;
  }
  if (message.server !== view.server && message.server?.id !== view.server) return;
  switch (message.type) {
    case 'snapshot': {
      resetServer();
      view.hasSnapshot = true;
      for (const info of message.players) view.players.set(info.u, playerFrom(info, true));
      view.left = message.left || [];
      view.feed = [...message.players.flatMap((player) => player.ev || []), ...view.left.flatMap((player) => player.ev || [])].sort((a, b) => a.t - b.t).slice(-MAX_FEED);
      if (view.wantPlayer) {
        if (view.players.has(view.wantPlayer)) setFollow(view.wantPlayer);
        else if (view.left.some((player) => player.u === view.wantPlayer)) pickLeft(view.wantPlayer);
        view.wantPlayer = null;
      }
      if (!view.map || view.map.place !== message.server.place) fitCamera();
      if (view.follow && view.players.get(view.follow)?.p) {
        const p = view.players.get(view.follow).p;
        view.cam.x = p[0];
        view.cam.z = p[2];
        view.cam.scale = Math.max(view.cam.scale, 2.5);
      }
      break;
    }
    case 'players':
      for (const info of message.players) {
        const player = view.players.get(info.u);
        if (!player) view.players.set(info.u, playerFrom(info, false));
        else {
          Object.assign(player, { n: info.n, d: info.d, j: info.j, v: info.v, nw: info.nw, f: info.f, s: info.s, tool: info.tool, st: info.st, hp: info.hp });
          if (info.p) {
            player.p = info.p;
            if (!player.samples.length) addTrailPoint(player, Date.now() / 1000, info.p[0], info.p[2]);
          }
        }
      }
      if (!view.fitted) fitCamera();
      break;
    case 'events':
      for (const event of message.events) {
        if (event.k === 'leave') continue; // comes with its 'left'
        const player = view.players.get(event.u);
        if (player) {
          player.ev.push(event);
          if (event.k === 'tool') player.tool = event.x || '';
          if (event.k === 'status') player.s = event.x || '';
        }
        view.feed.push(event);
      }
      if (view.feed.length > MAX_FEED) view.feed.splice(0, view.feed.length - MAX_FEED);
      break;
    case 'frames': {
      const arrival = Date.now() / 1000;
      const newest = message.frames[message.frames.length - 1]?.[0];
      if (newest) {
        const gap = arrival - newest;
        view.offset = view.offset === null || gap < view.offset ? gap : view.offset + (gap - view.offset) * 0.05;
        view.lastFrames = arrival;
      }
      for (const [t, ...rows] of message.frames) {
        for (const row of rows) {
          const player = view.players.get(row[0]);
          if (!player) continue;
          player.samples.push([t, row[1], row[2], row[3], row[4], row[5], row[6]]);
          if (player.samples.length > MAX_SAMPLES) player.samples.shift();
          player.p = [row[1], row[2], row[3], row[4]];
          player.st = row[5];
          player.hp = row[6];
          addTrailPoint(player, t, row[1], row[3]);
        }
      }
      break;
    }
    case 'left': {
      const gone = message.player;
      view.players.delete(gone.u);
      view.left = view.left.filter((player) => player.u !== gone.u);
      view.left.push(gone);
      view.feed.push({ u: gone.u, t: gone.t, k: 'leave', len: gone.len, x: gone.f });
      if (view.follow === gone.u) {
        // Following someone who left: stay where they went, their path to it in red
        view.follow = null;
        view.pickedLeft = gone.u;
      }
      break;
    }
    case 'closed':
      view.servers = view.servers.filter((server) => server.id !== view.server);
      break;
    case 'waiting':
      break;
    default:
      return;
  }
  header();
}

async function connect() {
  if (!view) return;
  const mine = view;
  let url;
  try {
    url = await mine.getWatchUrl();
  } catch (error) {
    mine.connected = false;
    mine.note.hidden = false;
    mine.note.textContent = error.message;
    mine.retry = setTimeout(connect, 10000);
    return;
  }
  if (view !== mine) return;
  const ws = new WebSocket(url);
  mine.ws = ws;
  ws.onopen = () => {
    mine.connected = true;
    mine.backoff = 1000;
    clearInterval(mine.ping);
    mine.ping = setInterval(() => { if (ws.readyState === WebSocket.OPEN) ws.send('{"type":"ping"}'); }, 30000);
    ws.send(JSON.stringify({ type: 'watch', server: mine.server }));
    header();
  };
  ws.onmessage = (event) => {
    if (view !== mine) return;
    try {
      onMessage(JSON.parse(event.data));
    } catch (error) {
      console.warn('observe:', error);
    }
  };
  ws.onclose = () => {
    if (view !== mine || mine.ws !== ws) return;
    mine.connected = false;
    mine.hasSnapshot = false;
    header();
    mine.backoff = Math.min((mine.backoff || 1000) * 2, 30000);
    mine.retry = setTimeout(connect, mine.backoff);
  };
}

// --- Input: drag to pan (free cam), wheel / pinch to zoom, click a player to follow ---
function bindInput(canvas) {
  const pointers = new Map();
  let moved = 0;
  let pinch = null;
  canvas.addEventListener('pointerdown', (event) => {
    canvas.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, { x: event.offsetX, y: event.offsetY });
    moved = 0;
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinch = { distance: Math.hypot(a.x - b.x, a.y - b.y), scale: view.cam.scale };
    }
  });
  canvas.addEventListener('pointermove', (event) => {
    const last = pointers.get(event.pointerId);
    if (!last) {
      const hit = view.hit?.find((spot) => Math.hypot(spot.x - event.offsetX, spot.y - event.offsetY) <= spot.r);
      view.hover = hit?.u ?? null;
      canvas.style.cursor = hit ? 'pointer' : 'grab';
      return;
    }
    const dx = event.offsetX - last.x;
    const dy = event.offsetY - last.y;
    pointers.set(event.pointerId, { x: event.offsetX, y: event.offsetY });
    if (pointers.size === 2 && pinch) {
      const [a, b] = [...pointers.values()];
      view.cam.scale = Math.min(40, Math.max(0.02, pinch.scale * (Math.hypot(a.x - b.x, a.y - b.y) / pinch.distance)));
      return;
    }
    moved += Math.abs(dx) + Math.abs(dy);
    if (moved > 4) {
      if (view.follow) setFollow(null);
      view.cam.x -= dx / view.cam.scale;
      view.cam.z -= dy / view.cam.scale;
      canvas.style.cursor = 'grabbing';
    }
  });
  const end = (event) => {
    if (!pointers.has(event.pointerId)) return;
    pointers.delete(event.pointerId);
    if (pointers.size < 2) pinch = null;
    canvas.style.cursor = 'grab';
    if (moved <= 4 && event.type === 'pointerup') {
      const hit = view.hit?.find((spot) => Math.hypot(spot.x - event.offsetX, spot.y - event.offsetY) <= spot.r);
      if (hit) setFollow(hit.u === view.follow ? null : hit.u);
    }
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('wheel', (event) => {
    event.preventDefault();
    const [wx, wz] = toWorld(event.offsetX, event.offsetY);
    const factor = Math.exp(-event.deltaY * 0.0015);
    view.cam.scale = Math.min(40, Math.max(0.02, view.cam.scale * factor));
    if (!view.follow) {
      // zoom round the cursor
      const [nx, nz] = toWorld(event.offsetX, event.offsetY);
      view.cam.x += wx - nx;
      view.cam.z += wz - nz;
    }
  }, { passive: false });
}

// Opens the observer on a server: { gameId, gameName, server (job id), player (user id, to follow), people (the Live
// page's players by user id: Headshot, Kind), getWatchUrl: async () => the relay's WebSocket URL with a token }
export function openObserver({ gameName, server, player = null, people = new Map(), getWatchUrl }) {
  if (view) view.dialog.close();
  const dialog = document.body.appendChild(h('dialog', { class: 'observer', 'aria-label': `Watching ${gameName}` }));
  const head = h('header', { class: 'ob-head' });
  const note = h('p', { class: 'note ob-note', hidden: true });
  const canvas = h('canvas', { class: 'ob-map', 'aria-label': 'Map of the server' });
  const legend = h('div', { class: 'ob-legend' },
    h('span', {}, h('span', { class: 'kind-dot returning' }), 'Returning'), h('span', {}, h('span', { class: 'kind-dot new' }), 'New'),
    h('span', { class: 'ob-cross' }, '✕ Left here'),
    h('span', { class: 'muted' }, 'Drag to look round · scroll to zoom · click someone to follow'));
  const side = h('aside', { class: 'ob-panel' });
  dialog.append(head, note, h('div', { class: 'ob-body' }, h('div', { class: 'ob-stage' }, canvas, legend), side));
  view = {
    dialog, head, note, canvas, panel: side, gameName, server, getWatchUrl, people,
    colors: cssColors(), images: new Map(), servers: [], map: null, cam: { x: 0, z: 0, scale: 2 }, follow: null, pickedLeft: null,
    wantPlayer: player ? Number(player) : null, connected: false, ws: null, hover: null,
  };
  resetServer();
  bindInput(canvas);
  const themeWatch = new MutationObserver(() => { if (view) view.colors = cssColors(); });
  themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  const media = matchMedia('(prefers-color-scheme: dark)');
  const onScheme = () => { if (view) view.colors = cssColors(); };
  media.addEventListener('change', onScheme);
  // The panel is rebuilt every second (times move on), but not while a press on it is under way
  let pressing = false;
  side.addEventListener('pointerdown', () => { pressing = true; });
  const release = () => { pressing = false; };
  window.addEventListener('pointerup', release);
  const ticker = setInterval(() => { if (view) { header(); if (!pressing) panel(); } }, 1000);
  dialog.addEventListener('close', () => {
    const closing = view;
    if (!closing) return;
    view = null;
    clearInterval(ticker);
    window.removeEventListener('pointerup', release);
    clearTimeout(closing.retry);
    clearInterval(closing.ping);
    cancelAnimationFrame(closing.raf);
    themeWatch.disconnect();
    media.removeEventListener('change', onScheme);
    try { closing.ws?.close(); } catch { /* closed */ }
    dialog.remove();
  });
  dialog.showModal();
  header();
  panel();
  view.raf = requestAnimationFrame(draw);
  connect();
}
