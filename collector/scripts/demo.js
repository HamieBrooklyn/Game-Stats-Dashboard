// Local demo: a fake Open Cloud with made-up stats for two games, the real collector against it, and the site
// served from site/. For trying the dashboard without a key or a Mac.
//   node scripts/demo.js   then open http://127.0.0.1:8091  (secret: demo-secret-demo-secret-1234)

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = path.resolve(ROOT, '..', 'site');
const AT = Math.floor(Date.now() / 1000);
let seed = 7;
const int = (a, b) => a + ((seed = (seed * 16807) % 2147483647) % (b - a + 1));

const ONBOARDING = ['Joined', 'LoadingScreenDone', 'IntroFinished', 'RollCar', 'ClaimCar', 'PlaceCar', 'CollectCash', 'TutorialComplete', 'DailyRewardClaimed', 'Roll5', 'AchievementsOpen', 'Roll10'];
// Made-up items, one for each kind of suggestion: a pop-up nobody wants, a starter pack that sells too easily, a
// price raise that paid (DoubleCash, 99 -> 149 two weeks ago), an offer nobody buys
const ITEMS = [
  { name: 'AutoRoll', price: () => 79, prompts: 1.4, rate: 0.0025, source: 'Popup' },
  { name: 'StarterPack', price: () => 49, prompts: 0.08, rate: 0.34, source: 'Shop' },
  { name: 'VIP', price: () => 199, prompts: 0.1, rate: 0.06, source: 'Shop' },
  { name: 'DoubleCash', price: (day) => (day < Math.floor(AT / 86400) - 14 ? 99 : 149), prompts: 0.12, rate: (day) => (day < Math.floor(AT / 86400) - 14 ? 0.1 : 0.088), source: 'Shop' },
  { name: 'Cash1000', price: () => 25, prompts: 0.2, rate: 0.12, source: 'Rebirth' },
  { name: 'MegaBundle', price: () => 999, prompts: 0.05, rate: 0, source: 'Shop' },
];
const noisy = (value) => Math.round(value * (0.75 + int(0, 50) / 100));

// Adds `count` purchases (and their prompts) of an item to a bucket
function addSale(c, item, day, count, prompts) {
  const price = item.price(day);
  c[`prompt#${item.name}`] = (c[`prompt#${item.name}`] || 0) + prompts;
  c[`prompt_src#${item.source}`] = (c[`prompt_src#${item.source}`] || 0) + prompts;
  if (!count) return;
  c[`purchases#${item.name}`] = (c[`purchases#${item.name}`] || 0) + count;
  c[`robux#${item.name}`] = (c[`robux#${item.name}`] || 0) + count * price;
  c[`purchase_src#${item.source}`] = (c[`purchase_src#${item.source}`] || 0) + count;
  c.purchases = (c.purchases || 0) + count;
  c.robux = (c.robux || 0) + count * price;
}

const labelOf = (id) => id.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Za-z])(\d)/g, '$1 $2').replace(/^(.)(.*)$/, (_, a, b) => a + b.toLowerCase());

