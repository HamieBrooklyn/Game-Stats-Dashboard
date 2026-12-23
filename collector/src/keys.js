// Whose Roblox Open Cloud key reads which game. Every game is read with the collector's own key
// (ROBLOX_OPEN_CLOUD_API_KEY) unless its entry names another one: "key": "ROBLOX_KEY_SAM" is the NAME of a line in
// collector/.env, never the key itself (games.json is public). That's how a friend's game is read: with a key they
// made for just that game and can cancel. A game whose own key is missing isn't read at all: it never falls back on
// the collector's key.

const NAME = /^[A-Z][A-Z0-9_]*$/;

// { key } or { problem }. The problem never repeats what's in "key": it may be a real key put there by mistake.
export function keyOf(game, env = process.env) {
  if (game.key === undefined || game.key === null) return { key: env.ROBLOX_OPEN_CLOUD_API_KEY };
  if (typeof game.key !== 'string' || !NAME.test(game.key)) return { problem: '"key" in the games list must be the name of a line in collector/.env (like ROBLOX_KEY_SAM), not the key itself' };
  return env[game.key] ? { key: env[game.key] } : { problem: `no Roblox key for this game: put ${game.key} in collector/.env` };
}

// One client that sends each call with the right game's key. make(key): createClient or createAnalyticsClient, whose
// methods take the universe id first, except call(method, url, body, universeId). Games on the same key share a
// client, so they share its pace.
export function perGameClient(games, make, { env = process.env, log = () => {} } = {}) {
  const made = new Map(); // key -> client
  const clientOf = (key) => {
    if (!made.has(key)) made.set(key, make(key));
    return made.get(key);
  };
  const main = clientOf(env.ROBLOX_OPEN_CLOUD_API_KEY);
  const own = new Map(); // universe id -> client
  for (const game of games) {
    if (!game.universeId) continue;
    const { key, problem } = keyOf(game, env);
    if (problem) log(`${game.id}: ${problem}`);
    const refuse = async () => { throw new Error(problem); };
    own.set(String(game.universeId), problem ? Object.fromEntries(Object.keys(main).map((method) => [method, refuse])) : clientOf(key));
  }
  const of = (universeId) => own.get(String(universeId)) || main;
  return Object.fromEntries(Object.keys(main).map((method) => [method, method === 'call'
    ? (verb, url, body, universeId) => of(universeId).call(verb, url, body)
    : (universeId, ...rest) => of(universeId)[method](universeId, ...rest)]));
}
