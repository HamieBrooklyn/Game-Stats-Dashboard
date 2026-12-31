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
//     overlay?: { on, minutes: [before the event], by, at, error, made: [{ base, minutes, version, asset, moderation, at }] },
//     applied: { asset, at } | null (what this module last put on the game), history: [{ at, asset, label, ok, error }] }
// The countdown overlay (off until someone turns it on) needs no icons of your own: the primary icon with an hourglass
// and the time left on it, one picture for each chosen time and a "NOW" one (minutes 0) for while the event is on,
// drawn here (overlay.js) and uploaded once. A new primary
// icon gets new ones. An event icon for the same time wins over it. While it's on, an icon put on the game by hand on
// Roblox becomes the primary one, so the overlay always goes on the icon the game really has.
// An icon only goes on once Roblox has approved it. A change made by hand on Roblox stays until the next switch.
// A new image for an approved icon waits as its `replacement` (the old image stays in use) until Roblox approves it.

import crypto from 'node:crypto';
import * as S from './stats.js';
import { EVENTS, detailsOf } from './nextevent.js';
import { decodePng, drawOverlay } from './overlay.js';
import { DEFAULTS, MAX_MINUTES, MAX_TIMES, NOW, VERSION, overlayName } from '../../site/assets/overlay.js';

const API = process.env.CREATOR_HUB_BASE || 'https://apis.roblox.com';
const TICK = 60;
const EVENTS_EVERY = 600;
const MODERATION_EVERY = 300;
const RETRY_AFTER = 300; // after a failed switch
const DRAW_RETRY = 600; // after an overlay that couldn't be made
const PICTURE_RETRY = 60; // after Roblox had no picture of the primary icon yet: that's soon there
const KEEP_MADE = 60; // overlays of earlier primary icons or times, used again if those come back
const HISTORY = 30;
const MAX_ICONS = 30;
export const MAX_IMAGE = 4 * 1024 * 1024;
const MAX_PREVIEW = 80 * 1024;
const PLAN = 'iconPlan';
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
const specific = (icon) => (icon.overlay ? -1 : SPECIFIC[icon.target.kind]);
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
function endsAt(event, icon) {
  if (icon.overlay && icon.hours > 0) return event.start - icon.nextMinutes * 60;
  if (icon.hours > 0) return event.start;
  if (!icon.until) return event.end;
  return (icon.until.from === 'end' ? event.end : event.start) + icon.until.seconds;
}

// The overlay's times: whole minutes, longest first
function cleanTimes(value) {
  const times = [...new Set((Array.isArray(value) ? value : []).map(Number))];
  if (!times.length) throw new Error('Pick at least one time.');
  if (times.length > MAX_TIMES) throw new Error(`${MAX_TIMES} times at most.`);
  if (times.some((minutes) => !Number.isInteger(minutes) || minutes < 1 || minutes > MAX_MINUTES)) throw new Error('Choose times from 1 minute to 30 days before the event.');
  return times.sort((a, b) => b - a);
}
const picturesOf = (overlay) => [...overlay.minutes, NOW];
const madeFor = (plan, minutes) => plan.overlay?.made?.find((item) => item.base === plan.primary?.asset && item.minutes === minutes && item.version === VERSION);

// The overlay's pictures as icons for every event. Each countdown says how long is left, so it's only on until the
// next time's turn, even when that one can't go on (yet). "NOW" is on for the whole event.
export function overlayIcons(plan) {
  if (!plan?.overlay?.on) return [];
  return picturesOf(plan.overlay).map((minutes, index, all) => {
    const made = madeFor(plan, minutes);
    return { id: `overlay-${minutes}`, overlay: true, name: overlayName(minutes), hours: minutes / 60, nextMinutes: all[index + 1] ?? 0, target: { kind: 'all' }, asset: made?.asset, moderation: made?.moderation };
  });
}

const lower = (a, b) => {
  for (let index = 0; index < a.length; index++) if (a[index] !== b[index]) return a[index] < b[index];
  return false;
};

