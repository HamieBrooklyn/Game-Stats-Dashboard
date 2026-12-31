import test from 'node:test';
import assert from 'node:assert/strict';
import { desiredIcon, timeline, parseEvents, imageSize, cleanImage, createCreatorClient, createIcons } from '../src/icons.js';

const H = 3600;
const primary = { asset: '1', moderation: 'Approved', from: 'roblox' };
const icon = (id, hours, target, extra = {}) => ({ id, name: id, asset: `9${id.length}${hours}`, moderation: 'Approved', hours, target, ...extra });
const frost = { id: 'e1', title: 'Frost Week', start: 100 * H, end: 110 * H };
const mystery = { id: 'e2', title: '???', start: 200 * H, end: 201 * H };

test('a countdown ends at the event start even without a live icon', () => {
  const plan = { primary, icons: [icon('teaser', 24, { kind: 'all' })] };
  assert.equal(desiredIcon(plan, [frost], 75 * H).label, 'Primary icon');
  assert.equal(desiredIcon(plan, [frost], 76 * H).icon, 'teaser');
  assert.equal(desiredIcon(plan, [frost], frost.start - 1).icon, 'teaser');
  assert.equal(desiredIcon(plan, [frost], frost.start).asset, primary.asset);
  assert.equal(desiredIcon(plan, [frost], 109.9 * H).asset, primary.asset);
  assert.equal(desiredIcon(plan, [frost], 110 * H).label, 'Primary icon');
});

test('a live icon works without a countdown and follows the event end time', () => {
  const plan = { primary, icons: [icon('live', 0, { kind: 'event', value: frost.id })] };
  assert.equal(desiredIcon(plan, [frost], frost.start - 1).asset, primary.asset);
  assert.equal(desiredIcon(plan, [frost], frost.start).icon, 'live');
  const extended = { ...frost, end: frost.end + 600 };
  assert.equal(desiredIcon(plan, [extended], frost.end).icon, 'live');
  assert.equal(desiredIcon(plan, [extended], extended.end).asset, primary.asset);
});

test('several icons for one event: the one closest to the start wins; specific targets beat general ones', () => {
  const plan = { primary, icons: [icon('day', 24, { kind: 'all' }), icon('soon', 2, { kind: 'title', value: 'Frost Week' }), icon('live', 0, { kind: 'event', value: 'e1' }), icon('other', 0, { kind: 'title', value: '???' })] };
  assert.equal(desiredIcon(plan, [frost, mystery], 90 * H).icon, 'day');
  assert.equal(desiredIcon(plan, [frost, mystery], 99 * H).icon, 'soon');
  assert.equal(desiredIcon(plan, [frost, mystery], 100 * H).icon, 'live');
  assert.equal(desiredIcon(plan, [frost, mystery], 200 * H).icon, 'other');
  const tie = { primary, icons: [icon('a', 2, { kind: 'all' }), icon('b', 2, { kind: 'event', value: 'e1' })] };
  assert.equal(desiredIcon(tie, [frost], 99 * H).icon, 'b');
});

test('a during icon with its own time goes off mid-event, or stays on after the event', () => {
  const live = (until) => icon('live', 0, { kind: 'all' }, { until });
  // 2 hours from the start of a 10 hour event: the countdown before it doesn't come back
  const short = { primary, icons: [icon('soon', 2, { kind: 'all' }), live({ from: 'start', seconds: 2 * H })] };
  assert.equal(desiredIcon(short, [frost], 99 * H).icon, 'soon');
  assert.equal(desiredIcon(short, [frost], 100 * H).icon, 'live');
  assert.equal(desiredIcon(short, [frost], 102 * H - 1).icon, 'live');
  assert.equal(desiredIcon(short, [frost], 102 * H).label, 'Primary icon');
  assert.equal(desiredIcon(short, [frost], 109 * H).label, 'Primary icon');
  // counted from the start it can outlast a short event too
  assert.equal(desiredIcon(short, [mystery], 201.5 * H).icon, 'live');
  assert.equal(desiredIcon(short, [mystery], 202 * H).label, 'Primary icon');
  // 3 hours after the event's end
  const after = { primary, icons: [icon('soon', 2, { kind: 'all' }), live({ from: 'end', seconds: 3 * H })] };
  assert.equal(desiredIcon(after, [frost], 105 * H).icon, 'live');
  assert.equal(desiredIcon(after, [frost], 110 * H).icon, 'live');
  assert.equal(desiredIcon(after, [frost], 113 * H - 1).icon, 'live');
  assert.equal(desiredIcon(after, [frost], 113 * H).label, 'Primary icon');
  // `until` only counts on a during icon
  const countdown = { primary, icons: [icon('soon', 2, { kind: 'all' }, { until: { from: 'end', seconds: 3 * H } })] };
  assert.equal(desiredIcon(countdown, [frost], frost.start).label, 'Primary icon');
  assert.deepEqual(timeline(short, [frost], 0, 150 * H).map((step) => [step.at / H, step.icon || 'primary']), [[0, 'primary'], [98, 'soon'], [100, 'live'], [102, 'primary']]);
  assert.deepEqual(timeline(after, [frost], 0, 150 * H).map((step) => [step.at / H, step.icon || 'primary']), [[0, 'primary'], [98, 'soon'], [100, 'live'], [113, 'primary']]);
});