function gameStore(scale) {
  const data = {};
  const hour = Math.floor(AT / 3600), day = Math.floor(AT / 86400);
  const bucket = (size, hourly, slot) => {
    const players = Math.round(size * scale);
    const c = {
      dau: players, hau: players, new_users: Math.round(players * 0.35), sessions: Math.round(players * 1.4), sessions_ended: Math.round(players * 1.3),
      session_sum: Math.round(players * 1.3 * int(500, 900)), playtime: Math.round(players * int(900, 1600)), payers: Math.round(players * 0.04),
      'fu#Shop:Opened': Math.round(players * 0.5), 'fu#Shop:ItemPrompted': Math.round(players * 0.2), 'fu#Shop:Purchased': Math.round(players * 0.03),
      'funnel#Shop:01:Opened': Math.round(players * 0.9), 'funnel#Shop:02:ItemPrompted': Math.round(players * 0.3), 'funnel#Shop:03:Purchased': Math.round(players * 0.04),
    };
    c[`${hourly ? 'hau' : 'dau'}_gap#new`] = c.new_users;
    c[`${hourly ? 'hau' : 'dau'}_gap#1`] = Math.round(players * 0.4);
    c[`${hourly ? 'hau' : 'dau'}_gap#old`] = players - c.new_users - Math.round(players * 0.4);
    const itemDay = hourly ? Math.floor(slot / 24) : slot;
    for (const item of ITEMS) {
      const prompts = noisy(players * item.prompts);
      const rate = typeof item.rate === 'function' ? item.rate(itemDay) : item.rate;
      addSale(c, item, itemDay, Math.round(prompts * rate * (0.8 + int(0, 40) / 100)), prompts);
    }
    c['robux|country=US'] = Math.round(c.robux * 0.6);
    c['robux|country=SE'] = c.robux - c['robux|country=US'];
    c.first_purchase = Math.round(players * 0.02);
    for (const [label, share] of [['<5m', 0.2], ['5-15m', 0.3], ['15-30m', 0.2], ['30-60m', 0.15], ['60-180m', 0.1], ['180-600m', 0.05]]) c[`first_purchase_min#${label}`] = Math.round(c.first_purchase * share);
    return { c, m: { ccu: Math.round(players / (hourly ? 3 : 12)) } };
  };
  for (let h = hour - 47; h <= hour; h++) {
    const local = ((h % 24) + 24) % 24;
    data[`H${h}_0`] = bucket(40 + 30 * Math.sin(((local - 8) / 24) * Math.PI * 2) + int(0, 12), true, h);
  }
  for (let d = day - 59; d <= day; d++) data[`D${d}_0`] = bucket(600 + (d - day) * 3 + int(0, 120), false, d);
  for (let d = day - 30; d <= day; d++) {
    const size = Math.round(int(150, 260) * scale);
    const counts = { size, d1: Math.round(size * 0.22), d7: Math.round(size * 0.07) };
    let reach = size;
    ONBOARDING.forEach((step, index) => {
      reach = Math.round(reach * (index === 2 ? 0.86 : index === 8 ? 0.8 : 0.95));
      counts[`f#Onboarding:${step}`] = reach;
      counts[`fpt#Onboarding:${step}`] = reach * (25 + index * 35);
      counts[`ffar#Onboarding:${step}`] = Math.round(reach * 0.04);
      counts[`fq1#Onboarding:${step}`] = Math.round(reach * (index === 2 ? 0.1 : 0.03));
    });
    data[`C${d}`] = counts;
  }
  const funnels = [
    { Id: 'Onboarding', Title: 'Onboarding', Kind: 'Once', Description: "A new player's first steps: loading, the intro, the tutorial, then the first rolls.", Steps: ONBOARDING },
    { Id: 'Comeback', Title: 'Coming back', Kind: 'Once', Description: 'How far new players come back.', Steps: ['Session2', 'Session3', 'Day2', 'Session5', 'Day3', 'Day7'] },
    { Id: 'Shop', Title: 'Shop', Kind: 'Repeat', Description: 'Every attempt is counted, and each player once a day at each step.', Steps: ['Opened', 'ItemPrompted', 'Purchased'] },
  ];
  data.FunnelDefs = { Version: 12, At: AT, Since: {}, Funnels: funnels.map((funnel) => ({ ...funnel, Steps: funnel.Steps.map((id) => ({ Id: id, Label: labelOf(id) })) })) };
  for (const funnel of funnels) for (const step of funnel.Steps) data.FunnelDefs.Since[`${funnel.Id}:${step}`] = AT - 9 * 86400;
  data.Journeys = Array.from({ length: 24 }, (_, index) => {
    const furthest = ONBOARDING[int(0, ONBOARDING.length - 1)];
    return { U: 1000 + index, N: `Player${1000 + index}`, T: AT - index * 900, L: int(40, 4000), P: ['PC', 'Mobile', 'Tablet', 'Console'][int(0, 3)], C: 'SE', S: int(1, 5), F: furthest, D: furthest === 'Roll10', E: [`Onboarding:${furthest}`], R: int(0, 3) === 0 ? 99 : 0 };
  });
  data.Markers = { Version: 12, List: [{ T: AT - 3 * 86400, Kind: 'Update', Text: 'Version 12' }] };
  return data;
}

