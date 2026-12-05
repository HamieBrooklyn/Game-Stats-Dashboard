import test from 'node:test';
import assert from 'node:assert/strict';
import { applyLook, parseLooks, createLooks } from '../src/looks.js';

const info = { data: [{ id: 1, name: '[🎄UPD] Roll a Car Show ' }, { id: 2, name: 'Other' }] };
const icons = { data: [{ targetId: 1, state: 'Completed', imageUrl: 'https://tr.rbxcdn.com/icon1/150/150/Image/Png' }, { targetId: 2, state: 'Pending', imageUrl: null }] };
const thumbs = { data: [{ universeId: 1, thumbnails: [
  { state: 'Completed', imageUrl: 'https://tr.rbxcdn.com/a/768/432/Image/Png' },
  { state: 'Completed', imageUrl: 'https://evil.example.com/b.png' },
  { state: 'Blocked', imageUrl: 'https://tr.rbxcdn.com/c/768/432/Image/Png' },
] }] };

test('parseLooks keeps titles, finished icons and only Roblox CDN images', () => {
  const looks = parseLooks(info, icons, thumbs);
  assert.deepEqual(looks[1], { title: '[🎄UPD] Roll a Car Show', icon: 'https://tr.rbxcdn.com/icon1/150/150/Image/Png', thumbs: ['https://tr.rbxcdn.com/a/768/432/Image/Png'] });
  assert.deepEqual(looks[2], { title: 'Other' });
  assert.deepEqual(parseLooks(null, null, null), {});
});

test('applyLook uses the Roblox title and falls back on the games.json name', () => {
  const game = { id: 'g', name: 'Config name' };
  applyLook(game, { title: 'Live title', icon: 'https://tr.rbxcdn.com/x', thumbs: ['https://tr.rbxcdn.com/y', 'http://bad'] });
  assert.equal(game.name, 'Live title');
  assert.equal(game.configName, 'Config name');
  assert.deepEqual(game.thumbs, ['https://tr.rbxcdn.com/y']);
  applyLook(game, null);
  assert.equal(game.name, 'Config name');
  assert.equal(game.icon, null);
});

test('refresh saves new looks, keeps old parts Roblox did not answer, and says when something changed', async () => {
  const kept = new Map();
  const db = { promo: (game, key) => (kept.has(`${game}:${key}`) ? { value: kept.get(`${game}:${key}`) } : null), putPromo: (game, key, value) => kept.set(`${game}:${key}`, value) };
  const games = [{ id: 'g', name: 'Config', universeId: 1 }];
  let changes = 0;
  let answer = { info, icons, thumbs };
  const fetchJson = async (url) => {
    if (url.includes('games.roblox.com')) return answer.info;
    if (url.includes('/icons')) return answer.icons;
    if (answer.thumbs === 'fail') throw new Error('500');
    return answer.thumbs;
  };
  const looks = createLooks({ games, db, log: () => {}, onChange: () => changes++, fetchJson });
  await looks._internal.refresh();
  assert.equal(games[0].name, '[🎄UPD] Roll a Car Show');
  assert.equal(changes, 1);
  await looks._internal.refresh();
  assert.equal(changes, 1, 'nothing new: no rebuild');
  answer = { info: { data: [{ id: 1, name: 'New title' }] }, icons, thumbs: 'fail' };
  await looks._internal.refresh();
  assert.equal(games[0].name, 'New title');
  assert.deepEqual(games[0].thumbs, ['https://tr.rbxcdn.com/a/768/432/Image/Png'], 'thumbnails kept when Roblox fails');
  assert.equal(changes, 2);
  // a restart applies what was kept before Roblox answers
  const again = [{ id: 'g', name: 'Config', universeId: 1 }];
  createLooks({ games: again, db, log: () => {}, fetchJson });
  assert.equal(again[0].name, 'New title');
});
