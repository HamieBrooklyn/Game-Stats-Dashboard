// The countdown overlay: its look (site/assets/overlay.js), the pictures (src/overlay.js) and when they go on (src/icons.js)
import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { DEFAULTS, MAX_MINUTES, NOW, PRESETS, SIDE, VERSION, overlayPath, overlayName, overlaySvg, overlayText } from '../../site/assets/overlay.js';
import { coverage, decodePng, drawOverlay, encodePng } from '../src/overlay.js';
import { createIcons, desiredIcon, timeline } from '../src/icons.js';

const H = 3600;
const party = { id: 'e1', title: 'Party', start: 100 * H, end: 110 * H };
const primary = { asset: '1', moderation: 'Approved', from: 'roblox' };
const made = (minutes, extra = {}) => ({ base: '1', minutes, version: VERSION, asset: `5${minutes}`, moderation: 'Approved', ...extra });

test('the time left, in the words that go on the icon', () => {
  assert.deepEqual([1, 15, 60, 90, 120, 1440, 2160, 2880, 43200].map(overlayText), ['1 MIN', '15 MINS', '1 HOUR', '90 MINS', '2 HOURS', '24 HOURS', '36 HOURS', '2 DAYS', '30 DAYS']);
  for (const minutes of [...PRESETS, ...DEFAULTS, 46, 789, MAX_MINUTES]) assert.doesNotMatch(overlayPath(minutes), /NaN|undefined/);
  assert.deepEqual([overlayText(NOW), overlayName(NOW)], ['NOW', 'Now']);
  assert.match(decodeURIComponent(overlaySvg(60)), /^data:image\/svg\+xml,<svg /);
});

test('PNGs: every row filter and kind Roblox may send is read, others are refused', async () => {
  const rgb = new Uint8Array(4 * 3 * 3).map((_, i) => (i * 37) % 256);
  assert.deepEqual((await decodePng(await encodePng(4, 3, rgb))).rgb, rgb);
  const png = (kind, width, rows, depth = 8) => {
    const chunk = (type, data) => {
      const length = Buffer.alloc(4);
      length.writeUInt32BE(data.length);
      return Buffer.concat([length, Buffer.from(type), data, Buffer.alloc(4)]);
    };
    const head = Buffer.alloc(13);
    head.writeUInt32BE(width, 0);
    head.writeUInt32BE(rows.length, 4);
    head.set([depth, kind], 8);
    return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(Buffer.from(rows.flat()))), chunk('IEND', Buffer.alloc(0))]);
  };
  // grey, one row for each filter: none, left, up, average, Paeth
  const grey = await decodePng(png(0, 2, [[0, 10, 20], [1, 5, 5], [2, 1, 1], [3, 4, 4], [4, 1, 2]]));
  assert.deepEqual([...grey.rgb].filter((_, i) => i % 3 === 0), [10, 20, 5, 10, 6, 11, 7, 13, 8, 15]);
  assert.deepEqual([...(await decodePng(png(6, 1, [[0, 200, 100, 50, 51]]))).rgb], [40, 20, 10], 'see-through goes on black');
  await assert.rejects(decodePng(png(3, 1, [[0, 0]])), /can't be read/);
  await assert.rejects(decodePng(Buffer.from('not a picture, but long enough to look at')), /isn't a PNG/);
  await assert.rejects(decodePng(png(2, 9, [[0, 1, 2, 3]])), /cut off/);
});

test('the picture: the icon darkened, the hourglass and the text white, without holes', async () => {
  const out = await decodePng(await drawOverlay({ width: 2, height: 2, rgb: new Uint8Array(12).fill(200) }, 1440));
  assert.deepEqual([out.width, out.height], [SIDE, SIDE]);
  const at = (x, y) => out.rgb[(y * SIDE + x) * 3];
  assert.equal(at(3, 3), 84);
  for (const [x, y] of [[256, 60], [182, 66], [330, 72], [182, 302], [256, 187], [256, 290], [256, 150]]) assert.equal(at(x, y), 255, `${x},${y}`);
  assert.equal(at(256, 100), 84, 'the empty part of the glass');
  // the text is there, inside the icon's round corners
  const mask = coverage(overlayPath(1440));
  let left = SIDE, right = 0;
  for (let y = 350; y < 460; y++) for (let x = 0; x < SIDE; x++) if (mask[y * SIDE + x] > 0.5) [left, right] = [Math.min(left, x), Math.max(right, x)];
  assert.ok(left > 30 && right < SIDE - 30 && right - left > 380, `${left}-${right}`);
});

