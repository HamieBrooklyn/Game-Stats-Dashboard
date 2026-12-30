// The dashboard and its API, on 127.0.0.1 only. The Mac serves the site itself (siteDir); the Cloudflare tunnel
// publishes it at the public address. Who sees what is auth.js's job:
// - GET /auth/roblox?invite=.. and /auth/callback: Sign in with Roblox (invites, games from Roblox's consent).
// - POST /v1/session { secret }: the owner's secret, swapped for a 12-hour session token (Bearer). Wrong secrets
//   are rate-limited per address and overall. Nothing secret ever goes in a URL except a single-use invite.
// - Every /v1 view needs a session and only shows that person's games (getView gets who is asking).
//   Responses are never cached by browsers or Cloudflare (no-store); an unchanged view answers 304.
// - /v1/admin/*: the owner's People page (invites, members and the games they're given), and Roblox's numbers copied in: benchmarks
//   (saveBenchmarks) and highly engaged players (saveEngaged), moving a game in or out of the cache (setCached),
//   and ad delivery controls.
// - /auth/app*: the Mac and Windows app (app/) signing in and renewing. /app/site.json: the site's files, which the app
//   keeps a copy of. /v1/now: only who's playing, for its menu bar and tray. /v1/glance: the last 24 hours in a few KB,
//   for the phone app's first screen and its widgets (phone/).
// - CORS allows only the dashboard's own origin(s) (ALLOWED_ORIGINS) and the app's pages.
// - /v1/live (a socket), /v1/plan/* and /v1/trends*: planning boards, chat and the Trends page (plan.js, planhttp.js).
// - GET /health says whether collection works (no numbers), for watchdogs on the Mac itself: requests that
//   came through the tunnel (they carry cf-connecting-ip) get 404.

import http from 'node:http';
import fs from 'node:fs';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { createAuth } from './auth.js';
import { cleanBenchmarks } from './benchmarks.js';
import { cleanEngaged } from './milestones.js';
import { cleanCached } from './cached.js';
import path from 'node:path';
import { attachSockets } from './sockets.js';

const gunzip = promisify(zlib.gunzip);
const MAX_FAILS = 5; // wrong secrets per address per FAIL_WINDOW
const FAIL_WINDOW = 15 * 60 * 1000;
const MAX_FAILS_TOTAL = 50; // wrong secrets from everyone per FAIL_WINDOW
// The app's pages (only the app can have these: a scheme of its own on a Mac, a name that's always this computer on Windows)
const APP_ORIGINS = ['stats://localhost', 'http://stats.localhost'];
const MAX_TRACKED = 1000; // addresses remembered
const SITE_TYPES = { '.webp': 'image/webp', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.txt': 'text/plain', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.webm': 'video/webm', '.json': 'application/json; charset=utf-8' };
// Pages beside the dashboard (for the Roblox OAuth app's listing): /privacy, /terms, /demo.webm
const EXTRA_PAGES = { '/privacy': 'privacy.html', '/privacy.html': 'privacy.html', '/terms': 'terms.html', '/terms.html': 'terms.html', '/demo.webm': 'demo.webm' };
// On the Mac the API is the page's own origin, so this replaces site/config.js (which is for a separately hosted site)
const LOCAL_CONFIG = 'window.STATS_API = location.origin;\n';

