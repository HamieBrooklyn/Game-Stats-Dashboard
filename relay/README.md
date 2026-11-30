# Observe relay

A Cloudflare Worker (with one Durable Object per game) between the games' servers and the dashboard's **Watch live**
view. Game servers running Spotlight Admin's Observe module push what's happening in them; viewers watch over a
WebSocket. The Mac never has to be reachable from the internet: both sides only talk to Cloudflare.

```
Roblox game server (Spotlight Admin Observe/) ── HTTPS POST, Bearer INGEST_KEY ──> relay (Cloudflare)
                                                                                      │ WebSocket, token from the collector
Dashboard (Live → Watch live, site/assets/observe.js) <───────────────────────────────┘
```

Live at `https://game-stats-observe.figma-to-roblox.workers.dev`.

- **Idle:** a server pushes every 20 seconds: everyone in it, where they stand, their status, and the events since.
  That keeps each player's path and the recent leavers, so a viewer gets some history when they open it.
- **Watched:** the relay's answer tells the server to push every 0.5 s with everyone's position 10 times a second.
  It stops as soon as the last viewer closes.
- **Map:** when someone watches and the relay has no map for that place version, it asks one server to make it
  (raycasts down over the place, `Observe/Map.lua`) and keeps it in the Durable Object's storage.
- State lives in the Durable Object's memory (it's rebuilt from the pushes if Cloudflare evicts it); maps in its storage.
  `src/state.js` has the push format and the limits; `src/index.js` the routes and messages.

Costs: on Workers' free plan each push is two requests (Worker + Durable Object). A server that nobody watches is
about 8,600 a day, a watched one about 345,000 a day while watched (well within the paid plan's 10 million, but an
all-day watch of one server is more than the free plan's 100,000). The idle interval is the relay's `IDLE`; the game
reads it from each answer, so it changes without a game update.

## Set up (done once)

1. `npm install`, then deploy with a Cloudflare API token that can edit Workers ("Edit Cloudflare Workers" template),
   kept on the Mac in `~/.config/game-stats/cloudflare.env` (`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`):

   ```sh
   set -a; . ~/.config/game-stats/cloudflare.env; set +a
   npx wrangler deploy
   ```

2. Two secrets (their values are in `~/.config/game-stats/observe.env` on the Mac):
   `npx wrangler secret put INGEST_KEY` (what the games send) and `npx wrangler secret put VIEW_KEY` (what the
   collector signs viewers' tokens with: the same value as `OBSERVE_VIEW_KEY` in `collector/.env`, with
   `OBSERVE_RELAY_URL` the relay's address).
3. `UNIVERSES` in `wrangler.jsonc`: the games accepted. Add a game's universe id there when it gets Observe.

## A game

1. Its Spotlight Admin copy has `Server/Observe` and passes `observe = { url = "<relay>", status = ... }` to
   `Server.start` (the package's `Observe/init.lua` has the options), with Allow HTTP Requests on.
2. Creator Hub → the experience → **Secrets**: a secret named `SpotlightObserve` with the INGEST_KEY value and the
   relay's host (`game-stats-observe.figma-to-roblox.workers.dev`) as its domain. For Studio, the same under Game
   Settings → Security.
3. Publish. Add `"observe": true` to the game in `collector/games.json` (and `games.local.json` on the Mac) and its
   universe id to `UNIVERSES`.