test('"NOW": no hourglass, big, and right in the middle', () => {
  const mask = coverage(overlayPath(NOW));
  let left = SIDE, right = 0, top = SIDE, bottom = 0;
  for (let y = 0; y < SIDE; y++) for (let x = 0; x < SIDE; x++) if (mask[y * SIDE + x] > 0.5) [left, right, top, bottom] = [Math.min(left, x), Math.max(right, x), Math.min(top, y), Math.max(bottom, y)];
  assert.ok(right - left > 420 && bottom - top > 140 && bottom - top < 170, `${left}-${right}, ${top}-${bottom}`);
  assert.ok(Math.abs(left + right + 1 - SIDE) < 10 && Math.abs(top + bottom + 1 - SIDE) < 4, `${left}-${right}, ${top}-${bottom}`);
});

test('each time is on until the next one; one that is not approved leaves its turn to the primary icon', () => {
  const plan = { primary, icons: [], overlay: { on: true, minutes: [1440, 720, 60], made: [made(1440), made(720), made(60)] } };
  const steps = () => timeline(plan, [party], 0, 150 * H).map((step) => [step.at / H, step.asset]);
  assert.deepEqual(steps(), [[0, '1'], [76, '51440'], [88, '5720'], [99, '560'], [100, '1']]);
  assert.equal(desiredIcon(plan, [party], 99.5 * H).label, '1 hour left (Party)');
  plan.overlay.made[1].moderation = 'Reviewing';
  assert.deepEqual(steps(), [[0, '1'], [76, '51440'], [88, '1'], [99, '560'], [100, '1']], '"24 hours" is never on at 12 hours');
  plan.overlay.made[1] = made(720, { base: '0' });
  assert.equal(desiredIcon(plan, [party], 90 * H).asset, '1', 'one made from an earlier primary icon is not used');
  plan.overlay.made.push(made(NOW));
  assert.deepEqual(steps().slice(-3), [[99, '560'], [100, '50'], [110, '1']], '"NOW" for the whole event, then the primary icon');
  assert.equal(desiredIcon(plan, [party], 105 * H).label, 'Now (Party)');
  plan.overlay.on = false;
  assert.deepEqual(steps(), [[0, '1']]);
});

test('your own icon for the same time wins over the overlay; the overlay goes on around it', () => {
  const own = { id: 'own', name: 'Own', asset: '9', moderation: 'Approved', hours: 12, target: { kind: 'all' } };
  const live = { ...own, id: 'live', asset: '8', hours: 0 };
  const plan = { primary, icons: [own, live], overlay: { on: true, minutes: [1440, 720, 60], made: [made(1440), made(720), made(60), made(NOW)] } };
  assert.deepEqual(timeline(plan, [party], 0, 150 * H).map((step) => [step.at / H, step.asset]), [[0, '1'], [76, '51440'], [88, '9'], [99, '560'], [100, '8'], [110, '1']]);
});

