// The observe token endpoint: a watch token for the relay, only for games the person may see that have `observe`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../src/server.js';
import { checkToken } from '../../relay/src/token.js';

const SECRET = 'correct horse battery staple 1234';
const games = [
  { id: 'ice', name: 'Ice', universeId: 111, observe: true },
  { id: 'plain', name: 'Plain', universeId: 222 },
];

async function start(observe) {
  const server = createServer({ secret: SECRET, allowedOrigins: [], games, observe, getView: () => null, health: () => ({ ok: true }), log: () => {} });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const session = await (await fetch(`${base}/v1/session`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ secret: SECRET }) })).json();
  const get = (path, auth = true) => fetch(`${base}${path}`, { headers: auth ? { Authorization: `Bearer ${session.token}` } : {} });
  return { server, get };
}

test('a watch token for a game with observe, signed for its universe', async (t) => {
  const { server, get } = await start({ relay: 'https://relay.example/', viewKey: 'view-key' });
  t.after(() => server.close());
  assert.equal((await get('/v1/observe/ice', false)).status, 401, 'needs a session');
  assert.equal((await get('/v1/observe/plain')).status, 404, 'a game without observe');
  assert.equal((await get('/v1/observe/nope')).status, 404);
  const response = await get('/v1/observe/ice');
  assert.equal(response.status, 200);
  const body = await response.json();
  const url = new URL(body.url);
  assert.equal(`${url.protocol}//${url.host}${url.pathname}`, 'wss://relay.example/v1/watch/111');
  assert.ok(await checkToken('view-key', url.searchParams.get('token'), '111'));
  assert.equal(await checkToken('view-key', url.searchParams.get('token'), '222'), null);
});

test('without the relay set up it says so', async (t) => {
  const { server, get } = await start(undefined);
  t.after(() => server.close());
  assert.equal((await get('/v1/observe/ice')).status, 503);
});
