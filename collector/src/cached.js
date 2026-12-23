// Cached games: on the dashboard but out of the way (a new project, added the day it's set up). A cached game is
// collected like any other and has all its own pages, but it's left out of the main list and of everything that
// adds up, compares or ranks the games. `"cached": true` in games.json is only how a game starts: once the owner
// has moved it on the dashboard, that choice (the cached_games table) wins, whatever the config says later.

export function isCached(game, db) {
  const choice = db.cachedGame ? db.cachedGame(game.id) : null;
  return choice === null || choice === undefined ? game.cached === true : choice;
}

export const mainGames = (games, db) => games.filter((game) => !isCached(game, db));

// The body of POST /v1/admin/games/cached -> { game, cached }, or throws
export function cleanCached(body, games) {
  if (!games.some((game) => game.id === body?.game)) throw new Error('Unknown game.');
  if (typeof body.cached !== 'boolean') throw new Error('Say whether the game is cached: true or false.');
  return { game: body.game, cached: body.cached };
}
