// Scheduled game icons: icons uploaded on the dashboard go on a game before or during Roblox events
// (Creator Hub's game events), and the game's primary icon comes back when the event is over (or when a during
// icon's own time is up: a set time into the event, or after it).
//
// Everything goes through the Roblox account cookie (ROBLOX_CREATOR_COOKIE), the same calls Creator Hub makes:
// - events: GET apis.roblox.com/virtual-events/v3/universes/{universe}/game-events (every 10 minutes)
// - upload: POST apis.roblox.com/assets/user-auth/v1/assets (an Image owned by the game's group or user), then its
//   operation until done; Roblox moderates the image ("Reviewing" -> "Approved" / "Rejected")
// - the icon: GET/PATCH apis.roblox.com/assets/user-auth/v1/assets/{startPlace}?readMask|updateMask=icon
// - Open Use: PATCH apis.roblox.com/asset-permissions-api/v1/assets/permissions (Use for All). Roblox only takes an
//   image as a game icon once it's Open Use ("Icon asset ID … must be open use"); that can't be undone, and the
//   icon is public anyway. Done right after each upload, and again when a switch fails for it.
// The cookie's account must be allowed to upload to the game's group and edit its start place.
//
// Each game's plan is kept in the promo table ('iconPlan'):
//   { primary: { asset, preview, moderation, from: 'roblox' | 'upload', by, at } | null,
//     icons: [{ id, name, asset, preview, moderation, hours, target: { kind: 'all' | 'title' | 'event', value }, by, at,
//               until?: { from: 'start' | 'end', seconds } (a during icon, hours 0, that isn't on for exactly the event:
//               off that long after the event's start, or after its end),
//               edited?: { by, at }, replacement?: { asset, preview, moderation, by, at } }],
//     applied: { asset, at } | null (what this module last put on the game), history: [{ at, asset, label, ok, error }] }
// An icon only goes on once Roblox has approved it. A change made by hand on Roblox stays until the next switch.
// A new image for an approved icon waits as its `replacement` (the old image stays in use) until Roblox approves it.

import crypto from 'node:crypto';
import * as S from './stats.js';

const API = process.env.CREATOR_HUB_BASE || 'https://apis.roblox.com';
const TICK = 60;
const EVENTS_EVERY = 600;
const MODERATION_EVERY = 300;
const RETRY_AFTER = 300; // after a failed switch
const HISTORY = 30;
const MAX_ICONS = 30;
export const MAX_IMAGE = 4 * 1024 * 1024;
const MAX_PREVIEW = 80 * 1024;
const PLAN = 'iconPlan';
const EVENTS = 'iconEvents';
const EVENTS_BACK = 90 * 86400; // past events are read too, for their names (an icon can be for every event of a name)

// --- Images ---

