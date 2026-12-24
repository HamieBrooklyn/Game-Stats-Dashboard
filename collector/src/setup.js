// The "Add a game" page: a member picks their games, copies one message for their AI, and sees when each game's stats start
// coming in. And what the AI uses while it works (/v1/ai/...), with the setup code from that message: which games
// there are, a connection code for the one it's adding to, and whether the game has been heard. A setup code belongs
// to one person, only reaches the games they added, and works for two days.

import crypto from 'node:crypto';
import * as S from './stats.js';
import { gameStatus } from './views.js';
import { MAX_PER_PERSON } from './pushed.js';

export const REPO = 'https://github.com/HamieBrooklyn/Game-Stats-Roblox';
const CODE_HOURS = 48;
const sha256 = (text) => crypto.createHash('sha256').update(String(text)).digest('base64url');

export function promptFor({ url, repo, code, games }) {
  return `Add Game Stats to my Roblox game. It records the game's stats and player feedback, and shows them on ${url}.

1. Get the package: ${repo} (clone it next to my project, not into it).
2. Read AGENTS.md in it and follow it from start to finish. It covers the whole setup, so do it all for me and only stop for what you can't do yourself.
3. My setup code is ${code}
   It lets you connect my game on ${url} and works for two days. Don't write it into any file.

First ask me which game to add it to${games.length ? `. On the dashboard I have: ${games.join(', ')}` : ''}.`;
}

// pushed: createPushed. roblox: createRobloxGames. onList: after a game is added or removed. Every method returns what to answer, or
// throws an Error whose message is for the person.
export function createSetup({ db, pushed, roblox, publicUrl, repo = REPO, onList = () => {}, now = S.now }) {
  const url = String(publicUrl || '').replace(/\/$/, '');
  const mine = (who) => pushed.of(who.id);
  const describe = (game) => {
    const at = now();
    const status = gameStatus(game, db.sources(), () => undefined, at);
    const live = db.entry(game.id, '$live');
    return {
      id: game.id, name: game.name, icon: game.icon || null, slot: game.slot, place: game.placeId || null, universeId: game.universeId,
      // waiting: nothing yet; tested: Studio got through; live / idle: its servers have sent stats
      state: game.state.seen ? (status.state === 'ok' ? 'live' : 'idle') : game.state.tested ? 'tested' : 'waiting',
      connected: game.codes.length > 0, testedAt: game.state.tested || null, firstStatsAt: game.state.seen || null,
      playing: status.state === 'ok' && live ? live.value.reduce((sum, server) => sum + server.Players, 0) : null,
      heardAt: db.sources().find((row) => row.game === game.id && row.source === 'live')?.ok_at || null,
    };
  };
  const own = (who, id) => {
    const game = pushed.get(String(id));
    if (!game || (game.addedBy !== who.id && who.role !== 'owner')) throw new Error('No such game.');
    return game;
  };
  const account = (who) => {
    if (!/^\d+$/.test(who.id)) throw new Error('Sign in with Roblox to add games: the dashboard secret has no Roblox account.');
    return who.id;
  };

  return {
    view: (who) => ({ at: now(), games: mine(who).map(describe), max: MAX_PER_PERSON, repo, roblox: /^\d+$/.test(who.id) }),

    // Their games on Roblox, with the ones already here marked
    async choices(who) {
      const { games, partial } = await roblox.of(account(who));
      return { partial, games: games.map((game) => ({ ...game, added: pushed.games.some((other) => other.universeId === game.universeId) })) };
    },

    async add(who, body) {
      const id = account(who);
      let picked;
      if (body?.link !== undefined) picked = [await roblox.byLink(id, body.link, who.role === 'owner')];
      else {
        const wanted = Array.isArray(body?.universes) ? body.universes.map(Number) : [];
        const { games } = await roblox.of(id);
        picked = games.filter((game) => wanted.includes(game.universeId));
        if (!picked.length) throw new Error('Pick a game first.');
      }
      const added = picked.map((game) => pushed.add(game, id).id);
      onList();
      return { added };
    },

    remove(who, body) {
      const ok = pushed.remove(own(who, body?.game).id);
      onList();
      return { ok };
    },

    // Every connection code of the game stops working (one got out)
    cutOff(who, body) {
      pushed.cutOff(own(who, body?.game).id);
      return { ok: true };
    },

    // The message for their AI, with a new setup code (the one before stops)
    prompt(who) {
      const id = account(who);
      const games = mine(who);
      if (!games.length) throw new Error('Add a game first.');
      const code = `gss_${crypto.randomBytes(24).toString('base64url')}`;
      const at = now();
      db.addSetupCode(sha256(code), id, at, at + CODE_HOURS * 3600);
      return { prompt: promptFor({ url, repo, code, games: games.map((game) => game.name) }), expiresAt: at + CODE_HOURS * 3600 };
    },

    // --- For the AI, with a setup code ---
    // Whose code it is (null: none, over, or they were removed)
    whoseCode(code) {
      const id = /^gss_[\w-]{20,60}$/.test(String(code || '')) ? db.setupCode(sha256(code), now()) : null;
      return id && db.member(id) ? { id, role: 'member' } : null;
    },
    aiGames: (who) => ({ games: mine(who).map(describe).map(({ id, name, universeId, place, state, connected }) => ({ id, name, universeId, placeId: place, state, connected })) }),
    aiConnect(who, body) {
      const game = own(who, body?.game);
      return { game: game.id, name: game.name, universeId: game.universeId, url: `${url}/v1/ingest`, code: pushed.newCode(game.id) };
    },
  };
}