const universes = { 101: gameStore(1), 102: gameStore(0.35), 109: gameStore(0.01) }; // 109: the first game's dev place
// The first game and its dev place have the admin panel's version 2: the AI page's levels
const command = (name, title, kind) => ({ name, title, kind, args: [] });
universes[101].contract = { version: '2.2.0', commands: [command('luck-set', 'Set luck', 'effect'), command('currency-give', 'Give currency', 'give'), command('announce', 'Announce', 'once')] };
universes[109].contract = { version: '2.3.0', commands: [...universes[101].contract.commands, command('car-spawn', 'Spawn a car', 'give')] };
// Roblox events: the first game's is on 2 of its 3 servers, the second's isn't published yet, the friend's can't be told
const EVENTS = {
  101: [['501', '🎄 Christmas Car Show', AT + 2 * 86400 + 4000, 3600, 'Three new cars under the tree'], ['502', '🎆 New Year Parade', AT + 8 * 86400, 7200, '']],
  102: [['503', 'The Golden Factory opens', AT + 5 * 3600, 3600, 'A new zone, live'], ['504', 'Cocoa Week', AT - 86400, 3 * 86400, '']],
  103: [['505', 'Floor 100', AT + 20 * 86400, 3600, '']],
};
const HAS = { 1010: 501, 1011: 501, 1020: 0 }; // server -> the event it has the code for
const sams = gameStore(0.6); // a friend's game: it isn't read, it sends its own (pushed.js)
const feedback = {
  Meta: { Count: 6 },
  Page_1: [
    { Id: 1, At: AT - 86400 * 2, Name: 'carbuilder', DisplayName: 'Car Builder', Text: 'Love the new mutations! Could we get a way to sort the inventory by rarity?', Sentiment: 'Positive', Tags: ['Suggestion'], Status: 'Resolved', ResolvedBy: 'Mrloadd', Device: { Platform: 'PC' } },
    { Id: 2, At: AT - 86400, Name: 'speedy_k', DisplayName: 'Speedy', Text: 'The tutorial arrow sometimes points at the wrong stand on mobile.', Sentiment: 'Negative', Tags: ['Bug', 'Mobile'], Status: 'Open', Device: { Platform: 'Mobile' } },
    { Id: 3, At: AT - 7200, Name: 'nova', DisplayName: 'Nova', Text: 'Car shows are so fun <3', Sentiment: 'Positive', Tags: [], Status: 'Open', Device: { Platform: 'Tablet' } },
    { Id: 4, At: AT - 3600, Name: 'rollmaster', DisplayName: 'Roll Master', Text: 'Rebirth costs feel too high after rebirth 5.', Sentiment: 'Neutral', Tags: ['Balance'], Status: 'Open', Device: { Platform: 'PC' } },
    { Id: 5, At: AT - 1800, Name: 'ghost', DisplayName: 'Ghost', Text: '<script>alert(1)</script> just testing', Sentiment: 'Neutral', Tags: [], Status: 'Open', Device: { Platform: 'PC' } },
    { Id: 6, At: AT - 600, Name: 'luna', DisplayName: 'Luna', Text: 'Please add a trading system!', Sentiment: 'Positive', Tags: ['Suggestion'], Status: 'Open', Device: { Platform: 'Console' } },
  ],
};

// Players keep buying while the demo runs: now and then a read of this hour's bucket finds a new sale
function liveSale(store) {
  if (Math.random() > 0.6) return;
  const now = Math.floor(Date.now() / 1000), day = Math.floor(now / 86400);
  const item = ITEMS[[0, 1, 1, 2, 3, 3, 4, 4][Math.floor(Math.random() * 8)]];
  for (const key of [`H${Math.floor(now / 3600)}_0`, `D${day}_0`]) {
    store[key] ??= { c: {}, m: {} };
    addSale(store[key].c, item, day, 1, 2);
  }
}

const fake = http.createServer((request, response) => {
  const url = new URL(request.url, 'http://x');
  const json = (status, body) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(body)); };
  const universe = Number(url.pathname.split('/')[4]); // /datastores/v1/universes/<id>/... or /cloud/v2/universes/<id>/...
  const store = universes[universe] || {};
  if (url.pathname.endsWith('/entries/entry')) {
    const source = url.searchParams.get('datastoreName') === 'Feedback_v1' ? feedback : store;
    const key = url.searchParams.get('entryKey');
    if (universe === 101 && key === `H${Math.floor(Date.now() / 3600000)}_0`) liveSale(store);
    return key in source ? json(200, source[key]) : json(404, {});
  }
  if (url.pathname.endsWith('/entries')) return json(200, { keys: Object.keys(store).filter((key) => key.startsWith(url.searchParams.get('prefix'))).map((key) => ({ key })) });
  // The start places' published versions
  if (url.pathname.startsWith('/assets/v1/assets/')) return json(200, { assetVersions: [{ path: 'assets/1/versions/13', createTime: new Date(AT * 1000).toISOString() }, { path: 'assets/1/versions/12', createTime: new Date((AT - 3 * 3600) * 1000).toISOString(), published: true }] });
  if (url.pathname.includes('/memory-store/')) {
    const count = universe === 101 ? 3 : 1;
    return json(200, { items: Array.from({ length: count }, (_, index) => ({ id: `s:${universe}${index}`, value: { Id: `${universe}${index}abcdef`, Players: int(4, 20), Names: [], Version: 12 - (index === 2 ? 1 : 0), ...(`${universe}${index}` in HAS ? { Events: HAS[`${universe}${index}`] ? [{ Id: '501', Start: EVENTS[101][0][2] }] : [] } : {}), Uptime: int(300, 40000), Fps: int(55, 60), Private: false, At: Math.floor(Date.now() / 1000) } })) });
  }
  return json(404, {});
});