test('during icons of one event follow each other, and an icon kept on after an event gives way to a live one', () => {
  // an opening icon for the first hour, then the one for the rest of the event (whatever their order)
  const opening = icon('opening', 0, { kind: 'all' }, { until: { from: 'start', seconds: H } });
  const rest = icon('rest', 0, { kind: 'all' });
  for (const icons of [[opening, rest], [rest, opening]]) {
    const steps = timeline({ primary, icons }, [frost], 0, 150 * H);
    assert.deepEqual(steps.map((step) => [step.at / H, step.icon || 'primary']), [[0, 'primary'], [100, 'opening'], [101, 'rest'], [110, 'primary']]);
  }
  // kept on for 5 hours after Frost Week, with the next event 2 hours after it: its countdown expires
  // without interrupting the extended icon, but a live icon takes priority
  const next = { id: 'e3', title: 'Thaw', start: 112 * H, end: 120 * H };
  const kept = { primary, icons: [icon('frost', 0, { kind: 'event', value: 'e1' }, { until: { from: 'end', seconds: 5 * H } }), icon('thaw soon', 24, { kind: 'event', value: 'e3' })] };
  assert.deepEqual(timeline(kept, [frost, next], 0, 150 * H).map((step) => [step.at / H, step.icon || 'primary']), [[0, 'primary'], [88, 'thaw soon'], [100, 'frost'], [115, 'primary']]);
  kept.icons[1] = icon('thaw soon', 1, { kind: 'event', value: 'e3' });
  kept.icons.push(icon('thaw', 0, { kind: 'event', value: 'e3' }, { until: { from: 'start', seconds: H } }));
  assert.deepEqual(timeline(kept, [frost, next], 0, 150 * H).map((step) => [step.at / H, step.icon || 'primary']), [[0, 'primary'], [100, 'frost'], [112, 'thaw'], [113, 'frost'], [115, 'primary']]);
});

test('icons Roblox has not approved are skipped, and so is a primary still in review', () => {
  const plan = { primary, icons: [icon('new', 24, { kind: 'all' }, { moderation: 'Reviewing' }), icon('old', 48, { kind: 'all' })] };
  assert.equal(desiredIcon(plan, [frost], 99 * H).icon, 'old');
  assert.equal(desiredIcon({ primary: { asset: '5', moderation: 'Reviewing' }, icons: [] }, [], 0), null);
});

test('the timeline lists every switch in order', () => {
  const plan = { primary, icons: [icon('day', 24, { kind: 'all' }), icon('soon', 2, { kind: 'all' })] };
  const steps = timeline(plan, [frost, mystery], 0, 300 * H);
  assert.deepEqual(steps.map((step) => [step.at / H, step.icon || 'primary']), [[0, 'primary'], [76, 'day'], [98, 'soon'], [100, 'primary'], [176, 'day'], [198, 'soon'], [200, 'primary']]);
});

