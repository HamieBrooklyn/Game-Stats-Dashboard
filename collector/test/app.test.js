// What the Mac and Windows app (app/) needs from the collector: signing in through the browser, a token that renews
// itself, who's playing now, and the list of the site's files.

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/db.js';
import { createAuth } from '../src/auth.js';
import { createServer } from '../src/server.js';

const SECRET = 'a-long-enough-secret-for-tests-123';
const sha = (text, as = 'base64url') => crypto.createHash('sha256').update(text).digest(as);
const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));

const DAY = Array.from({ length: 289 }, (_, index) => index); // online, every 5 minutes
async function setup(t) {
  // Roblox, as far as this needs it: whoever comes back is user 42
  const roblox = http.createServer((request, response) => {
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(request.url.endsWith('/userinfo') ? { sub: '42', name: 'Alex', preferred_username: 'alex' } : { access_token: 'a', refresh_token: 'r' }));
  });
  const apis = await listen(roblox);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-test-'));
  const siteDir = path.join(dir, 'site');
  fs.mkdirSync(path.join(siteDir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(siteDir, 'index.html'), '<script type="module" src="assets/app.js"></script>');
  fs.writeFileSync(path.join(siteDir, 'assets', 'app.js'), 'ok()');
  fs.writeFileSync(path.join(siteDir, 'assets', 'version.json'), '{"version":"1.2.3"}');
  const db = openDatabase(path.join(dir, 'stats.db'));
  let time = Date.now();
  const auth = createAuth({ db, games: [], secret: SECRET, now: () => time, oauth: { clientId: 'c', clientSecret: 's', publicUrl: 'https://stats.example', base: apis } });
  const view = { json: JSON.stringify({ at: 5, kpis: { online: 12, playersSummed: 40 }, online: { total: DAY, series: [{ Name: 'Cars', Values: DAY }] }, games: [{ id: 'cars', name: 'Cars', online: 12, players: 40, newPlayers: 3, spark: [1, 2] }, { id: 'farm', name: 'Farm' }] }), etag: '"v"' };
  const server = createServer({ auth, siteDir, allowedOrigins: [], getView: (pathname, params, who) => (who && pathname === '/v1/overview' && params.get('range') === '24h' ? view : null), health: () => ({ ok: true }), log: () => {} });
  const base = await listen(server);
  t.after(() => { server.close(); roblox.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const post = (pathname, body = {}, headers = {}) => fetch(`${base}${pathname}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const get = (pathname, headers = {}) => fetch(`${base}${pathname}`, { headers, redirect: 'manual' });
  const verifier = crypto.randomBytes(32).toString('base64url');
  // The browser's part: from the app's link to the address it hands the app
  const signIn = async (query = {}) => {
    const start = await get(`/auth/app?${new URLSearchParams({ challenge: sha(verifier), port: '51234', state: 'state-of-the-app-1', ...query })}`);
    const state = new URL(start.headers.get('location'), base).searchParams.get('state');
    if (!state) return start.headers.get('location');
    const done = await get(`/auth/callback?code=x&state=${state}`, { cookie: start.headers.getSetCookie()[0].split(';')[0] });
    assert.ok(!done.headers.getSetCookie().some((line) => line.startsWith('gs_session=')), "the browser isn't signed in by it");
    return done.headers.get('location');
  };
  return { auth, db, base, post, get, signIn, verifier, later: (ms) => { time += ms; } };
}

test('the app signs in through the browser, with a code only it can use, once', async (t) => {
  const { auth, db, post, get, signIn, verifier, later } = await setup(t);
  const back = new URL(await signIn());
  assert.equal(`${back.origin}${back.pathname}`, 'http://127.0.0.1:51234/signed-in');
  assert.equal(back.searchParams.get('state'), 'state-of-the-app-1');
  const code = back.searchParams.get('code');
  assert.equal((await post('/auth/app/token', { code, verifier: 'somebody else' })).status, 401);
  assert.equal((await post('/auth/app/token', { code, verifier })).status, 401, 'a wrong try uses the code up');

  const session = await (await post('/auth/app/token', { code: new URL(await signIn()).searchParams.get('code'), verifier })).json();
  const bearer = (token) => ({ Authorization: `Bearer ${token}` });
  for (const token of [session.token, session.pass]) assert.equal((await (await get('/v1/me', bearer(token))).json()).username, 'alex');
  assert.equal((await get('/v1/me', { cookie: `gs_session=${session.token}` })).status, 401, "the app's token is no cookie");

  // It renews itself; the short one a page has can't
  assert.equal((await post('/auth/app/renew', {}, bearer(session.pass))).status, 401);
  later(50 * 86400 * 1000);
  const renewed = await (await post('/auth/app/renew', {}, bearer(session.token))).json();
  later(50 * 86400 * 1000);
  assert.equal((await get('/v1/me', bearer(session.token))).status, 401);
  assert.equal((await get('/v1/me', bearer(session.pass))).status, 401);
  assert.equal((await get('/v1/me', bearer(renewed.token))).status, 200);
  db.removeMember('42');
  assert.equal((await get('/v1/me', bearer(renewed.token))).status, 401, 'removed: out at once');
  assert.equal((await post('/auth/app/renew', {}, bearer(renewed.token))).status, 401);
  assert.equal(auth.appRenew(auth.ownerSession().token), null);
});

test('a code left too long is no good, and what goes wrong reaches the app', async (t) => {
  const { auth, post, signIn, verifier, later } = await setup(t);
  const code = new URL(await signIn()).searchParams.get('code');
  later(3 * 60 * 1000);
  assert.equal((await post('/auth/app/token', { code, verifier })).status, 401);
  auth.setOpen(false);
  auth.removeMember('42', auth.OWNER);
  assert.equal(new URL(await signIn()).searchParams.get('auth_error'), 'blocked');
  // Only ever back to this computer, and never with something made up in the address
  for (const query of [{ port: '80' }, { port: '1234@evil.example' }, { state: 'a&code=b-long-enough' }, { challenge: 'short' }]) assert.equal(await signIn(query), '/?auth_error=failed');
});

test("who's playing now, in a few bytes", async (t) => {
  const { auth, get } = await setup(t);
  const headers = { Authorization: `Bearer ${auth.ownerSession().token}` };
  assert.equal((await get('/v1/now')).status, 401);
  const answer = await get('/v1/now', headers);
  assert.deepEqual(await answer.json(), { at: 5, online: 12, games: [{ id: 'cars', name: 'Cars', online: 12 }, { id: 'farm', name: 'Farm', online: null }] });
  const etag = answer.headers.get('etag');
  assert.equal((await get('/v1/now', { ...headers, 'If-None-Match': etag })).status, 304);
  assert.equal((await get('/v1/now', { ...headers, 'If-None-Match': `W/${etag}` })).status, 304, 'also as Cloudflare sends it back');
});

test("the phone app: back to its own address, and a day in a few numbers", async (t) => {
  const { auth, post, get, signIn, verifier } = await setup(t);
  const back = await signIn({ to: 'phone', port: '' });
  assert.match(back, /^gamestats:\/\/signed-in\?state=state-of-the-app-1&code=[\w-]+$/);
  assert.equal((await post('/auth/app/token', { code: new URL(back).searchParams.get('code'), verifier })).status, 200);
  assert.equal(await signIn({ to: 'somewhere', port: '' }), '/?auth_error=failed');

  const headers = { Authorization: `Bearer ${auth.ownerSession().token}` };
  assert.equal((await get('/v1/glance')).status, 401);
  const answer = await get('/v1/glance', headers);
  const glance = await answer.json();
  assert.deepEqual([glance.at, glance.online, glance.players, glance.line.length, glance.line.at(-1)], [5, 12, 40, 49, 288]);
  assert.deepEqual(glance.games[0], { id: 'cars', name: 'Cars', slot: 1, icon: null, online: 12, newPlayers: 3, avgSession: null, robux: null, d1: null, players: 40, line: glance.line });
  assert.deepEqual(glance.games[1].line, [], 'no samples: no line');
  assert.equal((await get('/v1/glance', { ...headers, 'If-None-Match': answer.headers.get('etag') })).status, 304);
});

test("the list of the site's files matches what's served, and the app's pages may call", async (t) => {
  const { get } = await setup(t);
  const list = await (await get('/app/site.json')).json();
  assert.deepEqual(list.files.map((file) => file.name), ['index.html', 'assets/app.js', 'assets/version.json']);
  const version = await get('/assets/version.json'); // what an open page asks for
  assert.deepEqual([version.headers.get('cache-control'), await version.json()], ['no-cache', { version: '1.2.3' }]);
  for (const file of list.files) assert.equal(sha(Buffer.from(await (await get(file.from)).arrayBuffer()), 'hex'), file.sha256);
  assert.match(list.version, /^[0-9a-f]{16}$/);
  for (const origin of ['stats://localhost', 'http://stats.localhost']) assert.equal((await get('/v1/me', { Origin: origin })).status, 401);
  assert.equal((await get('/v1/me', { Origin: 'http://localhost' })).status, 403);
});
