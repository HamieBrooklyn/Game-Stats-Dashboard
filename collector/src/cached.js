// Games that are on the dashboard but never counted: left out of the main list and of everything that adds up, compares
// or ranks the games. They're collected like any other and have all their own pages.
//
// - Cached games (a new project, added the day it's set up). `"cached": true` in games.json is only how a game starts:
//   once the owner has moved it on the dashboard, that choice (the cached_games table) wins, whatever the config says later.
// - Dev places: on Roblox a dev place is a game of its own, and `"devOf": "<main game's id>"` in games.json connects it to
//   its main game, which it's listed under. Never counted, whatever anyone chose; nothing is shared between the two.

// (devOf null: a dev place whose main game isn't on the list, see checkDevPlaces)
export const isDevPlace = (game) => game.devOf !== undefined;

export function isCached(game, db) {
  if (isDevPlace(game)) return true;
  const choice = db.cachedGame ? db.cachedGame(game.id) : null;
  return choice === null || choice === undefined ? game.cached === true : choice;
}

export const mainGames = (games, db) => games.filter((game) => !isCached(game, db));

// What's wrong with a game's devOf, or null
function devProblem(game, games) {
  const { devOf } = game;
  if (typeof devOf !== 'string' || !devOf) return "isn't a game's id";
  if (devOf === game.id) return 'is the game itself';
  const main = games.find((other) => other.id === devOf);
  if (!main) return "isn't on the list";
  return isDevPlace(main) ? 'is a dev place itself' : null;
}

// Checks the games list when it's loaded: a dev place's main game is on it and no dev place itself (so there are no loops
// either). A wrong one is logged and stands on its own, still as a dev place: a typo never makes it count.
export function checkDevPlaces(games, log) {
  return games.map((game) => {
    const problem = isDevPlace(game) ? devProblem(game, games) : null;
    if (!problem) return game;
    log(`games list: "${game.id}" has devOf ${JSON.stringify(game.devOf)}, which ${problem}. It's shown on its own until that's fixed.`);
    return { ...game, devOf: null };
  });
}

// A game's name where only the name tells the two apart
export const nameApart = (game) => (isDevPlace(game) && !/\bdev\b/i.test(game.name) ? `${game.name} [DEV]` : game.name);

// The body of POST /v1/admin/games/cached -> { game, cached }, or throws
export function cleanCached(body, games) {
  const game = games.find((entry) => entry.id === body?.game);
  if (!game) throw new Error('Unknown game.');
  if (isDevPlace(game)) throw new Error("A dev place is never counted, so it can't be moved in or out of the cache.");
  if (typeof body.cached !== 'boolean') throw new Error('Say whether the game is cached: true or false.');
  return { game: game.id, cached: body.cached };
}