test('parseEvents reads Roblox v3 game events', () => {
  const list = parseEvents({ gameEvents: [{ id: '8877405543680049733', title: '???', startTime: '2026-12-05T20:00:18.574+00:00', endTime: '2026-12-05T21:00:18.574+00:00', visibility: 'public' }, { id: 'bad', startTime: 'x' }] });
  assert.deepEqual(list, [{ id: '8877405543680049733', title: '???', start: Date.parse('2026-12-05T20:00:18Z') / 1000, end: Date.parse('2026-12-05T21:00:18Z') / 1000, visibility: 'public' }]);
});

const png = (width, height) => {
  const buffer = Buffer.alloc(33);
  buffer.writeUInt32BE(0x89504e47, 0);
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
};
const preview = 'data:image/png;base64,iVBORw0KGgo=';

test('images: PNG and JPEG sizes, square and big enough', () => {
  assert.deepEqual(imageSize(png(512, 512)), { type: 'image/png', width: 512, height: 512 });
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0, 0, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0x00, 0x02, 0x00, 0, 0, 0]);
  assert.deepEqual(imageSize(jpeg), { type: 'image/jpeg', width: 512, height: 256 });
  assert.equal(cleanImage({ image: png(512, 512).toString('base64'), preview }).type, 'image/png');
  assert.throws(() => cleanImage({ image: png(512, 300).toString('base64'), preview }), /square/);
  assert.throws(() => cleanImage({ image: png(64, 64).toString('base64'), preview }), /too small/);
  assert.throws(() => cleanImage({ image: Buffer.from('hello').toString('base64'), preview }), /PNG or JPEG/);
  assert.throws(() => cleanImage({ image: png(512, 512).toString('base64'), preview: 'javascript:1' }), /preview/);
});

test('the client gets a CSRF token, uploads to the group and sets the icon', async () => {
  const calls = [];
  let opened = true;
  const reply = (status, body, headers = {}) => ({ status, ok: status < 300, headers: { get: (name) => headers[name] ?? null }, text: async () => JSON.stringify(body) });
  const fetchImpl = async (url, options) => {
    calls.push({ url, method: options.method, csrf: options.headers['X-CSRF-TOKEN'], body: options.body });
    if (options.method !== 'GET' && !options.headers['X-CSRF-TOKEN']) return reply(403, {}, { 'x-csrf-token': 'tok' });
    if (url.endsWith('/assets/user-auth/v1/assets')) return reply(200, { path: 'operations/op1', done: false });
    if (url.endsWith('/operations/op1')) return reply(200, { path: 'operations/op1', done: true, response: { assetId: '777', moderationResult: { moderationState: 'Reviewing' } } });
    if (url.includes('updateMask=icon')) {
      if (!opened) return reply(200, { path: 'operations/op3', done: false });
      return reply(200, { path: 'operations/op2', done: true, response: {} });
    }
    if (url.endsWith('/operations/op3')) return reply(200, { done: true, metadata: { errors: [{ error: { code: 'InvalidArgument', message: 'Icon asset ID 778 must be open use.' } }] }, error: { message: 'Error occured during operation, check metadata for specifics.' } });
    if (url.endsWith('/asset-permissions-api/v1/assets/permissions')) {
      const asked = JSON.parse(options.body);
      if (asked.requests[0].assetId === 778) opened = true;
      return reply(200, { successAssetIds: asked.requests.map((item) => item.assetId), errors: [] });
    }
    return reply(404, { errors: [{ message: 'nope' }] });
  };
  const client = createCreatorClient('cookie', { base: 'https://x', fetchImpl, wait: async () => {} });
  assert.deepEqual(await client.upload({ groupId: 5 }, 'Frost icon', { buffer: png(512, 512), type: 'image/png' }), { asset: '777', moderation: 'Reviewing', open: true });
  const grant = calls.find((call) => call.url.endsWith('/permissions') && call.csrf === 'tok');
  assert.deepEqual(JSON.parse(grant.body), { subjectType: 'All', subjectId: '', action: 'Use', requests: [{ assetId: 777 }] });
  const upload = calls.find((call) => call.csrf === 'tok' && call.url.endsWith('/assets'));
  assert.equal(JSON.parse(upload.body.get('request')).creationContext.creator.groupId, '5');
  assert.equal(upload.body.get('fileContent').type, 'image/png');
  await client.setIcon(42, '777');
  const patch = calls.find((call) => call.url.includes('updateMask=icon') && call.csrf === 'tok');
  assert.deepEqual(JSON.parse(patch.body.get('request')), { assetId: '42', icon: 'assets/777' });
  // an image that isn't Open Use yet: made Open Use, then put on again
  opened = false;
  await client.setIcon(42, '778');
  assert.equal(opened, true);
  assert.equal(calls.filter((call) => call.url.includes('updateMask=icon') && JSON.parse(call.body.get('request')).icon === 'assets/778').length, 2);
  await assert.rejects(client.icon(1), /404: nope/);
});