// What the game should show at `now`: { asset, label, icon?, event? }, or null (no primary, nothing on).
// Countdowns end at the event start. Only a during icon can show from then on, until its own end time.
// Live events take priority over extended icons, then upcoming events. Within an event prefer the shortest
// active countdown, then the most specific target, then the icon that goes off first.
export function desiredIcon(plan, events, now) {
  let best = null;
  const icons = [...(plan?.icons || []), ...overlayIcons(plan)];
  for (const event of events || []) {
    const order = now < event.start ? [2, event.start] : now < event.end ? [0, event.start] : [1, -event.end];
    for (const icon of icons) {
      if (!usable(icon) || !matches(icon, event) || now < startsAt(event, icon)) continue;
      const off = endsAt(event, icon);
      if (now >= off) continue;
      const rank = [...order, icon.hours, -specific(icon), off];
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
  const icons = [...(plan?.icons || []), ...overlayIcons(plan)];
  const add = (at) => {
    if (at > from && at <= to) times.add(at);
  };
  for (const event of events || []) {
    add(event.start);
    add(event.end);
    for (const icon of icons) {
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

// Roblox's events -> [{ id, title, start, end, visibility, subtitle?, about?, picture? }]
export function parseEvents(body) {
  const time = (value) => Math.floor(Date.parse(value) / 1000);
  return (body?.gameEvents || []).map((event) => ({
    id: String(event.id), title: String(event.title || event.displayTitle || 'Event').trim(),
    start: time(event.startTime), end: time(event.endTime), visibility: event.visibility || null, ...detailsOf(event),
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
        const query = `endsAfter=${encodeURIComponent(new Date(since * 1000).toISOString())}&pageSize=50&fields=id,title,subtitle,description,thumbnails,startTime,endTime,visibility${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`;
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

async function fetchPicture(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(`Roblox answered ${response.status} for the icon's picture.`);
  return Buffer.from(await response.arrayBuffer());
}

// client: createCreatorClient(cookie), or null without a cookie. fetchJson: Roblox's public JSON (who owns each
// game and its start place). fetchImage: a picture's bytes.
export function createIcons({ games, db, log, onChange, client, fetchJson, fetchImage = fetchPicture, now = S.now }) {
  const gameOf = (id) => games.find((game) => game.id === id && game.universeId);
  const planOf = (id) => db.promo(id, PLAN)?.value || { primary: null, icons: [], applied: null, history: [] };
  const savePlan = (id, plan) => db.putPromo(id, PLAN, plan, now());
  const eventsOf = (id) => db.promo(id, EVENTS)?.value || { list: [], at: null, error: null };
  const owners = new Map(); // universe -> { creator, place }
  const failedAt = new Map(); // game id -> when a switch last failed
  const drawFailedAt = new Map(); // game id -> when making an overlay last failed
  let drawing = null; // the overlays being made now
  let lastFollow = 0;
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
  // Null until Roblox has it: for a new image it first gives a grey placeholder (state "Pending"), even once approved.
  async function pictureOf(asset, side = 150) {
    try {
      const picture = (await fetchJson(`https://thumbnails.roblox.com/v1/assets?assetIds=${asset}&size=${side}x${side}&format=Png&isCircular=false`))?.data?.[0];
      const url = picture?.state === 'Completed' ? picture.imageUrl : null;
      return typeof url === 'string' && /^https:\/\/[a-z0-9.-]+\.rbxcdn\.com\//i.test(url) ? url : null;
    } catch {
      return null;
    }
  }

  const record = (plan, entry) => {
    plan.history = [{ at: now(), ...entry }, ...(plan.history || [])].slice(0, HISTORY);
  };

  // The game's icon on Roblox now, as a primary icon, or null
  async function iconOnRoblox(game) {
    const { place } = await ownerOf(game);
    const asset = await client.icon(place);
    return asset ? { asset, preview: await pictureOf(asset), moderation: 'Approved', from: 'roblox', by: null, at: now() } : null;
  }

  // With the overlay on, an icon put on the game by hand on Roblox becomes the primary one. Only while the primary
  // is what should be on (never an event icon, or a primary that's still on its way), and not right after a switch.
  async function followRoblox() {
    const quiet = (plan) => plan.overlay?.on && plan.primary?.asset && plan.applied?.asset === plan.primary.asset && now() - plan.applied.at >= EVENTS_EVERY;
    for (const game of games.filter((item) => item.universeId && quiet(planOf(item.id)))) {
      try {
        const { place } = await ownerOf(game);
        const asset = await client.icon(place);
        const known = (plan) => [plan.primary, ...plan.icons, ...plan.icons.map((icon) => icon.replacement), ...plan.overlay.made].some((item) => item?.asset === asset);
        if (!asset || known(planOf(game.id))) continue;
        const preview = await pictureOf(asset);
        const plan = planOf(game.id);
        if (!quiet(plan) || known(plan)) continue;
        plan.primary = { asset, preview, moderation: 'Approved', from: 'roblox', by: null, at: now() };
        plan.applied = { asset, at: now() };
        record(plan, { asset, label: 'Primary icon, changed on Roblox', ok: true });
        savePlan(game.id, plan);
        log(`${game.id}: the icon was changed on Roblox (asset ${asset}): it's the primary one now`);
        onChange?.();
      } catch (error) {
        log(`${game.id}: reading the current icon failed: ${error.message}`);
      }
    }
  }

  // Makes and uploads the overlay pictures that are missing, one after the other. It's not part of the tick: a whole
  // set takes minutes and switches can't wait for it. A second call joins the one that's running.
  function makeOverlays() {
    drawing ??= makeMissing().catch((error) => log(`overlays: ${error.message}`)).finally(() => { drawing = null; });
    return drawing;
  }
  async function makeMissing() {
    for (const game of games.filter((item) => item.universeId)) {
      let icon = null; // the primary icon's pixels, and which asset they're of
      for (;;) {
        const { primary, overlay, ...rest } = planOf(game.id);
        if (!client || !overlay?.on || primary?.moderation !== 'Approved' || now() - (drawFailedAt.get(game.id) || 0) < DRAW_RETRY) break;
        const minutes = picturesOf(overlay).find((time) => !madeFor({ ...rest, primary, overlay }, time));
        if (minutes === undefined) break;
        const base = primary.asset;
        let made = null, problem = null, wait = DRAW_RETRY;
        try {
          if (icon?.base !== base) {
            const url = await pictureOf(base, 512);
            if (!url) {
              wait = PICTURE_RETRY;
              throw new Error('Roblox has no picture of the primary icon yet.');
            }
            icon = { base, ...await decodePng(await fetchImage(url)) };
          }
          const buffer = await drawOverlay(icon, minutes);
          const { creator } = await ownerOf(game);
          const uploaded = await client.upload(creator, `${overlayName(minutes)} icon`, { buffer, type: 'image/png' });
          made = { base, minutes, version: VERSION, asset: uploaded.asset, moderation: uploaded.moderation, at: now() };
          log(`${game.id}: uploaded the ${overlayName(minutes)} overlay (asset ${uploaded.asset}, ${uploaded.moderation})`);
        } catch (error) {
          problem = error.message;
          drawFailedAt.set(game.id, now() - DRAW_RETRY + wait);
          log(`${game.id}: making the ${overlayName(minutes)} overlay failed: ${problem}`);
        }
        const plan = planOf(game.id); // read again: the upload took a while
        if (made) {
          const all = [made, ...plan.overlay.made];
          const current = all.filter((item) => item.base === plan.primary?.asset);
          plan.overlay.made = [...current, ...all.filter((item) => item.base !== plan.primary?.asset).slice(0, KEEP_MADE)];
        }
        plan.overlay.error = problem;
        savePlan(game.id, plan);
        onChange?.();
      }
    }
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
      const waitingIn = (plan) => [plan.primary, ...plan.icons, ...plan.icons.map((icon) => icon.replacement), ...(plan.overlay?.on ? plan.overlay.made.filter((made) => made.base === plan.primary?.asset) : [])]
        .filter((one) => one?.asset && one.moderation !== 'Approved' && one.moderation !== 'Rejected');
      const states = new Map();
      for (const { asset } of waitingIn(planOf(game.id))) {
        try {
          states.set(asset, await client.moderation(asset));
        } catch (error) {
          log(`${game.id}: reading an icon's moderation failed: ${error.message}`);
        }
      }
      const plan = planOf(game.id); // read again: Roblox took a while, and an icon can have been added meanwhile
      let changed = false;
      for (const item of waitingIn(plan)) {
        const state = states.get(item.asset);
        if (!state || state === item.moderation) continue;
        item.moderation = state;
        changed = true;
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

  // Roblox only takes an icon owned by the game's own creator, but a game can still have an older one that isn't (from
  // before it moved to a group, say). Once a countdown was on, that one can't be put back: a copy owned by the game's
  // creator takes its place. It's the same picture, so the overlays made from it stay. True when it was copied.
  async function copyPrimary(game, asset) {
    if (planOf(game.id).primary?.asset !== asset) return false;
    try {
      const url = await pictureOf(asset, 512);
      if (!url) throw new Error('Roblox has no picture of it.');
      const { creator } = await ownerOf(game);
      const copy = await client.upload(creator, 'Primary icon', { buffer: await fetchImage(url), type: 'image/png' });
      const plan = planOf(game.id); // read again: the upload took a while
      if (plan.primary?.asset !== asset) return true; // someone picked another one meanwhile
      Object.assign(plan.primary, { asset: copy.asset, moderation: copy.moderation });
      for (const made of plan.overlay?.made || []) if (made.base === asset) made.base = copy.asset;
      savePlan(game.id, plan);
      log(`${game.id}: the primary icon (asset ${asset}) belongs to another creator: uploaded a copy (asset ${copy.asset}, ${copy.moderation})`);
      return true;
    } catch (error) {
      log(`${game.id}: copying the primary icon failed: ${error.message}`);
      return false;
    }
  }

  // Puts on each game the icon it should have, when that's not what was last put on
  async function switchIcons() {
    for (const game of games.filter((item) => item.universeId)) {
      let plan = planOf(game.id);
      // Nothing scheduled and the primary already on (or never touched): the game's icon is left alone
      if (!plan.icons.length && !plan.overlay?.on && plan.primary?.from !== 'upload' && (!plan.applied || plan.applied.asset === plan.primary?.asset)) continue;
      const want = desiredIcon(plan, eventsOf(game.id).list, now());
      if (!want || want.asset === plan.applied?.asset) continue;
      if (now() - (failedAt.get(game.id) || 0) < RETRY_AFTER) continue;
      try {
        const { place } = await ownerOf(game);
        await client.setIcon(place, want.asset);
        plan = planOf(game.id); // read again: Roblox took a while
        plan.applied = { asset: want.asset, at: now() };
        record(plan, { asset: want.asset, label: want.label, ok: true });
        failedAt.delete(game.id);
        log(`${game.id}: icon is now ${want.label} (asset ${want.asset})`);
      } catch (error) {
        if (/same creator/i.test(error.message) && await copyPrimary(game, want.asset)) continue; // goes on at the next tick
        failedAt.set(game.id, now());
        plan = planOf(game.id);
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
      if (now() - lastFollow >= EVENTS_EVERY) {
        lastFollow = now();
        await followRoblox();
      }
      makeOverlays();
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
      overlay: { on: plan.overlay?.on === true, minutes: plan.overlay?.minutes || DEFAULTS, by: plan.overlay?.by || null, at: plan.overlay?.at || null, error: plan.overlay?.on ? plan.overlay.error || null : null,
        made: (plan.overlay?.made || []).map(({ base, minutes, asset, moderation, version }) => ({ minutes, asset, moderation, current: base === plan.primary?.asset && version === VERSION })) },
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
    let onRoblox = null;
    try {
      if (!planOf(id).primary?.asset) onRoblox = await iconOnRoblox(game);
    } catch (error) {
      log(`${game.id}: reading the current icon failed: ${error.message}`);
    }
    const plan = planOf(id); // read again: the upload took a while
    if (!plan.primary?.asset && onRoblox) plan.primary = onRoblox;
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
      const eventIconOn = (plan) => {
        if (plan.applied && plan.applied.asset !== plan.primary?.asset) throw new Error("An event icon is on the game now: that one can't become the primary.");
        return plan;
      };
      eventIconOn(planOf(id));
      const onRoblox = await iconOnRoblox(game);
      if (!onRoblox) throw new Error('The game has no icon on Roblox.');
      const plan = eventIconOn(planOf(id)); // read again: Roblox took a while
      plan.primary = { ...onRoblox, by: who.name };
      plan.applied = { asset: onRoblox.asset, at: now() };
      savePlan(id, plan);
      log(`${id}: ${who.name} made the icon on Roblox the primary one (asset ${onRoblox.asset})`);
      onChange?.();
      makeOverlays();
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

  // body: { on, minutes: [before the event] }: the countdown overlay on or off, and its times. Turning it on again
  // also tries the pictures Roblox rejected again.
  async function setOverlay(id, body, who) {
    const game = gameOf(id);
    if (!game) throw new Error('Unknown game.');
    if (typeof body?.on !== 'boolean') throw new Error('Say whether the overlay is on: true or false.');
    if (body.on && !client) throw new Error('Set ROBLOX_CREATOR_COOKIE in collector/.env first.');
    const kept = planOf(id);
    const minutes = body.minutes === undefined ? kept.overlay?.minutes || DEFAULTS : cleanTimes(body.minutes);
    const onRoblox = body.on && !kept.primary?.asset ? await iconOnRoblox(game) : null;
    const plan = planOf(id);
    if (body.on && !plan.primary?.asset) {
      if (!onRoblox) throw new Error('The game has no icon on Roblox to put the countdown on. Upload a primary icon first.');
      plan.primary = onRoblox;
      plan.applied ??= { asset: onRoblox.asset, at: now() }; // it's on already
    }
    const made = plan.overlay?.made || [];
    plan.overlay = { on: body.on, minutes, by: who.name, at: now(), error: null, made: body.on && !plan.overlay?.on ? made.filter((item) => item.moderation !== 'Rejected') : made };
    savePlan(id, plan);
    drawFailedAt.delete(id);
    log(`${id}: ${who.name} ${body.on ? `turned the countdown overlay on (${minutes.map(overlayName).join(', ')})` : 'turned the countdown overlay off'}`);
    onChange?.();
    tick();
    makeOverlays();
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
    view, addIcon, editIcon, setPrimary, setOverlay, removeIcon, refresh,
    _internal: { tick, refreshEvents, refreshModeration, switchIcons, followRoblox, makeOverlays },
  };
}