// Width and height of a PNG or JPEG, or null
export function imageSize(buffer) {
  if (buffer.length > 24 && buffer.readUInt32BE(0) === 0x89504e47) return { type: 'image/png', width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  if (buffer.length > 4 && buffer[0] === 0xff && buffer[1] === 0xd8) {
    let at = 2;
    while (at + 9 < buffer.length) {
      if (buffer[at] !== 0xff) return null;
      const marker = buffer[at + 1];
      const length = buffer.readUInt16BE(at + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { type: 'image/jpeg', height: buffer.readUInt16BE(at + 5), width: buffer.readUInt16BE(at + 7) };
      at += 2 + length;
    }
  }
  return null;
}

// The upload's image (base64) and small preview (a data: URL), checked: { buffer, type, preview }
export function cleanImage(body) {
  const buffer = Buffer.from(String(body?.image || ''), 'base64');
  if (!buffer.length) throw new Error('Pick an image.');
  if (buffer.length > MAX_IMAGE) throw new Error('The image is too big (4 MB at most).');
  const size = imageSize(buffer);
  if (!size) throw new Error('Use a PNG or JPEG image.');
  if (size.width !== size.height) throw new Error(`Roblox icons must be square (this one is ${size.width}×${size.height}).`);
  if (size.width < 128) throw new Error('The image is too small (512×512 is best).');
  const preview = String(body?.preview || '');
  if (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(preview) || preview.length > MAX_PREVIEW) throw new Error('Bad preview.');
  return { buffer, type: size.type, preview };
}

// --- When each icon is on ---

const assetOf = (value) => {
  const id = String(value ?? '').replace(/^assets\//, '');
  return /^\d{1,20}$/.test(id) ? id : null;
};

const matches = (icon, event) => icon.target?.kind === 'all'
  || (icon.target?.kind === 'title' && icon.target.value === event.title)
  || (icon.target?.kind === 'event' && icon.target.value === event.id);
const SPECIFIC = { event: 2, title: 1, all: 0 };
const usable = (icon) => icon.asset && icon.moderation === 'Approved';

// Keep the existing hours field for saved plans and older dashboards. Round only to the event
// clock's precision (seconds), since 5 minutes can't be represented in hundredths of an hour.
function cleanHours(value) {
  const hours = Number(value);
  if (!Number.isFinite(hours) || hours < 0 || hours > 24 * 30) throw new Error('Choose a time up to 30 days before the event.');
  return Math.round(hours * 3600) / 3600;
}
const startsAt = (event, icon) => event.start - Math.round(icon.hours * 3600);

// How long a during icon (hours 0) stays on when that's not exactly the event: { from, seconds }, or null for the
// whole event. From 'start' it can go off mid-event (or outlast a short event); from 'end' it stays on after it.
const MAX_STAY = 30 * 86400;
function cleanUntil(value, hours) {
  if (hours !== 0 || value == null) return null;
  const seconds = Math.round(Number(value.seconds));
  if ((value.from !== 'start' && value.from !== 'end') || !Number.isFinite(seconds) || seconds < 60 || seconds > MAX_STAY) throw new Error('Choose how long the icon stays on: from 1 minute to 30 days.');
  return { from: value.from, seconds };
}
const endsAt = (event, icon) => (icon.hours === 0 && icon.until ? (icon.until.from === 'end' ? event.end : event.start) + icon.until.seconds : event.end);

const lower = (a, b) => {
  for (let index = 0; index < a.length; index++) if (a[index] !== b[index]) return a[index] < b[index];
  return false;
};

// What the game should show at `now`: { asset, label, icon?, event? }, or null (no primary, nothing on).
// An icon is on from `hours` before its event's start until the event's end (a during icon with `until`: until its
// own time, which can be before or after the event's end). For each event only the icons closest to its start
// among those that have started count, so a countdown doesn't come back when a during icon goes off mid-event;
// of those still on, the most specific target wins, then the one that goes off first. A live event wins over one
// that's over (an icon kept on after it), and that one over events still to come; then the event that starts
// first (or ended last). Icons Roblox hasn't approved are skipped.
export function desiredIcon(plan, events, now) {
  let best = null;
  for (const event of events || []) {
    const started = (plan?.icons || []).filter((icon) => usable(icon) && matches(icon, event) && now >= startsAt(event, icon));
    if (!started.length) continue;
    const hours = Math.min(...started.map((icon) => icon.hours));
    const order = now < event.start ? [2, event.start] : now < event.end ? [0, event.start] : [1, -event.end];
    for (const icon of started) {
      const off = endsAt(event, icon);
      if (icon.hours !== hours || now >= off) continue;
      const rank = [...order, hours, -SPECIFIC[icon.target.kind], off];
      if (!best || lower(rank, best.rank)) best = { rank, icon, event };
    }
  }
  if (best) return { asset: best.icon.asset, label: `${best.icon.name} (${best.event.title})`, icon: best.icon.id, event: best.event.id };
  if (plan?.primary?.asset && plan.primary.moderation === 'Approved') return { asset: plan.primary.asset, label: 'Primary icon' };
  return null;
}

// Every switch from `from` to `to`: [{ at, asset, label, icon?, event? }] (the first entry is what's on at `from`)
export function timeline(plan, events, from, to) {
  const times = new Set([from]);
  const add = (at) => {
    if (at > from && at <= to) times.add(at);
  };
  for (const event of events || []) {
    add(event.start);
    add(event.end);
    for (const icon of plan?.icons || []) {
      if (!matches(icon, event)) continue;
      add(startsAt(event, icon));
      add(endsAt(event, icon));
    }
  }
  const steps = [];
  for (const at of [...times].sort((a, b) => a - b)) {
    const want = desiredIcon(plan, events, at);
    const last = steps[steps.length - 1];
    if (!want || (last && last.asset === want.asset && last.label === want.label)) continue;
    steps.push({ at, ...want });
  }
  return steps;
}

// Roblox's events -> [{ id, title, start, end, visibility }]
export function parseEvents(body) {
  const time = (value) => Math.floor(Date.parse(value) / 1000);
  return (body?.gameEvents || []).map((event) => ({
    id: String(event.id), title: String(event.title || event.displayTitle || 'Event').trim(),
    start: time(event.startTime), end: time(event.endTime), visibility: event.visibility || null,
  })).filter((event) => Number.isFinite(event.start) && Number.isFinite(event.end) && event.end > event.start);
}

// --- Creator Hub, with the account cookie ---

export function createCreatorClient(cookie, { base = API, fetchImpl = fetch, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) {
  let csrf = '';
  async function request(method, path, body) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const json = body && !(body instanceof FormData);
      const response = await fetchImpl(`${base}${path}`, {
        method, body: json ? JSON.stringify(body) : body,
        headers: { Cookie: `.ROBLOSECURITY=${cookie}`, Accept: 'application/json', ...(json ? { 'Content-Type': 'application/json' } : {}), ...(csrf && method !== 'GET' ? { 'X-CSRF-TOKEN': csrf } : {}) },
        signal: AbortSignal.timeout(30000),
      });
      const token = response.headers?.get?.('x-csrf-token');
      if (response.status === 403 && token && token !== csrf && attempt === 0) {
        csrf = token;
        continue;
      }
      const text = await response.text();
      if (!response.ok) {
        let message = text;
        try { const json = JSON.parse(text); message = json.errors?.[0]?.message || json.message || json.detail || json.title || text; } catch {}
        const error = new Error(`Roblox answered ${response.status}: ${String(message).slice(0, 200)}`);
        error.status = response.status;
        throw error;
      }
      return text ? JSON.parse(text) : {};
    }
    throw new Error('Roblox refused the request (CSRF).');
  }
  // An operation until it's done (or about 40 s)
  async function finish(operation) {
    let current = operation;
    for (let tries = 0; !current.done && tries < 20; tries++) {
      await wait(2000);
      current = await request('GET', `/assets/user-auth/v1/${current.path}`);
    }
    if (!current.done) throw new Error('Roblox is still working on it. Try again in a minute.');
    if (current.error) {
      // Roblox's message is often only "check metadata for specifics": the specifics are in details / metadata
      const specifics = (current.metadata?.errors || []).map((item) => item.error?.message).filter(Boolean);
      throw new Error(`Roblox: ${specifics.length ? specifics.join('; ') : current.error.message || JSON.stringify(current.error)}`);
    }
    return current.response || {};
  }
  const form = (request, file) => {
    const body = new FormData();
    body.append('request', JSON.stringify(request));
    if (file) body.append('fileContent', new Blob([file.buffer], { type: file.type }), file.type === 'image/png' ? 'icon.png' : 'icon.jpg');
    return body;
  };
  // Images -> Open Use, so they can be a game icon
  async function openUse(assets) {
    const result = await request('PATCH', '/asset-permissions-api/v1/assets/permissions', { subjectType: 'All', subjectId: '', action: 'Use', requests: assets.map((asset) => ({ assetId: Number(asset) })) });
    const failed = (result.errors || []).map((error) => `${error.assetId}: ${error.code}`);
    if (failed.length) throw new Error(`Roblox didn't make the image Open Use (${failed.join(', ')})`);
  }
  async function setIcon(place, asset) {
    const operation = await request('PATCH', `/assets/user-auth/v1/assets/${place}?updateMask=icon`, form({ assetId: String(place), icon: `assets/${asset}` }));
    if (!operation.done && operation.path) await finish(operation);
    else if (operation.error) await finish(operation);
  }
  return {
    openUse,
    async events(universe, since) {
      const list = [];
      let token = '';
      for (let page = 0; page < 5; page++) {
        const query = `endsAfter=${encodeURIComponent(new Date(since * 1000).toISOString())}&pageSize=50&fields=id,title,startTime,endTime,visibility${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`;
        const body = await request('GET', `/virtual-events/v3/universes/${universe}/game-events?${query}`);
        list.push(...parseEvents(body));
        token = body.nextPageToken;
        if (!token) break;
      }
      return list;
    },
    // creator: { groupId } or { userId } -> { asset, moderation }
    async upload(creator, name, file) {
      const operation = await request('POST', '/assets/user-auth/v1/assets', form({
        assetType: 'Image', displayName: name.slice(0, 50), description: 'Game icon, from the Game Stats dashboard',
        creationContext: { creator: Object.fromEntries(Object.entries(creator).map(([key, value]) => [key, String(value)])) },
      }, file));
      const asset = await finish(operation);
      if (!assetOf(asset.assetId)) throw new Error('Roblox gave no asset id.');
      let open = true;
      try {
        await openUse([assetOf(asset.assetId)]);
      } catch {
        open = false; // tried again when it's put on the game
      }
      return { asset: assetOf(asset.assetId), moderation: asset.moderationResult?.moderationState || 'Reviewing', open };
    },
    async moderation(asset) {
      return (await request('GET', `/assets/user-auth/v1/assets/${asset}?readMask=moderationResult`)).moderationResult?.moderationState || null;
    },
    async icon(place) {
      return assetOf((await request('GET', `/assets/user-auth/v1/assets/${place}?readMask=icon`)).icon);
    },
    async setIcon(place, asset) {
      try {
        await setIcon(place, asset);
      } catch (error) {
        if (!/open use/i.test(error.message)) throw error;
        await openUse([asset]);
        await setIcon(place, asset);
      }
    },
  };
}

// --- The scheduler ---

// client: createCreatorClient(cookie), or null without a cookie. fetchJson: Roblox's public JSON (who owns each
// game and its start place).
export function createIcons({ games, db, log, onChange, client, fetchJson, now = S.now }) {
  const gameOf = (id) => games.find((game) => game.id === id && game.universeId);
  const planOf = (id) => db.promo(id, PLAN)?.value || { primary: null, icons: [], applied: null, history: [] };
  const savePlan = (id, plan) => db.putPromo(id, PLAN, plan, now());
  const eventsOf = (id) => db.promo(id, EVENTS)?.value || { list: [], at: null, error: null };
  const owners = new Map(); // universe -> { creator, place }
  const failedAt = new Map(); // game id -> when a switch last failed
  const timers = [];
  let lastModeration = 0;
  let busy = false;

  async function ownerOf(game) {
    const universe = Number(game.universeId);
    if (!owners.has(universe)) {
      const info = (await fetchJson(`https://games.roblox.com/v1/games?universeIds=${universe}`))?.data?.[0];
      if (!info?.rootPlaceId || !info.creator?.id) throw new Error("Roblox didn't say who owns the game.");
      owners.set(universe, { creator: info.creator.type === 'Group' ? { groupId: info.creator.id } : { userId: info.creator.id }, place: info.rootPlaceId });
    }
    return owners.get(universe);
  }

  // A Roblox image's picture (rbxcdn), for a primary icon that came from Roblox
  async function pictureOf(asset) {
    try {
      const url = (await fetchJson(`https://thumbnails.roblox.com/v1/assets?assetIds=${asset}&size=150x150&format=Png&isCircular=false`))?.data?.[0]?.imageUrl;
      return typeof url === 'string' && /^https:\/\/[a-z0-9.-]+\.rbxcdn\.com\//i.test(url) ? url : null;
    } catch {
      return null;
    }
  }

  const record = (plan, entry) => {
    plan.history = [{ at: now(), ...entry }, ...(plan.history || [])].slice(0, HISTORY);
  };

  // The game's icon on Roblox now becomes the primary one, when there's none yet
  async function keepPrimary(game, plan) {
    if (plan.primary?.asset) return;
    const { place } = await ownerOf(game);
    const asset = await client.icon(place);
    if (asset) plan.primary = { asset, preview: await pictureOf(asset), moderation: 'Approved', from: 'roblox', by: null, at: now() };
  }

  async function refreshEvents() {
    for (const game of games.filter((item) => item.universeId)) {
      const kept = eventsOf(game.id);
      try {
        const list = await client.events(game.universeId, now() - EVENTS_BACK);
        db.putPromo(game.id, EVENTS, { list, at: now(), error: null }, now());
      } catch (error) {
        db.putPromo(game.id, EVENTS, { ...kept, error: error.message }, now());
        log(`${game.id}: reading Roblox events failed: ${error.message}`);
      }
    }
  }

  async function refreshModeration() {
    for (const game of games.filter((item) => item.universeId)) {
      const plan = planOf(game.id);
      let changed = false;
      const waiting = [plan.primary, ...plan.icons, ...plan.icons.map((icon) => icon.replacement)];
      for (const item of waiting.filter((one) => one?.asset && one.moderation !== 'Approved' && one.moderation !== 'Rejected')) {
        try {
          const state = await client.moderation(item.asset);
          if (state && state !== item.moderation) {
            item.moderation = state;
            changed = true;
          }
        } catch (error) {
          log(`${game.id}: reading an icon's moderation failed: ${error.message}`);
        }
      }
      // A new image Roblox approved takes the old one's place
      for (const icon of plan.icons) {
        if (icon.replacement?.moderation !== 'Approved') continue;
        const { asset, preview, moderation } = icon.replacement;
        Object.assign(icon, { asset, preview, moderation });
        delete icon.replacement;
        log(`${game.id}: the new image for icon "${icon.name}" was approved (asset ${asset})`);
        changed = true;
      }
      if (changed) savePlan(game.id, plan);
    }
  }

  // Puts on each game the icon it should have, when that's not what was last put on
  async function switchIcons() {
    for (const game of games.filter((item) => item.universeId)) {
      const plan = planOf(game.id);
      // Nothing scheduled and the primary already on (or never touched): the game's icon is left alone
      if (!plan.icons.length && plan.primary?.from !== 'upload' && (!plan.applied || plan.applied.asset === plan.primary?.asset)) continue;
      const want = desiredIcon(plan, eventsOf(game.id).list, now());
      if (!want || want.asset === plan.applied?.asset) continue;
      if (now() - (failedAt.get(game.id) || 0) < RETRY_AFTER) continue;
      try {
        const { place } = await ownerOf(game);
        await client.setIcon(place, want.asset);
        plan.applied = { asset: want.asset, at: now() };
        record(plan, { asset: want.asset, label: want.label, ok: true });
        failedAt.delete(game.id);
        log(`${game.id}: icon is now ${want.label} (asset ${want.asset})`);
      } catch (error) {
        failedAt.set(game.id, now());
        record(plan, { asset: want.asset, label: want.label, ok: false, error: error.message });
        log(`${game.id}: changing the icon to ${want.label} failed: ${error.message}`);
      }
      savePlan(game.id, plan);
      onChange?.();
    }
  }

  async function tick() {
    if (!client || busy) return;
    busy = true;
    try {
      if (games.some((game) => game.universeId && (!eventsOf(game.id).at || now() - eventsOf(game.id).at >= EVENTS_EVERY))) await refreshEvents();
      if (now() - lastModeration >= MODERATION_EVERY) {
        lastModeration = now();
        await refreshModeration();
      }
      await switchIcons();
    } catch (error) {
      log(`icons: ${error.message}`);
    } finally {
      busy = false;
    }
  }

  // --- What the dashboard asks ---

  function view(id) {
    const game = gameOf(id);
    if (!game) return null;
    const plan = planOf(id);
    const events = eventsOf(id);
    const at = now();
    const upcoming = events.list.filter((event) => event.end > at).sort((a, b) => a.start - b.start);
    const titles = [...new Set([...events.list].sort((a, b) => b.start - a.start).map((event) => event.title))];
    const past = events.list.filter((event) => event.end <= at).sort((a, b) => b.start - a.start).slice(0, 20);
    return {
      game: { id: game.id, name: game.name, slot: game.slot, icon: game.icon || null },
      ready: Boolean(client),
      at,
      primary: plan.primary,
      icons: plan.icons.map((icon) => ({ ...icon, waiting: !usable(icon) })),
      applied: plan.applied,
      now: desiredIcon(plan, events.list, at),
      steps: timeline(plan, events.list, at, at + 45 * 86400).slice(1, 41),
      events: upcoming.map((event) => ({ ...event, icons: plan.icons.filter((icon) => matches(icon, event)).map((icon) => icon.id) })),
      titles, past,
      eventsAt: events.at, eventsError: events.error,
      history: plan.history || [],
    };
  }

  const sameTarget = (a, b) => a?.kind === b?.kind && (a?.kind === 'all' || a?.value === b?.value);
  const cleanTarget = (target, id, kept = null) => {
    if (kept && sameTarget(target, kept)) return kept; // an icon's target as it was, even for an event that's gone
    const kind = target?.kind;
    if (kind === 'all') return { kind };
    const value = String(target?.value || '').trim().slice(0, 200);
    if ((kind === 'title' || kind === 'event') && value) {
      if (kind === 'event' && !eventsOf(id).list.some((event) => event.id === value && event.end > now())) throw new Error("That event isn't coming up on Roblox (any more).");
      return { kind, value };
    }
    throw new Error('Pick which events the icon is for.');
  };

  async function uploadFor(game, label, body, who) {
    if (!client) throw new Error('Set ROBLOX_CREATOR_COOKIE in collector/.env first.');
    const image = cleanImage(body);
    const { creator } = await ownerOf(game);
    const uploaded = await client.upload(creator, `${label} icon`, image);
    log(`${game.id}: ${who.name} uploaded icon "${label}" (asset ${uploaded.asset}, ${uploaded.moderation})`);
    if (!uploaded.open) log(`${game.id}: making asset ${uploaded.asset} Open Use failed; tried again when it goes on`);
    return { asset: uploaded.asset, moderation: uploaded.moderation, preview: image.preview };
  }

  // body: { name, hours, target: { kind, value }, until?: { from, seconds }, image, preview }
  async function addIcon(id, body, who) {
    const game = gameOf(id);
    if (!game) throw new Error('Unknown game.');
    const name = String(body?.name || '').trim().slice(0, 60) || 'Event icon';
    const hours = cleanHours(body?.hours);
    const until = cleanUntil(body?.until, hours);
    const target = cleanTarget(body?.target, id);
    if (planOf(id).icons.length >= MAX_ICONS) throw new Error(`${MAX_ICONS} icons at most: delete some first.`);
    const uploaded = await uploadFor(game, name, body, who);
    const plan = planOf(id); // read again: the upload took a while
    try {
      await keepPrimary(game, plan);
    } catch (error) {
      log(`${game.id}: reading the current icon failed: ${error.message}`);
    }
    plan.icons.push({ id: crypto.randomUUID().slice(0, 8), name, asset: uploaded.asset, preview: uploaded.preview, moderation: uploaded.moderation, hours, target, ...(until ? { until } : {}), by: who.name, at: now() });
    savePlan(id, plan);
    onChange?.();
    return view(id);
  }

  // body: { id, name, hours, target, until?, image?, preview? }: an icon's settings changed, and with an image, a new
  // picture uploaded for it. An approved icon keeps its picture on until Roblox approves the new one. Without
  // `until` in the body a during icon keeps the one it has (null: back to the whole event).
  async function editIcon(id, body, who) {
    const game = gameOf(id);
    if (!game) throw new Error('Unknown game.');
    const iconId = String(body?.id || '');
    const before = planOf(id).icons.find((item) => item.id === iconId);
    if (!before) throw new Error('That icon is gone.');
    const name = String(body?.name || '').trim().slice(0, 60) || before.name;
    const hours = cleanHours(body?.hours);
    const until = cleanUntil(body?.until === undefined ? before.until : body.until, hours);
    const target = cleanTarget(body?.target, id, before.target);
    const uploaded = body?.image ? await uploadFor(game, name, body, who) : null;
    const plan = planOf(id); // read again: the upload took a while
    const icon = plan.icons.find((item) => item.id === iconId);
    if (!icon) throw new Error('That icon was deleted meanwhile.');
    Object.assign(icon, { name, hours, target, edited: { by: who.name, at: now() } });
    if (until) icon.until = until;
    else delete icon.until;
    if (uploaded) {
      const picture = { asset: uploaded.asset, preview: uploaded.preview, moderation: uploaded.moderation };
      if (icon.moderation === 'Approved' && uploaded.moderation !== 'Approved') icon.replacement = { ...picture, by: who.name, at: now() };
      else {
        Object.assign(icon, picture);
        delete icon.replacement;
      }
    } else if (body?.dropReplacement) delete icon.replacement;
    savePlan(id, plan);
    log(`${id}: ${who.name} edited icon "${name}"${uploaded ? ` with a new image (asset ${uploaded.asset}, ${uploaded.moderation})` : ''}`);
    onChange?.();
    tick();
    return view(id);
  }

  // body: { image, preview }: a new primary icon, or { fromRoblox: true }: the icon the game has on Roblox now
  async function setPrimary(id, body, who) {
    const game = gameOf(id);
    if (!game) throw new Error('Unknown game.');
    if (body?.fromRoblox) {
      if (!client) throw new Error('Set ROBLOX_CREATOR_COOKIE in collector/.env first.');
      const plan = planOf(id);
      if (plan.applied && plan.applied.asset !== plan.primary?.asset) throw new Error("An event icon is on the game now: that one can't become the primary.");
      const { place } = await ownerOf(game);
      const asset = await client.icon(place);
      if (!asset) throw new Error('The game has no icon on Roblox.');
      plan.primary = { asset, preview: await pictureOf(asset), moderation: 'Approved', from: 'roblox', by: who.name, at: now() };
      plan.applied = { asset, at: now() };
      savePlan(id, plan);
      log(`${id}: ${who.name} made the icon on Roblox the primary one (asset ${asset})`);
      onChange?.();
      return view(id);
    }
    const uploaded = await uploadFor(game, 'Primary', body, who);
    const plan = planOf(id);
    plan.primary = { asset: uploaded.asset, preview: uploaded.preview, moderation: uploaded.moderation, from: 'upload', by: who.name, at: now() };
    savePlan(id, plan);
    onChange?.();
    tick();
    return view(id);
  }

  function removeIcon(id, iconId, who) {
    if (!gameOf(id)) throw new Error('Unknown game.');
    const plan = planOf(id);
    const icon = plan.icons.find((item) => item.id === iconId);
    if (!icon) throw new Error('That icon is already gone.');
    plan.icons = plan.icons.filter((item) => item.id !== iconId);
    savePlan(id, plan);
    log(`${id}: ${who.name} deleted icon "${icon.name}"`);
    onChange?.();
    tick();
    return view(id);
  }

  // Events again now (the Refresh button), then any switch that's due
  async function refresh(id) {
    if (!client) return view(id);
    const game = gameOf(id);
    if (game) {
      const list = await client.events(game.universeId, now() - EVENTS_BACK);
      db.putPromo(id, EVENTS, { list, at: now(), error: null }, now());
      lastModeration = 0;
    }
    await tick();
    return view(id);
  }

  return {
    start() {
      if (!client) return;
      setTimeout(tick, 15 * 1000);
      timers.push(setInterval(tick, TICK * 1000));
    },
    stop() {
      for (const timer of timers) clearInterval(timer);
    },
    view, addIcon, editIcon, setPrimary, removeIcon, refresh,
    _internal: { tick, refreshEvents, refreshModeration, switchIcons },
  };
}