async function setup() {
  const kept = new Map();
  const state = { clock: 50 * H, roblox: '1', uploads: [], set: [], verdict: 'Approved', fail: null, during: null, picture: 'Completed', icon: await encodePng(2, 2, new Uint8Array(12).fill(90)) };
  const db = { promo: (game, key) => (kept.has(`${game}:${key}`) ? { value: structuredClone(kept.get(`${game}:${key}`)) } : null), putPromo: (game, key, value) => kept.set(`${game}:${key}`, structuredClone(value)) };
  let next = 700;
  const client = {
    events: async () => [party],
    upload: async (creator, name, file) => {
      if (state.fail) throw new Error(state.fail);
      state.uploads.push([name, (await decodePng(file.buffer)).width]);
      return { asset: String(next++), moderation: state.verdict, open: true };
    },
    moderation: async () => {
      await state.during?.();
      return 'Approved';
    },
    icon: async () => state.roblox,
    setIcon: async (place, asset) => {
      if (asset === state.foreign) throw new Error(`Roblox: Icon asset ID ${asset} must be owned by the same creator as the parent asset.`);
      state.set.push(asset);
      state.roblox = asset;
    },
  };
  const fetchJson = async (url) => (url.includes('games.roblox.com') ? { data: [{ rootPlaceId: 42, creator: { type: 'Group', id: 5 } }] } : { data: [{ state: state.picture, imageUrl: 'https://tr.rbxcdn.com/p' }] });
  const icons = createIcons({ games: [{ id: 'g', name: 'G', universeId: 1 }], db, log: () => {}, client, fetchJson, fetchImage: async () => state.icon, now: () => state.clock });
  return { icons, state, who: { name: 'Tester' } };
}

test('off by default; turned on it uploads each time once, counts down, and gives the icon back', async () => {
  const { icons, state, who } = await setup();
  await icons._internal.tick();
  await icons._internal.makeOverlays();
  assert.deepEqual([state.uploads, state.set], [[], []]);
  assert.equal(icons.view('g').overlay.on, false);
  assert.deepEqual(icons.view('g').overlay.minutes, DEFAULTS);

  const view = await icons.setOverlay('g', { on: true, minutes: [5, 60, 60, 1440] }, who);
  assert.deepEqual([view.overlay.on, view.overlay.minutes, view.primary.asset, view.applied.asset], [true, [1440, 60, 5], '1', '1']);
  await icons._internal.makeOverlays();
  assert.deepEqual(state.uploads, [['24 hours left icon', 512], ['1 hour left icon', 512], ['5 mins left icon', 512], ['Now icon', 512]]);
  assert.deepEqual(state.set, [], 'the icon it already has is not put on again');
  for (const at of [76 * H, 99 * H, party.start - 300, party.start, party.end]) {
    state.clock = at;
    await icons._internal.switchIcons();
  }
  assert.deepEqual(state.set, ['700', '701', '702', '703', '1']);
  await icons._internal.makeOverlays();
  assert.equal(state.uploads.length, 4, 'nothing is uploaded twice');

  // off in the middle of a countdown: the primary comes back, and the pictures are there for the next time
  state.clock = 80 * H;
  await icons._internal.switchIcons();
  await icons.setOverlay('g', { on: false }, who);
  await icons._internal.switchIcons();
  assert.equal(state.roblox, '1');
  await icons.setOverlay('g', { on: true }, who);
  await icons._internal.makeOverlays();
  assert.equal(state.uploads.length, 4);

  await assert.rejects(icons.setOverlay('g', { on: true, minutes: [] }, who), /at least one/);
  await assert.rejects(icons.setOverlay('g', { on: true, minutes: [0] }, who), /1 minute to 30 days/);
  await assert.rejects(icons.setOverlay('g', { on: true, minutes: [2.5] }, who), /1 minute to 30 days/);
  await assert.rejects(icons.setOverlay('g', { on: true, minutes: Array.from({ length: 21 }, (_, i) => i + 1) }, who), /20 times/);
  await assert.rejects(icons.setOverlay('g', {}, who), /true or false/);
});

test('an icon changed by hand on Roblox becomes the primary one and gets its own overlays', async () => {
  const { icons, state, who } = await setup();
  await icons._internal.refreshEvents();
  await icons.setOverlay('g', { on: true, minutes: [60] }, who);
  await icons._internal.makeOverlays();
  state.roblox = '55';
  await icons._internal.followRoblox();
  assert.equal(icons.view('g').primary.asset, '1', 'not right after a switch');
  state.clock += 700;
  await icons._internal.followRoblox();
  assert.equal(icons.view('g').primary.asset, '55');
  await icons._internal.makeOverlays();
  assert.equal(state.uploads.length, 4);
  assert.deepEqual(icons.view('g').overlay.made.map((item) => [item.asset, item.current]), [['703', true], ['702', true], ['701', false], ['700', false]]);
  // while a countdown is on, what Roblox shows is ours: never the primary
  state.clock = 99.5 * H;
  await icons._internal.switchIcons();
  state.clock += 700;
  await icons._internal.followRoblox();
  assert.equal(icons.view('g').primary.asset, '55');
});

