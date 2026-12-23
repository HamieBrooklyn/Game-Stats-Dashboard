// Cached games: on the dashboard but out of the way (a new project, added the day it's set up). A cached game is
// collected like any other and has all its own pages, but it's left out of the main list and of everything that
// adds up, compares or ranks the games. `"cached": true` in games.json is only how a game starts: once the owner
// has moved it on the dashboard, that choice (the cached_games table) wins, whatever the config says later.

export function isCached(game, db) {
  const choice = db.cachedGame ? db.cachedGame(game.id) : null;
  return choice === null || choice === undefined ? game.cached === true : choice;
}

// Friends' games: `"friend": true` in the games list is somebody else's game, here so they can see it. For the owner
// it's listed on its own and never counted with the owner's games, like a cached one; for the people who are given it
// it's an ordinary game of theirs (scoped: views built for one person's games). It can't be cached.
export function placeOf(game, db, scoped = false) {
  if (game.friend === true) return scoped ? 'main' : 'friends';
  return isCached(game, db) ? 'cached' : 'main';
}

// The games a game may be compared with or called "ours" next to: never across owners
export const circleOf = (game, games) => (game.friend === true ? [game] : games.filter((other) => other.friend !== true));

// The body of POST /v1/admin/games/cached -> { game, cached }, or throws
export function cleanCached(body, games) {
  if (!games.some((game) => game.id === body?.game)) throw new Error('Unknown game.');
  if (games.find((game) => game.id === body.game).friend === true) throw new Error("A friend's game has its own list: it can't be cached.");
  if (typeof body.cached !== 'boolean') throw new Error('Say whether the game is cached: true or false.');
  return { game: body.game, cached: body.cached };
}