// The demo's collector port (8090 unless DEMO_API_PORT is set, e.g. when the real collector runs on this Mac)
const API_PORT = process.env.DEMO_API_PORT || '8090';

const site = http.createServer((request, response) => {
  const url = new URL(request.url, 'http://x');
  if (url.pathname === '/config.js') {
    response.writeHead(200, { 'Content-Type': 'text/javascript' });
    return response.end(`window.STATS_API = 'http://127.0.0.1:${API_PORT}';`);
  }
  const file = path.join(SITE, ({ '/': 'index.html', '/privacy': 'privacy.html', '/terms': 'terms.html' })[url.pathname] || path.normalize(url.pathname));
  if (!file.startsWith(SITE) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { response.writeHead(404); return response.end(); }
  const types = { '.webp': 'image/webp', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.txt': 'text/plain', '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
  response.writeHead(200, { 'Content-Type': `${types[path.extname(file)] || 'application/octet-stream'}; charset=utf-8` });
  fs.createReadStream(file).pipe(response);
});

// What the "Add a game" page looks up on Roblox, made up (the demo's people aren't real accounts)
function fakeRoblox() {
  const real = globalThis.fetch;
  const game = (id, name) => ({ id, name, rootPlace: { id: id * 10 }, updated: new Date().toISOString() });
  globalThis.fetch = async (url, options) => {
    const { host, pathname } = new URL(String(url));
    if (!host.endsWith('roblox.com') || pathname.startsWith('/universes/v1/places/')) return real(url, options);
    let data = [];
    const events = EVENTS[/^\/virtual-events\/v1\/universes\/(\d+)\//.exec(pathname)?.[1]];
    if (events) data = events.map(([id, title, start, seconds, subtitle]) => ({ id, title, subtitle, description: 'Everyone in the game sees it at the same moment. Be there when the doors open.', eventStatus: 'active', eventVisibility: 'public', eventTime: { startUtc: new Date(start * 1000).toISOString(), endUtc: new Date((start + seconds) * 1000).toISOString() } }));
    else if (pathname.endsWith('/groups/roles')) data = [{ group: { id: 5, name: 'Blue Hat Studio' }, role: { rank: 200 } }];
    else if (/^\/v2\/users\/7\/games/.test(pathname)) data = [game(103, "Sam's Tower"), game(104, 'Obby of Doom'), game(105, '[UPD] Pet Bakery 🧁')];
    else if (/^\/v2\/users\/8\/games/.test(pathname)) data = [game(106, 'Kart Kingdom'), game(107, 'Hide and Seek Mansion')];
    else if (/^\/v2\/groups/.test(pathname)) data = [game(108, 'Blue Hat Tycoon')];
    return new Response(JSON.stringify({ data }), { headers: { 'Content-Type': 'application/json' } });
  };
}

// Sam's game, as the package in it does: the live servers every so often, and whatever the answer asks for
async function sendStats(code) {
  let want = [];
  const names = ['ann', 'bob_88', 'cy', 'dora', 'eli'];
  for (;;) {
    const now = Math.floor(Date.now() / 1000);
    const people = Object.fromEntries(names.map((name, index) => [name, { U: 9000 + index, F: now - 86400 * (index + 1), J: now - 300 * index, S: index + 1, D: index + 1, T: 900 * (index + 1), R: index * 40, B: index, P: 'PC', C: 'SE' }]));
    const body = {
      universe: 103, version: 7, shards: 1,
      ...(want.length ? { entries: Object.fromEntries(want.filter((key) => sams[key]).map((key) => [key, sams[key]])), missing: want.filter((key) => !sams[key]) }
        : { live: [{ Id: 'sams-server', Players: names.length, Names: names, Sources: { ann: 'Friends', cy: 'HomeRecommendation' }, Away: { eli: { Kind: 'Idle', Since: now - 200 } }, Version: 7, Uptime: 4000, Fps: 60, Private: false, At: now, People: people }] }),
      feedback: { count: 1, pages: { p1: [{ Id: 1, At: AT - 900, Name: 'ann', DisplayName: 'Ann', Text: 'The tower is so tall!', Sentiment: 'Positive', Tags: [], Status: 'Open', Platform: 'PC' }] } },
    };
    const response = await fetch(`http://127.0.0.1:${API_PORT}/v1/ingest`, { method: 'POST', headers: { Authorization: `Bearer ${code}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    want = response?.ok ? (await response.json()).want : [];
    await new Promise((resolve) => setTimeout(resolve, want.length ? 3000 : 15000));
  }
}

fake.listen(8099, '127.0.0.1', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stats-demo-'));
  const gamesFile = path.join(dir, 'games.json');
  fs.writeFileSync(gamesFile, JSON.stringify([
    { id: 'roll-a-car-show', name: 'Roll a Car Show', universeId: 101, placeId: 107364761548326, store: 'Stats_v1', liveMap: 'StatsLive_v1', journeyFunnel: 'Onboarding', slot: 1, feedback: { store: 'Feedback_v1', pageSize: 50 } },
    { id: 'cut-the-chocolate', name: 'Cut The Chocolate', universeId: 102, placeId: 110607459043846, slot: 2 },
    { id: 'roll-a-car-show-dev', name: 'Roll a Car Show [DEV]', universeId: 109, placeId: 1090, store: 'Stats_v1', liveMap: 'StatsLive_v1', journeyFunnel: 'Onboarding', slot: 1, devOf: 'roll-a-car-show' },
    { id: 'keyboard-farm', name: 'Keyboard Farm', universeId: null, slot: 5 },
    { id: 'brand-new', name: 'Brand New Project', universeId: null, slot: 6, cached: true },
  ]));
  Object.assign(process.env, {
    OPEN_CLOUD_BASE: 'http://127.0.0.1:8099', ROBLOX_OPEN_CLOUD_API_KEY: 'demo', DASHBOARD_SECRET: 'demo-secret-demo-secret-1234',
    ALLOWED_ORIGINS: `http://127.0.0.1:8091,http://127.0.0.1:${API_PORT}`, GAMES_FILE: gamesFile, DATA_DIR: dir, PORT: API_PORT,
    ROBLOX_CREATOR_COOKIE: '', // never the real one from collector/.env
  });
  // The Trends page is the real thing here too: Roblox's public charts. DEMO_TRENDS=a trends.db starts it with history.
  if (process.env.DEMO_TRENDS) fs.copyFileSync(process.env.DEMO_TRENDS, path.join(dir, 'trends.db'));
  // 24 hours of online samples, as if the collector had been running
  const { openDatabase } = await import('../src/db.js');
  const db = openDatabase(path.join(dir, 'stats.db'));
  for (let t = AT - 86400; t < AT; t += 60) {
    const local = Math.floor(t / 3600) % 24;
    const wave = Math.max(4, 40 + 28 * Math.sin(((local - 8) / 24) * Math.PI * 2));
    if (t > AT - 9 * 3600 && t < AT - 8.5 * 3600) continue; // a gap: the collector was off
    db.addCcu('roll-a-car-show', t, Math.round(wave + int(0, 6)), 3);
    db.addCcu('cut-the-chocolate', t, Math.round(wave * 0.35 + int(0, 3)), 1);
  }
  // Sam added a game that sends its stats, and one that hasn't yet, and was given one of ours. Kim just signed in.
  const { createPushed } = await import('../src/pushed.js');
  db.putMember({ id: '7', username: 'sam', displayName: 'Sam', role: 'member' }, AT);
  db.putMember({ id: '8', username: 'kim', displayName: 'Kim', role: 'member' }, AT);
  db.grantGames('7', ['cut-the-chocolate']);
  const pushed = createPushed({ db });
  const code = pushed.newCode(pushed.add({ universeId: 103, placeId: 1030, name: "Sam's Tower" }, '7').id);
  pushed.add({ universeId: 104, placeId: 1040, name: 'Obby of Doom' }, '7');
  db.close();
  fakeRoblox();
  (await import('../src/main.js')).main();
  setTimeout(() => sendStats(code), 1500);
  site.listen(8091, '127.0.0.1', () => console.log('Demo: open http://127.0.0.1:8091  (secret: demo-secret-demo-secret-1234)'));
});
