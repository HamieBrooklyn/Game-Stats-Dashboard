// Which Roblox games someone may add on the "Add a game" page, from Roblox's public data (no key, no permissions asked):
// their own games, and the games of groups they have a role in (above the plain member one). A game that isn't listed
// (unlisted, or in a group where they're only a member) can be added by its link, when it's theirs or their group's.

const GROUPS = 12; // the most groups asked about
const KEEP = 5 * 60 * 1000;
const IMAGE = /^https:\/\/[a-z0-9.-]+\.rbxcdn\.com\//i;

export async function quickJson(url) {
  const response = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`${new URL(url).host} answered ${response.status}`);
  return response.json();
}

const tidy = (name) => String(name || '').replace(/\s+/g, ' ').trim().slice(0, 100) || 'Untitled game';

// The place id in what someone pasted: a game link, or just the number. null: neither.
export function placeOf(text) {
  const given = String(text || '').trim();
  const match = /^(\d{1,18})$/.exec(given) || /^(?:https?:\/\/)?(?:www\.|web\.)?roblox\.com\/(?:[a-z]{2}(?:-[a-z]+)?\/)?games\/(\d{1,18})(?:[/?#]|$)/i.exec(given) || /[?&]placeId=(\d{1,18})(?:&|$)/i.exec(given);
  return match ? Number(match[1]) : null;
}

export function createRobloxGames({ web = quickJson, now = () => Date.now() } = {}) {
  const kept = new Map(); // user id -> { at, value }

  const groupsOf = async (userId) => ((await web(`https://groups.roblox.com/v1/users/${userId}/groups/roles`))?.data || [])
    .filter((entry) => Number.isSafeInteger(entry?.group?.id))
    .map((entry) => ({ id: entry.group.id, name: tidy(entry.group.name), rank: Number(entry.role?.rank) || 0 }));

  async function gamesOf(kind, id, owner) {
    const answer = await web(`https://games.roblox.com/v2/${kind}/${id}/games?accessFilter=2&limit=50&sortOrder=Desc`);
    return (answer?.data || []).filter((game) => Number.isSafeInteger(game?.id))
      .map((game) => ({ universeId: game.id, placeId: Number.isSafeInteger(game.rootPlace?.id) ? game.rootPlace.id : null, name: tidy(game.name), owner, updated: Date.parse(game.updated) || 0 }));
  }

  // { games: [{ universeId, placeId, name, owner, icon }], partial }: newest updated first. partial: Roblox didn't
  // answer for everything.
  async function of(userId) {
    const saved = kept.get(userId);
    if (saved && now() - saved.at < KEEP) return saved.value;
    let partial = false;
    const ask = (promise) => promise.catch(() => { partial = true; return []; });
    const groups = (await ask(groupsOf(userId))).filter((group) => group.rank > 1).sort((a, b) => b.rank - a.rank).slice(0, GROUPS);
    const lists = await Promise.all([ask(gamesOf('users', userId, 'You')), ...groups.map((group) => ask(gamesOf('groups', group.id, group.name)))]);
    const games = [...new Map(lists.flat().map((game) => [game.universeId, game])).values()].sort((a, b) => b.updated - a.updated).slice(0, 100);
    for (let i = 0; i < games.length; i += 50) {
      const icons = await ask(web(`https://thumbnails.roblox.com/v1/games/icons?size=150x150&format=Png&isCircular=false&universeIds=${games.slice(i, i + 50).map((game) => game.universeId).join(',')}`).then((answer) => answer?.data || []));
      for (const icon of icons) if (IMAGE.test(icon?.imageUrl || '')) (games.find((game) => game.universeId === icon.targetId) || {}).icon = icon.imageUrl;
    }
    const value = { games: games.map(({ updated, ...game }) => ({ icon: null, ...game })), partial };
    if (kept.size > 200) kept.clear();
    if (!partial) kept.set(userId, { at: now(), value });
    return value;
  }

  // The game behind a link, or throws what to say. any: whoever's it is (the owner may add any game).
  async function byLink(userId, text, any = false) {
    const place = placeOf(text);
    if (!place) throw new Error("That doesn't look like a Roblox game link.");
    let info = null;
    try {
      const universe = (await web(`https://apis.roblox.com/universes/v1/places/${place}/universe`))?.universeId;
      if (Number.isSafeInteger(universe)) info = (await web(`https://games.roblox.com/v1/games?universeIds=${universe}`))?.data?.[0];
    } catch {
      throw new Error("Roblox didn't answer. Try again in a minute.");
    }
    if (!Number.isSafeInteger(info?.id)) throw new Error("Roblox doesn't know that game.");
    const creator = info.creator || {};
    if (!any && !(creator.type === 'User' && String(creator.id) === String(userId))) {
      let groups = [];
      if (creator.type === 'Group') {
        try {
          groups = await groupsOf(userId);
        } catch {
          throw new Error("Roblox didn't answer. Try again in a minute.");
        }
      }
      if (!groups.some((group) => group.id === creator.id)) throw new Error(`That game belongs to ${tidy(creator.name)}. Its owner has to add it.`);
    }
    return { universeId: info.id, placeId: Number.isSafeInteger(info.rootPlaceId) ? info.rootPlaceId : null, name: tidy(info.name) };
  }

  return { of, byLink };
}