test('minute countdowns lead into the live icon and restore the primary at the event end', async () => {
  const kept = new Map();
  const db = {
    promo: (game, key) => ({ value: structuredClone(kept.get(key)) }),
    putPromo: (game, key, value) => kept.set(key, structuredClone(value)),
  };
  let clock = frost.start - 901;
  let next = 700;
  const switches = [];
  const client = {
    events: async () => [frost],
    icon: async () => '1',
    upload: async () => ({ asset: String(next++), moderation: 'Approved', open: true }),
    setIcon: async (place, asset) => switches.push([clock, asset]),
  };
  const fetchJson = async () => ({ data: [{ rootPlaceId: 42, creator: { type: 'Group', id: 5 } }] });
  const icons = createIcons({ games: [{ id: 'g', universeId: 1 }], db, log: () => {}, client, fetchJson, now: () => clock });
  const who = { name: 'Tester' };
  const target = { kind: 'event', value: frost.id };
  const add = (name, minutes) => icons.addIcon('g', { name, hours: minutes / 60, target, image: png(512, 512).toString('base64'), preview }, who);
  await icons.refresh('g');
  await add('Teaser', 15);
  const soon = await add('Soon', 5);
  assert.equal(soon.icons[1].hours, 5 / 60);
  const view = await add('Live', 0);
  const expected = [[frost.start - 900, '700'], [frost.start - 300, '701'], [frost.start, '702'], [frost.end, '1']];
  assert.deepEqual(view.steps.map(({ at, asset }) => [at, asset]), expected);
  assert.equal(view.now.asset, '1');
  for (const [at, asset] of expected) {
    clock = at - 1;
    assert.notEqual(icons.view('g').now.asset, asset);
    clock = at;
    await icons._internal.tick();
    assert.equal(icons.view('g').now.asset, asset);
  }
  assert.deepEqual(switches, expected);
});

test('deleting the live icon mid-event restores the primary without replaying the five-minute countdown', async () => {
  const now = frost.start + 60;
  const soon = icon('5-mins', 5 / 60, { kind: 'all' }, { asset: '701' });
  const live = icon('now', 0, { kind: 'event', value: frost.id });
  const kept = {
    iconEvents: { list: [frost, mystery], at: now },
    iconPlan: { primary, icons: [soon, live], applied: { asset: live.asset, at: frost.start } },
  };
  const db = {
    promo: (game, key) => ({ value: structuredClone(kept[key]) }),
    putPromo: (game, key, value) => { kept[key] = structuredClone(value); },
  };
  const switches = [];
  const client = { setIcon: async (place, asset) => switches.push(asset) };
  const fetchJson = async () => ({ data: [{ rootPlaceId: 42, creator: { type: 'Group', id: 5 } }] });
  const icons = createIcons({ games: [{ id: 'g', universeId: 1 }], db, log: () => {}, client, fetchJson, now: () => now });
  assert.equal(icons.view('g').now.icon, live.id);
  const view = icons.removeIcon('g', live.id, { name: 'Tester' });
  assert.equal(view.now.asset, primary.asset);
  assert.deepEqual(view.steps.map(({ at, asset }) => [at, asset]), [[mystery.start - 300, soon.asset], [mystery.start, primary.asset]]);
  await new Promise(setImmediate); // let the switch started by removeIcon finish
  assert.deepEqual(switches, [primary.asset]);
});