test('a failed upload is said and tried again later; nothing added meanwhile is lost to a moderation check', async () => {
  const { icons, state, who } = await setup();
  state.fail = 'Roblox answered 429: slow down';
  await icons.setOverlay('g', { on: true, minutes: [60, 5] }, who);
  await icons._internal.makeOverlays();
  assert.match(icons.view('g').overlay.error, /429/);
  state.fail = null;
  state.verdict = 'Reviewing';
  await icons._internal.makeOverlays();
  assert.equal(state.uploads.length, 0, 'waits first');
  state.clock += 601;
  await icons._internal.makeOverlays();
  assert.equal(state.uploads.length, 3);
  assert.equal(icons.view('g').overlay.error, null);
  // the times change while Roblox is asked about the pictures
  state.during = async () => {
    state.during = null;
    await icons.setOverlay('g', { on: true, minutes: [60, 5, 30] }, who);
    await icons._internal.makeOverlays();
  };
  await icons._internal.refreshModeration();
  const { overlay } = icons.view('g');
  assert.deepEqual(overlay.minutes, [60, 30, 5]);
  assert.deepEqual(overlay.made.map((item) => [item.minutes, item.moderation]), [[30, 'Reviewing'], [NOW, 'Approved'], [5, 'Approved'], [60, 'Approved']]);
});

test('a primary icon of another creator, which Roblox won\'t put back: a copy of it goes on, and the overlays stay', async () => {
  const { icons, state, who } = await setup();
  state.foreign = '1';
  await icons._internal.refreshEvents();
  await icons.setOverlay('g', { on: true, minutes: [60] }, who);
  await icons._internal.makeOverlays();
  for (const at of [party.start, party.end]) {
    state.clock = at;
    await icons._internal.switchIcons();
  }
  assert.deepEqual([state.set, state.uploads.length, state.uploads.at(-1)[0]], [['701'], 3, 'Primary icon']);
  await icons._internal.switchIcons();
  assert.deepEqual([state.roblox, icons.view('g').primary.asset, icons.view('g').primary.from], ['702', '702', 'roblox']);
  await icons._internal.makeOverlays();
  assert.equal(state.uploads.length, 3, 'the overlays are not made again');
  assert.ok(icons.view('g').overlay.made.every((item) => item.current));
  assert.ok(icons.view('g').history.every((entry) => entry.ok));

  // the copy can't be made: it's said, and tried again later
  state.foreign = '702';
  state.clock = 99.5 * H;
  await icons._internal.switchIcons();
  assert.equal(state.roblox, '700');
  state.fail = 'Roblox answered 429: slow down';
  state.clock = party.end;
  await icons._internal.switchIcons();
  assert.match(icons.view('g').history[0].error, /same creator/);
  state.fail = null;
  for (const wait of [301, 60]) {
    state.clock += wait;
    await icons._internal.switchIcons();
  }
  assert.deepEqual([state.roblox, icons.view('g').primary.asset], ['703', '703']);
});

test("Roblox's placeholder for a picture it isn't done with is never drawn on; the real one is, a minute later", async () => {
  const { icons, state, who } = await setup();
  state.picture = 'Pending';
  await icons.setOverlay('g', { on: true, minutes: [60] }, who);
  await icons._internal.makeOverlays();
  assert.deepEqual(state.uploads, []);
  assert.match(icons.view('g').overlay.error, /no picture/);
  assert.equal(icons.view('g').primary.preview, null);
  state.picture = 'Completed';
  state.clock += 60;
  await icons._internal.makeOverlays();
  assert.equal(state.uploads.length, 2);
  assert.equal(icons.view('g').overlay.error, null);
});
