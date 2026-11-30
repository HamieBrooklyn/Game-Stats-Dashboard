import test from 'node:test';
import assert from 'node:assert/strict';
import { LIMITS, applyPush, createGame, prune, snapshot } from '../src/state.js';
import { checkToken, signToken } from '../src/token.js';

const T = 1_800_000_000;
const player = (u, extra = {}) => ({ u, n: `p${u}`, d: `P${u}`, j: T - 60, v: 3, nw: false, f: 'Tutorial', p: [0, 5, 0, 90], ...extra });

test('an idle push lists the players and their events', () => {
  const game = createGame();
  const { server, messages } = applyPush(game, {
    server: 'job-1', place: 42, version: 7,
    players: [player(1), player(2, { s: 'Cutting ice' })],
    events: [{ u: 1, t: T, k: 'step', x: 'FirstCut' }, { u: 2, t: T, k: 'buy', x: 'Luck', a: 49 }],
  }, T);
  assert.equal(server.place, 42);
  assert.equal(server.players.size, 2);
  assert.equal(server.players.get(1).f, 'Tutorial'); // the journey's furthest step, from the game
  assert.equal(server.players.get(1).ev[0].x, 'FirstCut');
  assert.equal(server.players.get(2).s, 'Cutting ice');
  assert.deepEqual(messages.map((message) => message.type), ['players', 'events']);
  assert.equal(server.players.get(1).trail.length, 1);
});

test('a leave keeps where they left, how long they stayed and their furthest step', () => {
  const game = createGame();
  applyPush(game, { server: 'job-1', players: [player(1), player(2)] }, T);
  const { server, messages } = applyPush(game, {
    server: 'job-1',
    events: [{ u: 1, t: T + 30, k: 'leave', x: 'Saw2', p: [10, 5, -20, 0], len: 300 }],
    players: [player(2)],
  }, T + 30);
  assert.equal(server.players.size, 1);
  const left = messages.find((message) => message.type === 'left').player;
  assert.equal(left.u, 1);
  assert.equal(left.len, 300);
  assert.equal(left.f, 'Saw2');
  assert.deepEqual(left.p, [10, 5, -20, 0]);
  assert.deepEqual(left.trail.at(-1), [T + 30, 10, -20]);
  assert.equal(snapshot(server, T + 31).left.length, 1);
});

test('a player missing from the list has left even when their leave event was lost', () => {
  const game = createGame();
  applyPush(game, { server: 'job-1', players: [player(1), player(2)] }, T);
  const { messages } = applyPush(game, { server: 'job-1', players: [player(2)] }, T + 20);
  assert.equal(messages.filter((message) => message.type === 'left').length, 1);
});

test('frames move players and add trail points only when they moved or time passed', () => {
  const game = createGame();
  applyPush(game, { server: 'job-1', players: [player(1)] }, T);
  const frames = [];
  for (let i = 1; i <= 10; i++) frames.push([T + i * 0.1, [1, i * 0.5, 5, 0, 180, 1, 100]]);
  const { server, messages } = applyPush(game, { server: 'job-1', frames }, T + 1);
  const moved = server.players.get(1);
  assert.deepEqual(moved.p, [5, 5, 0, 180]);
  assert.equal(moved.st, 1);
  assert.ok(moved.trail.length >= 2 && moved.trail.length <= 4, `trail ${moved.trail.length}`);
  assert.equal(messages.find((message) => message.type === 'frames').frames.length, 10);
});

test('bad input is cut down, not trusted', () => {
  const game = createGame();
  assert.throws(() => applyPush(game, { server: '../etc' }, T));
  const { server } = applyPush(game, {
    server: 'job-1',
    players: [{ u: 'x' }, { u: 5, n: 'a'.repeat(500), p: [NaN, 1, 2] }],
    events: [{ u: 5, k: 'BAD KIND' }, { u: 5, k: 'step', x: 'b'.repeat(500) }],
    frames: [[T, [5, 1e9, 0, 0, 0]]],
  }, T);
  const kept = server.players.get(5);
  assert.equal(kept.n.length, 40);
  assert.equal(kept.p, null);
  assert.equal(kept.ev[0].x.length, LIMITS.text);
  assert.equal(kept.ev.length, 1);
});

test('a closing server leaves everyone and is dropped; silent servers are pruned', () => {
  const game = createGame();
  applyPush(game, { server: 'a', players: [player(1)] }, T);
  const { messages } = applyPush(game, { server: 'a', closing: true }, T + 5);
  assert.ok(messages.some((message) => message.type === 'closed'));
  assert.equal(game.servers.size, 0);
  applyPush(game, { server: 'b', players: [] }, T);
  assert.deepEqual(prune(game, T + LIMITS.serverGone + 1), ['b']);
});

test('watch tokens: only for their game, until they expire, with the right key', async () => {
  const token = await signToken('key-1', { universe: 123, who: 'Owner', seconds: 60, now: T });
  assert.equal((await checkToken('key-1', token, '123', T + 10)).w, 'Owner');
  assert.equal(await checkToken('key-1', token, '124', T + 10), null);
  assert.equal(await checkToken('key-1', token, '123', T + 61), null);
  assert.equal(await checkToken('key-2', token, '123', T + 10), null);
  assert.equal(await checkToken('key-1', `${token}x`, '123', T + 10), null);
  assert.equal(await checkToken('key-1', 'garbage', '123', T + 10), null);
});
