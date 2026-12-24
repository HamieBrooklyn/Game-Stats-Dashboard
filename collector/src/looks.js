// How each game looks on Roblox right now: its title, its icon and its thumbnails (Roblox's public APIs, no key),
// read at start and every 10 minutes. The title replaces games.json's name everywhere (game.name; the name from
// games.json stays in game.configName and is used until Roblox has answered once). Kept in the promo table, so a
// restart shows them at once.

import * as S from './stats.js';

const EVERY = 600;
const KEY = 'looks';
const GAMES_URL = 'https://games.roblox.com/v1/games?universeIds=';
const ICONS_URL = 'https://thumbnails.roblox.com/v1/games/icons?size=150x150&format=Png&isCircular=false&universeIds=';
const THUMBS_URL = 'https://thumbnails.roblox.com/v1/games/multiget/thumbnails?size=768x432&format=Png&isCircular=false&countPerUniverse=10&universeIds=';
const IMAGE = /^https:\/\/[a-z0-9.-]+\.rbxcdn\.com\//i; // the only images the site's CSP lets in

const image = (url) => (typeof url === 'string' && IMAGE.test(url) ? url : null);

// Puts a kept look on its game: { title, icon, thumbs }
export function applyLook(game, look) {
  if (!game.configName) game.configName = game.name;
  game.name = (typeof look?.title === 'string' && look.title.trim()) || game.configName;
  game.icon = image(look?.icon);
  game.thumbs = (Array.isArray(look?.thumbs) ? look.thumbs : []).map(image).filter(Boolean);
}

// Roblox's three answers -> { universe: { title, icon, thumbs } } (a part that didn't answer is left out)
export function parseLooks(info, icons, thumbs) {
  const looks = {};
  const entry = (universe) => (looks[universe] ||= {});
  for (const game of info?.data || []) if (Number.isSafeInteger(game?.id) && typeof game.name === 'string') entry(game.id).title = game.name.trim();
  for (const icon of icons?.data || []) if (Number.isSafeInteger(icon?.targetId) && icon.state === 'Completed') entry(icon.targetId).icon = image(icon.imageUrl);
  for (const universe of thumbs?.data || []) {
    if (!Number.isSafeInteger(universe?.universeId)) continue;
    entry(universe.universeId).thumbs = (universe.thumbnails || []).filter((thumb) => thumb.state === 'Completed').map((thumb) => image(thumb.imageUrl)).filter(Boolean);
  }
  return looks;
}

export function createLooks({ games, db, log, onChange, fetchJson }) {
  const ours = () => games.filter((game) => game.universeId);
  for (const game of games) applyLook(game, db.promo(game.id, KEY)?.value);
  let timer = null;

  async function refresh() {
    const list = ours();
    if (!list.length) return;
    const ids = list.map((game) => Number(game.universeId)).join(',');
    const ask = (url) => fetchJson(url + ids).catch((error) => {
      log(`looks: ${new URL(url).host} failed: ${error.message}`);
      return null;
    });
    const [info, icons, thumbs] = [await ask(GAMES_URL), await ask(ICONS_URL), await ask(THUMBS_URL)];
    const looks = parseLooks(info, icons, thumbs);
    const at = S.now();
    let changed = false;
    for (const game of list) {
      const fresh = looks[Number(game.universeId)];
      if (!fresh) continue;
      const kept = db.promo(game.id, KEY)?.value || {};
      const look = { title: fresh.title ?? kept.title ?? null, icon: fresh.icon ?? kept.icon ?? null, thumbs: fresh.thumbs?.length ? fresh.thumbs : kept.thumbs || [] };
      if (JSON.stringify(look) === JSON.stringify({ title: kept.title ?? null, icon: kept.icon ?? null, thumbs: kept.thumbs || [] })) continue;
      if (look.title && kept.title && look.title !== kept.title) log(`${game.id}: Roblox title is now "${look.title}"`);
      db.putPromo(game.id, KEY, look, at);
      applyLook(game, look);
      changed = true;
    }
    if (changed) onChange?.();
  }

  const run = () => refresh().catch((error) => log(`looks: ${error.message}`));
  return {
    start() {
      setTimeout(run, 3 * 1000);
      timer = setInterval(run, EVERY * 1000);
    },
    stop() {
      clearInterval(timer);
    },
    refresh: run, // now, e.g. for a game just added
    _internal: { refresh },
  };
}