test('the scheduler keeps the icon on Roblox as primary, switches at the right times and retries after a failure', async () => {
  const kept = new Map();
  const db = { promo: (game, key) => (kept.has(`${game}:${key}`) ? { value: structuredClone(kept.get(`${game}:${key}`)) } : null), putPromo: (game, key, value) => kept.set(`${game}:${key}`, structuredClone(value)) };
  let clock = 50 * H;
  let roblox = '1';
  let fail = false;
  const set = [];
  const client = {
    events: async () => [frost],
    upload: async () => ({ asset: '700', moderation: 'Reviewing' }),
    moderation: async () => 'Approved',
    icon: async () => roblox,
    setIcon: async (place, asset) => {
      if (fail) throw new Error('Roblox answered 500');
      set.push([place, asset]);
      roblox = asset;
    },
  };
  const fetchJson = async (url) => (url.includes('games.roblox.com') ? { data: [{ rootPlaceId: 42, creator: { type: 'Group', id: 5 } }] } : { data: [{ state: 'Completed', imageUrl: 'https://tr.rbxcdn.com/p' }] });
  const icons = createIcons({ games: [{ id: 'g', name: 'G', universeId: 1 }], db, log: () => {}, client, fetchJson, now: () => clock });
  await icons._internal.tick();
  assert.deepEqual(set, [], 'nothing scheduled: left alone');
  const view = await icons.addIcon('g', { name: 'Frost', hours: 24, target: { kind: 'title', value: 'Frost Week' }, image: png(512, 512).toString('base64'), preview }, { name: 'Tester' });
  assert.equal(view.primary.asset, '1');
  assert.equal(view.primary.preview, 'https://tr.rbxcdn.com/p');
  assert.equal(view.icons[0].waiting, true);
  clock = 80 * H; // inside the window, approved at the next moderation check
  await icons._internal.tick();
  assert.deepEqual(set.at(-1), [42, '700']);
  assert.equal(icons.view('g').history[0].label, 'Frost (Frost Week)');
  clock = 110 * H; // over: back to the primary, but Roblox fails once
  fail = true;
  await icons._internal.switchIcons();
  assert.equal(icons.view('g').history[0].ok, false);
  fail = false;
  clock += 60;
  await icons._internal.switchIcons();
  assert.deepEqual(set.at(-1), [42, '700'], 'waits before trying again');
  clock += 300;
  await icons._internal.switchIcons();
  assert.deepEqual(set.at(-1), [42, '1']);
  // deleting the last icon while it's on puts the primary back
  clock = 90 * H;
  await icons._internal.switchIcons();
  assert.deepEqual(set.at(-1), [42, '700']);
  icons.removeIcon('g', icons.view('g').icons[0].id, { name: 'Tester' });
  await icons._internal.switchIcons();
  assert.deepEqual(set.at(-1), [42, '1']);
  await assert.rejects(icons.addIcon('g', { name: 'x', hours: 1, target: { kind: 'event', value: 'nope' } }, { name: 'T' }), /isn't coming up on Roblox/);
});

test('editing an icon keeps its settings and picture; a new image waits for Roblox before replacing an approved one', async () => {
  const kept = new Map();
  const db = { promo: (game, key) => (kept.has(`${game}:${key}`) ? { value: structuredClone(kept.get(`${game}:${key}`)) } : null), putPromo: (game, key, value) => kept.set(`${game}:${key}`, structuredClone(value)) };
  const clock = 50 * H;
  let nextAsset = 700;
  let verdict = 'Approved';
  const reviewing = new Set();
  const client = {
    events: async () => [frost, { id: 'old', title: 'Old Week', start: 10 * H, end: 20 * H }],
    upload: async () => {
      const asset = String(nextAsset++);
      if (verdict !== 'Approved') reviewing.add(asset);
      return { asset, moderation: verdict };
    },
    moderation: async (asset) => (reviewing.has(asset) ? 'Reviewing' : 'Approved'),
    icon: async () => '1',
    setIcon: async () => {},
  };
  const fetchJson = async (url) => (url.includes('games.roblox.com') ? { data: [{ rootPlaceId: 42, creator: { type: 'Group', id: 5 } }] } : { data: [] });
  const icons = createIcons({ games: [{ id: 'g', name: 'G', universeId: 1 }], db, log: () => {}, client, fetchJson, now: () => clock });
  await icons.refresh('g');
  const image = png(512, 512).toString('base64');
  let view = await icons.addIcon('g', { name: 'Frost', hours: 24, target: { kind: 'event', value: 'e1' }, image, preview }, { name: 'A' });
  assert.deepEqual(view.titles, ['Frost Week', 'Old Week'], 'past events are read for their names');
  assert.deepEqual(view.past.map((event) => event.id), ['old']);
  const id = view.icons[0].id;
  // settings only: the picture stays
  view = await icons.editIcon('g', { id, name: 'Frost 2', hours: 12, target: { kind: 'title', value: 'Frost Week' } }, { name: 'B' });
  assert.deepEqual([view.icons[0].name, view.icons[0].hours, view.icons[0].target, view.icons[0].asset, view.icons[0].edited.by], ['Frost 2', 12, { kind: 'title', value: 'Frost Week' }, '700', 'B']);
  view = await icons.editIcon('g', { id, name: 'Soon', hours: 5 / 60, target: { kind: 'all' } }, { name: 'B' });
  assert.equal(view.steps[0].at, frost.start - 300, 'editing keeps the full five minutes');
  // a new image Roblox still reviews: the approved one stays on until then
  verdict = 'Reviewing';
  view = await icons.editIcon('g', { id, name: 'Frost 2', hours: 12, target: { kind: 'title', value: 'Frost Week' }, image, preview }, { name: 'B' });
  assert.equal(view.icons[0].asset, '700');
  assert.equal(view.icons[0].replacement.asset, '701');
  assert.equal(view.icons[0].waiting, false);
  reviewing.clear();
  await icons._internal.refreshModeration();
  view = icons.view('g');
  assert.equal(view.icons[0].asset, '701');
  assert.equal(view.icons[0].replacement, undefined);
  // how long a during icon stays on: saved, kept by an edit that doesn't say, dropped with null or a countdown
  const all = { kind: 'all' };
  view = await icons.editIcon('g', { id, name: 'Live', hours: 0, target: all, until: { from: 'end', seconds: 90 * 60 } }, { name: 'B' });
  assert.deepEqual(view.icons[0].until, { from: 'end', seconds: 5400 });
  assert.deepEqual(view.steps.map((step) => step.at), [frost.start, frost.end + 5400]);
  view = await icons.editIcon('g', { id, name: 'Live', hours: 0, target: all }, { name: 'B' });
  assert.deepEqual(view.icons[0].until, { from: 'end', seconds: 5400 });
  view = await icons.editIcon('g', { id, name: 'Live', hours: 0, target: all, until: { from: 'start', seconds: 600 } }, { name: 'B' });
  assert.deepEqual(view.steps.map((step) => step.at), [frost.start, frost.start + 600]);
  await assert.rejects(icons.editIcon('g', { id, name: 'Live', hours: 0, target: all, until: { from: 'start', seconds: 5 } }, { name: 'B' }), /1 minute to 30 days/);
  await assert.rejects(icons.editIcon('g', { id, name: 'Live', hours: 0, target: all, until: { from: 'middle', seconds: 600 } }, { name: 'B' }), /1 minute to 30 days/);
  view = await icons.editIcon('g', { id, name: 'Live', hours: 0, target: all, until: null }, { name: 'B' });
  assert.equal(view.icons[0].until, undefined);
  view = await icons.editIcon('g', { id, name: 'Soon', hours: 1, target: all, until: { from: 'end', seconds: 600 } }, { name: 'B' });
  assert.equal(view.icons[0].until, undefined);
  view = await icons.addIcon('g', { name: 'Opening', hours: 0, target: all, until: { from: 'start', seconds: 1800 }, image, preview }, { name: 'A' });
  assert.deepEqual(view.icons[1].until, { from: 'start', seconds: 1800 });
  icons.removeIcon('g', view.icons[1].id, { name: 'A' });
  await assert.rejects(icons.editIcon('g', { id, name: 'x', hours: 1, target: { kind: 'event', value: 'old' } }, { name: 'B' }), /isn't coming up/);
  await assert.rejects(icons.editIcon('g', { id: 'nope', name: 'x', hours: 1, target: { kind: 'all' } }, { name: 'B' }), /gone/);
});