// The site's files, read once: only these exact paths are ever served, so a URL can't reach anything else.
// The pages load their code from /assets-<version>/ (version: a hash of every asset), so an update always
// reaches browsers: Cloudflare tells browsers to keep .js and .css for hours whatever the Mac says, and a new
// path is never in anyone's cache. (Modules import each other relatively, so they stay in the same version.)
function loadSite(siteDir) {
  const files = new Map();
  if (!siteDir) return files;
  const assets = path.join(siteDir, 'assets');
  const names = fs.readdirSync(assets).filter((name) => SITE_TYPES[path.extname(name)]).sort();
  const hash = crypto.createHash('sha1');
  for (const name of names) hash.update(name).update(fs.readFileSync(path.join(assets, name)));
  const version = hash.digest('hex').slice(0, 10);
  const html = (file) => Buffer.from(fs.readFileSync(file, 'utf8').replace(/(["'])assets\//g, `$1assets-${version}/`));
  const add = (route, file, extra = {}) => files.set(route, { body: path.extname(file) === '.html' ? html(file) : fs.readFileSync(file), type: SITE_TYPES[path.extname(file)], ...extra });
  add('/', path.join(siteDir, 'index.html'));
  add('/index.html', path.join(siteDir, 'index.html'));
  for (const name of names) {
    add(`/assets/${name}`, path.join(assets, name));
    add(`/assets-${version}/${name}`, path.join(assets, name), { immutable: true });
  }
  for (const [route, name] of Object.entries(EXTRA_PAGES)) if (fs.existsSync(path.join(siteDir, name))) add(route, path.join(siteDir, name));
  files.set('/config.js', { body: Buffer.from(LOCAL_CONFIG), type: SITE_TYPES['.js'] });
  // For the app: every file its window needs, where to get it, and what it should be
  const sum = (body) => crypto.createHash('sha256').update(body).digest('hex');
  const list = [{ name: 'index.html', from: '/', sha256: sum(files.get('/').body) }, ...names.map((name) => ({ name: `assets/${name}`, from: `/assets-${version}/${name}`, sha256: sum(files.get(`/assets/${name}`).body) }))];
  files.set('/app/site.json', { body: Buffer.from(JSON.stringify({ version: sum(JSON.stringify(list)).slice(0, 16), files: list })), type: 'application/json; charset=utf-8' });
  files.version = version;
  return files;
}

// auth: createAuth(...) (auth.js). getView(pathname, params, principal) answers a view for that person or null.
// (Given only `secret`, it's the secret alone, with no Roblox sign-in: for tests and the demo.)
// pushed, setup: friends' games and the "Add a game" page (pushed.js, setup.js).
// games + saveBenchmarks(gameId, value): where the owner's copy of Roblox's benchmarks goes (it rebuilds the views).
// earnings: { get(id), save(id, change) }: each person's currency and taxes (earnings.js).
// saveEngaged(gameId, count): the owner's copy of Roblox's highly engaged players (it rebuilds the views too).
export function createServer({ auth, secret, allowedOrigins, getView, health, log, siteDir, games = [], saveBenchmarks, saveEngaged, setCached, setAdStatus, icons, pushed, setup, planHttp, plan, panel, panelLevels, mcp, earnings }) {
  allowedOrigins = [...allowedOrigins, ...APP_ORIGINS];
  auth = auth || createAuth({ db: { member: () => undefined }, games: [], secret });
  const site = loadSite(siteDir);
  const fails = new Map(); // address -> [times]
  let allFails = []; // times, everyone

  const addressOf = (request) => String(request.headers['cf-connecting-ip'] || request.socket.remoteAddress || '');

  function tooManyFails(address) {
    const now = Date.now();
    allFails = allFails.filter((time) => now - time < FAIL_WINDOW);
    const recent = (fails.get(address) || []).filter((time) => now - time < FAIL_WINDOW);
    fails.set(address, recent);
    return recent.length >= MAX_FAILS || allFails.length >= MAX_FAILS_TOTAL;
  }

  function recordFail(address) {
    allFails.push(Date.now());
    fails.get(address)?.push(Date.now());
    if (fails.size > MAX_TRACKED) for (const key of [...fails.keys()].slice(0, fails.size - MAX_TRACKED)) fails.delete(key);
  }

  function send(response, status, body, headers = {}) {
    response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
    response.end(body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body));
  }

  function redirect(response, { location, cookies = [] }) {
    response.writeHead(302, { Location: location, 'Cache-Control': 'no-store', ...(cookies.length ? { 'Set-Cookie': cookies } : {}) });
    response.end();
  }

  async function readBody(request, limit = 4096) {
    let size = 0;
    const chunks = [];
    for await (const chunk of request) {
      size += chunk.length;
      if (size > limit) throw new Error('too large');
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  }

  // A game's post (pushed.js), gzipped or not: up to 2 MB sent, 8 MB unpacked
  async function readPost(request) {
    let size = 0;
    const chunks = [];
    for await (const chunk of request) {
      size += chunk.length;
      if (size > 2 * 1024 * 1024) throw new Error('too large');
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    return JSON.parse((request.headers['content-encoding'] === 'gzip' ? await gunzip(bytes, { maxOutputLength: 8 * 1024 * 1024 }) : bytes).toString('utf8'));
  }
  // (Cloudflare marks an ETag weak, W/"...", when it compresses the answer)
  const unchanged = (request, etag) => String(request.headers['if-none-match'] || '').replace(/^W\//, '') === etag;
  // Who's playing now, taken from the 24-hour overview once for as long as that stays the same
  const nows = new WeakMap(); // the overview -> { json, etag }
  function nowOf(view) {
    if (!nows.has(view)) {
      const { at, kpis, games: list } = JSON.parse(view.json);
      const json = JSON.stringify({ at, online: kpis?.online ?? null, games: list.map(({ id, name, online }) => ({ id, name, online: online ?? null })) });
      nows.set(view, { json, etag: `"${crypto.createHash('sha1').update(json).digest('base64url')}"` });
    }
    return nows.get(view);
  }
  // What the phone app's first screen and widgets show, from the same overview. The lines have a point per half hour.
  const glances = new WeakMap(); // the overview -> { json, etag }
  const thin = (values) => {
    const step = Math.max(1, Math.round((values.length - 1) / 48)), kept = [];
    for (let index = values.length - 1; index >= 0; index -= step) kept.unshift(values[index] === null ? null : Math.round(values[index]));
    return kept;
  };
  function glanceOf(view) {
    if (!glances.has(view)) {
      const { at, kpis, online, games: list } = JSON.parse(view.json);
      const lines = new Map((online?.series || []).map((line) => [line.Name, thin(line.Values)]));
      const numbers = (from) => ({ online: from?.online ?? null, newPlayers: from?.newPlayers ?? null, avgSession: from?.avgSession ?? null, robux: from?.robux ?? null, d1: from?.d1 ?? null });
      const json = JSON.stringify({
        at, ...numbers(kpis), players: kpis?.playersSummed ?? null, line: thin(online?.total || []),
        games: list.map((game) => ({ id: game.id, name: game.name, slot: game.slot || 1, icon: game.icon || null, ...numbers(game), players: game.players ?? null, line: lines.get(game.name) || [] })),
      });
      glances.set(view, { json, etag: `"${crypto.createHash('sha1').update(json).digest('base64url')}"` });
    }
    return glances.get(view);
  }
  const bearer = (request) => /^Bearer (\S+)$/.exec(request.headers.authorization || '')?.[1] || '';
  const isJson = (request) => /^application\/json/.test(request.headers['content-type'] || '');

  const server = http.createServer(async (request, response) => {
    const origin = request.headers.origin;
    const cors = {};
    if (origin && allowedOrigins.includes(origin)) {
      cors['Access-Control-Allow-Origin'] = origin;
      cors['Vary'] = 'Origin';
    }
    const url = new URL(request.url, 'http://localhost');
    try {
      if (request.method === 'OPTIONS') {
        if (!cors['Access-Control-Allow-Origin']) return send(response, 403, { error: 'origin' });
        return send(response, 204, undefined, {
          ...cors,
          'Access-Control-Allow-Methods': 'GET, POST',
          'Access-Control-Allow-Headers': 'Authorization, Content-Type, If-None-Match',
          'Access-Control-Max-Age': '600',
          // Chrome's Private Network Access: the public site may call this private (Tailscale 100.x) address
          ...(request.headers['access-control-request-private-network'] === 'true' ? { 'Access-Control-Allow-Private-Network': 'true' } : {}),
        });
      }
      const page = request.method === 'GET' || request.method === 'HEAD' ? site.get(url.pathname) : undefined;
      if (page) {
        response.writeHead(200, { 'Content-Type': page.type, 'Cache-Control': page.immutable ? 'public, max-age=31536000, immutable' : 'no-cache', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY' });
        return response.end(request.method === 'HEAD' ? undefined : page.body);
      }
      if (url.pathname === '/health' && request.method === 'GET') {
        if (request.headers['cf-connecting-ip']) return send(response, 404, { error: 'not found' });
        const state = health();
        return send(response, state.ok ? 200 : 503, state, cors);
      }
      if (origin && !cors['Access-Control-Allow-Origin']) return send(response, 403, { error: 'origin' });
      if (url.pathname === '/auth/options' && request.method === 'GET') return send(response, 200, { roblox: auth.robloxReady }, cors);
      if (url.pathname === '/auth/roblox' && request.method === 'GET') {
        const next = auth.startLogin(request, url.searchParams.get('invite'));
        return redirect(response, next);
      }
      if (url.pathname === '/auth/callback' && request.method === 'GET') {
        const address = addressOf(request);
        if (tooManyFails(address)) return redirect(response, { location: '/?auth_error=busy' });
        const next = await auth.finishLogin(request, url);
        if (/auth_error=(no_invite|blocked|invite_|expired)/.test(next.location)) recordFail(address);
        return redirect(response, next);
      }
      if (url.pathname === '/auth/app' && request.method === 'GET') return redirect(response, auth.appLogin(request, url.searchParams));
      if ((url.pathname === '/auth/app/token' || url.pathname === '/auth/app/renew') && request.method === 'POST' && isJson(request)) {
        const address = addressOf(request);
        if (tooManyFails(address)) return send(response, 429, { error: 'Too many tries. Wait 15 minutes.' });
        let body;
        try {
          body = await readBody(request);
        } catch {
          return send(response, 400, { error: 'Bad request.' });
        }
        const session = url.pathname === '/auth/app/token' ? auth.appToken(body) : auth.appRenew(bearer(request));
        if (session) return send(response, 200, session);
        if (url.pathname === '/auth/app/token') recordFail(address);
        return send(response, 401, { error: 'Sign in again.' });
      }
      if (url.pathname === '/auth/logout' && request.method === 'POST') {
        return send(response, 200, { ok: true }, { ...cors, 'Set-Cookie': auth.signOutCookie(request) });
      }
      if (url.pathname === '/v1/session' && request.method === 'POST') {
        const address = addressOf(request);
        if (tooManyFails(address)) return send(response, 429, { error: 'Too many tries. Wait 15 minutes.' }, cors);
        let body;
        try {
          body = await readBody(request);
        } catch {
          return send(response, 400, { error: 'Bad request.' }, cors);
        }
        if (!auth.checkSecret(body?.secret)) {
          recordFail(address);
          log(`wrong dashboard secret from ${address}`);
          return send(response, 401, { error: 'Wrong secret.' }, cors);
        }
        return send(response, 200, auth.ownerSession(), cors);
      }
      // Our own MCP (mcp.js), for the owner's AI apps: its own token, which opens nothing else
      if (url.pathname === '/mcp' && mcp) {
        const address = addressOf(request);
        if (tooManyFails(address)) return send(response, 429, { error: 'Too many tries. Wait 15 minutes.' });
        if (!mcp.allowed(bearer(request))) {
          recordFail(address);
          return send(response, 401, { error: 'Wrong MCP token.' });
        }
        if (request.method !== 'POST' || !isJson(request)) return send(response, 405, { error: 'POST JSON.' }, { Allow: 'POST' });
        let message;
        try {
          message = await readBody(request, 65536);
        } catch {
          return send(response, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Bad JSON' } });
        }
        const answer = await mcp.handle(message);
        return answer ? send(response, 200, answer) : send(response, 202);
      }
      if (!url.pathname.startsWith('/v1/')) return send(response, 404, { error: 'not found' }, cors);
      // Friends' games send their stats here, each with its own connection code
      if (url.pathname === '/v1/ingest' && request.method === 'POST' && pushed) {
        let body;
        try {
          body = await readPost(request);
        } catch {
          return send(response, 400, { error: 'Bad request.' });
        }
        const answer = pushed.receive(bearer(request), body);
        return send(response, answer.status, answer.body);
      }
      // What someone's AI uses while it adds the package to their game, with their setup code
      if (url.pathname.startsWith('/v1/ai/') && setup) {
        const address = addressOf(request);
        if (tooManyFails(address)) return send(response, 429, { error: 'Too many tries. Wait 15 minutes.' });
        const owner = setup.whoseCode(bearer(request));
        if (!owner) {
          recordFail(address);
          return send(response, 401, { error: "This setup code doesn't work (any more). Copy a new message on the Add a game page." });
        }
        if (url.pathname === '/v1/ai/games' && request.method === 'GET') return send(response, 200, setup.aiGames(owner));
        if (url.pathname === '/v1/ai/connect' && request.method === 'POST' && isJson(request)) {
          try {
            const answer = setup.aiConnect(owner, await readBody(request));
            log(`${answer.game}: new connection code`);
            return send(response, 200, answer);
          } catch (error) {
            return send(response, 400, { error: error.message });
          }
        }
        return send(response, 404, { error: 'not found' });
      }
      // Files on boards and in chats: asked for by the page's own <img> and <video>, so they have their own way in
      if (planHttp && url.pathname.startsWith('/v1/plan/file/')) { await planHttp.handle(request, response, url, null, cors, readBody); return; }
      const who = auth.principal(request);
      if (!who) return send(response, 401, { error: 'Sign in again.' }, cors);
      if (url.pathname === '/v1/me' && request.method === 'GET') {
        return send(response, 200, { id: who.id, name: who.name, username: who.username || null, role: who.role, games: who.games, icons: who.icons === true, roblox: auth.robloxReady }, cors);
      }
      if (planHttp && /^\/v1\/(plan|trends)(\/|$)/.test(url.pathname)) {
        if (!(await planHttp.handle(request, response, url, who, cors, readBody))) send(response, 404, { error: 'not found' }, cors);
        return;
      }
      if (earnings && url.pathname === '/v1/earnings/settings') {
        if (request.method === 'GET') { // (with an ETag: the apps only keep answers that have one)
          const json = JSON.stringify(earnings.get(who.id)), etag = `"${crypto.createHash('sha1').update(json).digest('base64url')}"`;
          if (unchanged(request, etag)) return send(response, 304, undefined, { ...cors, ETag: etag });
          return send(response, 200, json, { ...cors, ETag: etag, 'Access-Control-Expose-Headers': 'ETag' });
        }
        if (request.method !== 'POST' || !isJson(request)) return send(response, 404, { error: 'not found' }, cors);
        try {
          return send(response, 200, earnings.save(who.id, await readBody(request)), cors);
        } catch (error) {
          return send(response, 400, { error: error.message }, cors);
        }
      }
      const step = /^\/v1\/setup(?:\/(choices|add|remove|cut-off|prompt))?$/.exec(url.pathname)?.[1];
      if (setup && url.pathname === '/v1/setup' && request.method === 'GET') return send(response, 200, setup.view(who), cors);
      if (setup && step) {
        const reads = step === 'choices';
        if (reads ? request.method !== 'GET' : request.method !== 'POST' || !isJson(request)) return send(response, 404, { error: 'not found' }, cors);
        try {
          const run = { choices: setup.choices, add: setup.add, remove: setup.remove, 'cut-off': setup.cutOff, prompt: setup.prompt }[step];
          return send(response, 200, await run(who, reads ? null : await readBody(request)), cors);
        } catch (error) {
          return send(response, 400, { error: error.message }, cors);
        }
      }
      if (url.pathname.startsWith('/v1/admin/')) {
        if (who.role !== 'owner') return send(response, 403, { error: 'Only the owner can do that.' }, cors);
        if (url.pathname === '/v1/admin/people' && request.method === 'GET') return send(response, 200, auth.people(), cors);
        if (url.pathname === '/v1/admin/panel' && request.method === 'GET' && panel) return send(response, 200, { ...panelLevels.get(), commands: await panel.adjustable(), cards: panel.cards(), games: await panel.list() }, cors);
        if (request.method !== 'POST' || !/^application\/json/.test(request.headers['content-type'] || '')) return send(response, 404, { error: 'not found' }, cors);
        let body;
        try {
          body = await readBody(request);
        } catch {
          return send(response, 400, { error: 'Bad request.' }, cors);
        }
        try {
          // What an AI proposed for a game (panel.js): only the owner's press here runs it
          if (url.pathname === '/v1/admin/panel/approve' && panel) {
            log(`card ${body.id} approved by ${who.name}`);
            return send(response, 200, await panel.approve(String(body.id)), cors);
          }
          if (url.pathname === '/v1/admin/panel/reject' && panel) return send(response, 200, panel.reject(String(body.id)) || {}, cors);
          // What an AI may do without that press: for everything, or for one command of one game
          if (url.pathname === '/v1/admin/panel/level' && panelLevels) {
            const { game, command, level } = body;
            if (command !== undefined) {
              const commands = await panel.adjustable();
              if (typeof game !== 'string' || !Object.hasOwn(commands, game) || !commands[game].some((entry) => entry.name === command)) throw new Error('No such command.');
              panelLevels.setCommand(game, command, level);
            } else panelLevels.set(level);
            log(`what an AI may do: ${command === undefined ? level : `${game} ${command} ${level}`}, set by ${who.name}`);
            return send(response, 200, panelLevels.get(), cors);
          }
          if (url.pathname === '/v1/admin/panel/token' && mcp) return send(response, 200, { token: mcp.token }, cors);
          if (url.pathname === '/v1/admin/ads/status' && setAdStatus) {
            return send(response, 200, await setAdStatus(body, who), cors);
          }
          if (url.pathname === '/v1/admin/invites') {
            if (!auth.robloxReady) return send(response, 409, { error: 'Set up Sign in with Roblox first (README).' }, cors);
            const invite = auth.createInvite({ note: body.note, days: Math.min(Math.max(Number(body.days) || 7, 1), 30) });
            log(`invite ${invite.id} made by ${who.name}`);
            return send(response, 200, { id: invite.id, link: invite.link, expiresAt: invite.expiresAt }, cors);
          }
          if (url.pathname === '/v1/admin/open') {
            const open = auth.setOpen(body.open);
            log(`sign-up ${open ? 'opened to anyone' : 'closed to invited people'} by ${who.name}`);
            return send(response, 200, { ok: true, open }, cors);
          }
          if (url.pathname === '/v1/admin/members/let-back') {
            log(`${body.id} may sign in again, says ${who.name}`);
            return send(response, 200, { ok: auth.letBack(body.id) }, cors);
          }
          if (url.pathname === '/v1/admin/invites/revoke') return send(response, 200, { ok: auth.revokeInvite(body.id) }, cors);
          if (url.pathname === '/v1/admin/benchmarks' && saveBenchmarks) {
            const { game, value } = cleanBenchmarks(body, games);
            await saveBenchmarks(game, value);
            log(`benchmarks for ${game} saved by ${who.name}`);
            return send(response, 200, { ok: true }, cors);
          }
          if (url.pathname === '/v1/admin/engaged' && saveEngaged) {
            const { game, count } = cleanEngaged(body, games);
            await saveEngaged(game, count);
            log(`highly engaged players for ${game} (${count}) saved by ${who.name}`);
            return send(response, 200, { ok: true }, cors);
          }
          if (url.pathname === '/v1/admin/games/cached' && setCached) {
            const { game, cached } = cleanCached(body, games);
            await setCached(game, cached);
            log(`${game} ${cached ? 'cached' : 'brought out of the cache'} by ${who.name}`);
            return send(response, 200, { ok: true, game, cached }, cors);
          }
          if (url.pathname === '/v1/admin/members/games') {
            const kept = auth.grantGames(body.id, body.games);
            log(`member ${body.id} given ${kept.length ? kept.join(', ') : 'no games'} by ${who.name}`);
            return send(response, 200, { ok: true, games: kept }, cors);
          }
          if (url.pathname === '/v1/admin/members/icons') {
            const allowed = auth.allowIcons(body.id, body.allowed);
            log(`member ${body.id} ${allowed ? 'may' : "can't"} change icons, set by ${who.name}`);
            return send(response, 200, { ok: true, icons: allowed }, cors);
          }
          if (url.pathname === '/v1/admin/members/remove') {
            if (String(body.id) === String(who.id)) return send(response, 400, { error: "You can't remove yourself." }, cors);
            const ok = auth.removeMember(body.id, who.id);
            log(`member ${body.id} removed by ${who.name}`);
            return send(response, 200, { ok }, cors);
          }
        } catch (error) {
          return send(response, 400, { error: error.message }, cors);
        }
        return send(response, 404, { error: 'not found' }, cors);
      }
      // Scheduled icons (icons.js): anyone who sees the game may look; only people the owner lets may change them
      const iconRoute = url.pathname.match(/^\/v1\/games\/([^/]+)\/icons(?:\/(add|edit|primary|overlay|delete|refresh))?$/);
      if (iconRoute && icons) {
        const id = decodeURIComponent(iconRoute[1]);
        if (who.games && !who.games.includes(id)) return send(response, 404, { error: 'not found' }, cors);
        if (!iconRoute[2] && request.method === 'GET') {
          const view = icons.view(id);
          if (!view) return send(response, 404, { error: 'not found' }, cors);
          const json = JSON.stringify({ ...view, allowed: who.icons === true });
          const etag = `"${crypto.createHash('sha1').update(json).digest('base64url')}"`;
          if (unchanged(request, etag)) return send(response, 304, undefined, { ...cors, ETag: etag });
          return send(response, 200, json, { ...cors, ETag: etag, 'Access-Control-Expose-Headers': 'ETag' });
        }
        if (!iconRoute[2] || request.method !== 'POST' || !/^application\/json/.test(request.headers['content-type'] || '')) return send(response, 404, { error: 'not found' }, cors);
        if (who.icons !== true) return send(response, 403, { error: "You can't change icons. Ask the owner to let you." }, cors);
        let body;
        try {
          body = await readBody(request, 7 * 1024 * 1024);
        } catch {
          return send(response, 413, { error: 'The image is too big (4 MB at most).' }, cors);
        }
        try {
          if (iconRoute[2] === 'add') return send(response, 200, await icons.addIcon(id, body, who), cors);
          if (iconRoute[2] === 'edit') return send(response, 200, await icons.editIcon(id, body, who), cors);
          if (iconRoute[2] === 'primary') return send(response, 200, await icons.setPrimary(id, body, who), cors);
          if (iconRoute[2] === 'overlay') return send(response, 200, await icons.setOverlay(id, body, who), cors);
          if (iconRoute[2] === 'delete') return send(response, 200, icons.removeIcon(id, String(body.id || ''), who), cors);
          return send(response, 200, await icons.refresh(id), cors);
        } catch (error) {
          return send(response, 400, { error: error.message }, cors);
        }
      }
      if (request.method !== 'GET') return send(response, 404, { error: 'not found' }, cors);
      const small = { '/v1/now': nowOf, '/v1/glance': glanceOf }[url.pathname];
      let view = await (small ? getView('/v1/overview', new URLSearchParams('range=24h'), who) : getView(url.pathname, url.searchParams, who));
      if (!view) return send(response, 404, { error: 'not found' }, cors);
      if (small) view = small(view);
      if (unchanged(request, view.etag)) return send(response, 304, undefined, { ...cors, ETag: view.etag });
      return send(response, 200, view.json, { ...cors, ETag: view.etag, 'Access-Control-Expose-Headers': 'ETag' });
    } catch (error) {
      log(`request ${url.pathname} failed: ${error.stack || error}`);
      return send(response, 500, { error: 'server error' }, cors);
    }
  });
  // Boards and chat (plan.js), over a socket. The page says who it is in its first message (the owner's secret gives a
  // token, not a cookie), and it's asked again for every message after it.
  const sockets = plan ? attachSockets(server, {
    path: '/v1/live', allowedOrigins, log,
    onOpen: (socket, request) => plan.connect(socket, (token) => auth.principal(typeof token === 'string' && token ? { headers: { authorization: `Bearer ${token}` } } : request)),
  }) : null;
  server.closeSockets = () => sockets?.closeAll();
  return server;
}
