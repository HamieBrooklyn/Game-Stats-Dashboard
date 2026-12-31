# Game Stats

A private dashboard for every game that has the [Spotlight Admin](https://github.com/HamieBrooklyn/Spotlight-Admin) panel: players, funnels, money, live servers and player feedback across all games, live, with light and dark themes.

```
Roblox game servers ── every 60 s ──> each game's DataStore + MemoryStore   (Spotlight Admin's built-in stats)
                                              │ Open Cloud, read-only game stats
                                              ▼
Mac: collector (Node 24, SQLite)  ── launchd, starts at boot, restarts if it stops
      reads every game, keeps a copy, builds the same numbers as the in-game panel, serves the site and its API
                                              │ http://127.0.0.1:8090, published by its own Cloudflare Tunnel
                                              ▼
Browser: https://stats.pokepon.org ── sign in with Roblox, sees only their own games
```

**Why it's accurate:** the games already write their stats to their own DataStores; the collector only reads them, so nothing is counted twice and nothing is lost when the Mac is off (it catches up). The numbers come from a port of the panel's own math, checked against the package's real Luau (`collector/test/parity.test.js`). Days and hours are UTC, like the panel. Buckets are re-read until they're final (15 minutes after their hour/day ended) and the last two days are re-read every hour. What the collector adds on top, the 15-second "players online" samples and the sales feed (what each read of an hour bucket added), is backed up daily.

**Intended differences from the in-game panel:** D1 shows "—" instead of 0% before a day is old enough; the hour or day still in progress is drawn dashed; there's no Lookup tab (the Live page's players are the lookup, for whoever's online).

**Honest labels:** "Players" across games is a sum (someone who plays two games counts twice); per-game peaks aren't added up (the online line uses samples); D1 shows "—" until a day is old enough; Robux is what players spent (you keep about 70%).

## Pages

- **Getting around:** the games are down the left with how many are playing in each, the pages along the top; on a phone the games open from the button at the top and the pages are along the bottom (the rest under **More**). Every page is for the game picked on the left, or for all of them. A game's colour (its `"slot"`) and its Roblox thumbnail head its pages.
- **Cached** (folded, under the games on the left): games kept out of the way, like a project that's only just set up. See [Cached games](#cached-games).
- **Dev places** (a smaller row marked DEV under a game): the place its next update is tried out in, never counted. See [Dev places](#dev-places).
- **Next event** (a tag with the date and time, in your own time, under each game on the left, in the header of its pages, and in the Overview's table): the game's next Roblox event, dark from 24 hours before. Hover it (or click it in the header or the table) for the event itself: picture, title, text, when it starts and ends, how many are going, and a link to it. An event that's already on is only mentioned there; the tag always goes on to the next one (`collector/src/nextevent.js`, `site/assets/upcoming.js`).
  - **Is its update out?** The mark on the tag fills up: empty ring **Not published yet**, half **On 3 of 5 servers** (restart the rest), full **On every server**: the event starts by itself in all of them, nobody restarts anything. A diamond: the game starts it at another time than Roblox says. A dotted ring: the game has no auto events yet, so its version and servers are shown but nothing is claimed about the event.
  - **How it knows:** the games' servers say which events they have code for, and when they start them, in their heartbeat (`Events`, from Spotlight Admin's `AutoEvents.lua`; its AGENTS.md has how to add an event). That's put next to the start place's newest published version (Open Cloud, with the key, every minute) and the version each server runs. A version nobody has run yet is said to be just that.
  - **The events** are read every 10 minutes: ours with the account cookie (private ones too), friends' games' from Roblox's public list. Friends' games only show the event: their package is stats only.
- **Join game** (in the header of every page of one game, or press **J**): opens Roblox in that game, in whichever server Roblox picks, from the game's start place (`"placeId"` in `games.json` overrides it). For one particular server, use **Join server** on the Live page.
- **Range: 24h, 7d, 30d or Since update.** **Since update** counts from the game's latest update to now, and compares it with the same length of time just before the update. The update time is the marker the game's servers save when they first run a new place version (the lines on the charts). Under a day ago it counts by the hour from the update's hour; older, by UTC day from the update's day (at most the last 30 days). So the first hour or day also has some play from just before the update, and each page says so at the top. On the all-games pages each game counts from its own latest update (the Games table says which), and Money has no all-games chart over time.
- **Dates:** pick UTC days (up to 31) on a calendar that shades each day by its players, puts a dot in the game's colour on every update (the day's details list each version and its time), a flag on each game's release (its first day with 10+ new players, of the days the collector has) and an outlined flag on the day Roblox says it was created, and marks today. Quick picks: from the latest update, from the release, the last 7 days. Compared with as many days just before.
- **Last …:** any number of seconds, minutes or hours up to now (10 seconds to 48 hours), against the same length just before. The games only save hour and day buckets, so the collector keeps what each of its minute-by-minute reads of the current hour added (`data/minutes.db`, 2 days, not backed up): whole hours come from the buckets, part hours from those minute changes, and an hour from before the collector kept them is spread evenly (the page says when). It's exact to about a minute (servers save every minute). Players counted once, D1 and conversion need whole hours or days, so "Last …" shows joins, new players, sessions, time played, players online (average and peak, from the 15-second samples), Robux and purchases instead.
- **Overview**: all games (the board: players online over the last 24 hours, a lane per game on one clock, point at it or use the arrow keys to read every game at that minute, each lane on its own scale or all on one; then players, new, sessions, Robux, conversion, D1 and every game's status) or one game (the panel's Overview tab).
  On one game, **Benchmarks** are Roblox's six cards (Creator Hub → Analytics → Overview), counted live instead of once a day: see below.
- **Funnels**: one game's funnels (each player once per step), where players stop and quit, recent sessions.
- **Update** (`site/assets/update.js`): an open page looks every minute whether there's a newer version (`site/assets/version.json`), and then has a green **Update** button at the bottom of the games list. A press loads the new pages; what's new is said once after. In the Mac and Windows app the same button also updates the app itself. The version you have is next to your name.
- **What you earn** (the first part of Money; `collector/src/earnings.js`, `site/assets/earnings.js`): the same sales in your own currency, by day, week, month and year, with what's likely next (to a day you pick, or until an amount) and a converter for Developer Exchange and Roblox Wallet.
  - Players' Robux × 70% × Roblox's rate ($0.0038 per Earned Robux, $0.0054 for the share of US sales you say is at the 18+ rate) × the European Central Bank's exchange rate of the day (`fx.js`), less your own share, US tax (US sales only) and tax at home. Those settings are each person's own and the same on every device.
  - **How steady it is** (`steadiness` in `site/assets/earncalc.js`): the usual is the average of the last 30 whole days. Every day, week, month and year back from yesterday is held against it; how far off they are gives the range (8 out of 10) and a score, 100 for always the same, 50 for typically half or twice. With few of them to compare, how far off the forecast has been at that length counts too, and the row says it's an estimate. The score on top is the average of the four.
  - **When Roblox changes a rate or the Wallet comes to Europe:** `RATES` in `collector/src/earnings.js` (and its `checked` date), and the text under "Getting paid" in `site/assets/earnings.js`.
  - The prediction and its "likely between" are tried against the games' own past on every build. Cached games and dev places aren't counted; Creator Rewards, refunds and ad spend aren't in it.
- **Money**: one game or all of them.
  - **Sales right now:** this hour, the hour before, today and yesterday, plus a feed of the latest sales (about 1–2 minutes behind: servers merge every minute and the collector reads every minute).
  - **What to change:** suggestions on prices and prompts.
  - **Robux and purchases over time**, and each item over time.
  - **Every item:** price now, prompts, purchases, rate, Robux and its change, share, Robux per prompt.
  - **Price history:** every price change of the last 60 days, before and after.
  - **Where prompts come from**, and minutes played before the first purchase.

  The tiles and item numbers are the in-game panel's Money tab. Suggestions are things to test, not sure things:
  - An item that clearly sells far more easily than the game's typical item (and to at least 1 in 10 prompts) → try a higher price.
  - One that clearly sells far less easily, or not at all → try a lower one.
  - Hundreds of prompts and under 1% buying → show it at a better moment first.
  - A price change that earns less per prompt than before → undo it.

  "Clearly" means beyond a 90% interval, so a few lucky sales don't count. An item's price is what its sales cost (Robux ÷ purchases per day), so price changes are found without any setup. Rates and most suggestions need the game to report prompts (`Stats.prompt`) as well as purchases.
- **Roblox Home** (all games, or one game): how hard Roblox's Home pushes each game, by the hour. Roblox counts how often Home shows a game's thumbnail (impressions) and the plays that came from it (qualified plays) per thumbnail and hour, and its Analytics API hands those over with the key (`ThumbnailImpressions`, `ThumbnailQualifiedPlays` at `OneHour`, `collector/src/home.js`). Read every 30 minutes; Roblox's hours come **3–4 hours late** (the page says how late its newest hour is), and the collector keeps 35 days of them.
  - **Tiles:** impressions in Roblox's newest 6 hours against the same 6 hours a day and a week before (more = Home is giving the game more), impressions, qualified plays and play-through over 24 hours.
  - **Charts:** impressions per hour over 3 days against the same hours a day before, and play-through over the 6 hours up to each hour.
  - **Thumbnails on Home** (one game): each homepage thumbnail with its picture, whether it's in the game's thumbnail test, its share of impressions and its play-through over 7 days against the game's ("clearly" better or worse beyond a 90% interval). Roblox's test picks a winner per kind of player, so one that's lower overall can still win some.
  - Home's play-through by the day (`RFYPlayThroughRate`) only exists daily: it's on the Benchmarks cards. Roblox has nothing hourly for Recommended For You itself, neither in its API nor in Creator Hub; thumbnail impressions are what Home shows, so they're the hourly sign.
- **Ads** (all games, or one game): Ads Manager campaigns for our games across accessible accounts, live (`collector/src/ads.js`). Every 5 minutes the collector reads the campaigns and their ads (Open Cloud's Ads API) and Roblox's hourly sponsored-ad numbers per ad (`SponsoredAdsImpressions`, `SponsoredAdsClicks`, `SponsoredAdsSpendUsd` at `OneHour`, by `AdId`). Roblox fills the current hour as it goes, so these are about 5 minutes behind.
  - **Tiles:** today so far (UTC) against yesterday up to the same time: spent, impressions, clicks, click rate, cost per click, cost per thousand impressions, estimated plays and cost per play.
  - **Plays are estimated today:** Roblox counts plays from ads (`SponsoredAdPlays`) once a day, about 2 days late, so today's are clicks × the plays per click of Roblox's last 7 days with plays (the page says so).
  - **Charts:** clicks and spend per hour, the last 24 hours against the 24 before.
  - **Campaigns:** each one on now or run in the last 7 days: status (serving, learning…), budget per day, spent today, impressions, clicks, click rate and cost per click over 24 hours, spent over 7 days.
  - **Live ads** groups creative images by game and campaign. Both the campaign and ad must be serving. Each ad shows spend, clicks, impressions, click rate, cost per click, share and its six-hour click rate. The comparison uses a 90% Wilson interval against the campaign’s 24-hour click rate. Paused and recently shown ads stay accessible separately.
  - **Forecast** projects campaign spend, impressions and clicks for the next six hours or until the scheduled end, whichever comes first. It assumes the pace of up to six complete hours holds, including quiet hours. It needs 100 impressions across at least two hours. Changes in delivery or budget can change the outcome.
  - **Roblox's days:** spent, impressions, clicks, Roblox's plays, cost per play, plays per click and Roblox's estimated return on ad spend (`AdsRoasEstimateByUniverse`), per UTC day.
  - **Pause and resume** are owner-only. Confirm the ad or whole campaign before changing delivery. Resuming can spend money under the existing budget. The collector checks Roblox before and after each change and sends only the requested status. It never changes budgets, schedules or creatives.
- **Audience** (all games, or one game): how close our players are to the ideal player, and where the engaged ones come from (`collector/src/ideal.js`).
  - **The ideal player** plays games like ours and is willing to do the most in ours. *Plays games like ours*: 2+ of the games they favorited on Roblox (the Live page reads them) are in our game's Roblox genre and subgenre (Simulation → Physics Sim, say); unknown until their favorites are read (after 3 minutes in the game). *Does the most*: 2+ of four signs from the stats block in their save: comes back (played on 2+ days), plays long (30+ minutes in all), goes far (as many funnel steps as the game's top quarter of players, and more than the middle one) and spends (any Robux).
  - **The rings:** ideal in the middle (a match and 2+ signs), core round it (2+ signs, or a match and 1 sign; split into the four signs, with how many core and ideal players show each), casual outside (everyone else who played), and dashed round them all, how many times Roblox showed the game on Home and in ads. A dot per player of the last 3 days whose save was read (saves are kept 3 days), blue returning, amber new; past 360, the newest of each ring in proportion. Point at one for who it is, what they did and the games like ours they favorited. Worked out every 10 minutes.
  - **Getting closer?** Each UTC day's rings are kept, and the trend is the share of players who are ideal, and core or ideal, day by day.
  - **Where the engaged players come from:** Roblox doesn't say which player came from Home or an ad, so per source (Home recommendations, ads, friends, search, other) the page uses Roblox's own engagement levels (`DailyActiveUsers` by `FirstPlayAcquisitionSource` and `UserSegmentationEngagementLevel` with the key, every 3 hours; Roblox's days come 1–2 days late): unique players over Roblox's latest 7 or 30 days against the ones before, the share that's engaged (Medium or High) and highly engaged (High, Roblox's "highly engaged players"), Home and ad impressions over those days and the ads' cost per engaged player. A chart shows each source's engaged share over the 7 days up to each day, for 4 weeks.
- **Live**: players online and servers, every 15 seconds, and on one game who's in each server (`collector/src/players.js`):
  - **Who's playing**: everyone online as a bubble with their avatar (`site/assets/bubbles.js`). They fall towards the middle and push each other away without ever settling; who joins pops up, who leaves goes in a puff. Hover (or tap) for who it is, click for everything about them, drag one to push the others around and let go to throw it. Friends on Roblox who are in the same server hang on a **chain** and stay close: the game's servers ask Roblox about each player who joins (Spotlight Admin, `Player:IsFriendsWithAsync`) and name the pairs in their heartbeat (`Friends`). Only games with a Spotlight Admin copy that sends it show chains; Roblox's website only gives friend lists to signed-in accounts, so the collector can't look them up itself. The bigger the bubble, the better the player is for us, a score out of 100 (`fitOf` in `collector/src/ideal.js`): **time played** up to 30 (full at 3 hours), **Robux spent** up to 30 (full at R$ 200) and **closeness to the ideal player** up to 40 (half for favoriting games like ours, half for the Audience page's four signs). Time and Robux count less the more there is. Favorites are read after 3 minutes, so a new player's bubble can grow then. In friends' games, whose favorites aren't read, closeness is the signs alone. Reduced motion shows it still.
  - **Each server** is a card with its players' Roblox avatars. A blue ring is a **returning** player (the badge is their visit: ×5 is their 5th; a + means they played before the game kept stats), an amber one **new** (first visit), grey not read yet. The tiles and each card count them ("45 of 62 players are back"); the all-games Live table has a Returning column. Filter to returning or new; click a server's name to see only it.
  - **Where each player first came from**, under their name: how they first found the game as Roblox counts it (Home, Ads, Friends, Search, Continue, Picks, Charts…, Teleport, Links, or Pending while Roblox works out a new player's). Filter by it with the **First came from** chips (counts of everyone online). The game's servers ask Roblox when a player joins (Spotlight Admin, `AnalyticsService:GetPlayerSegmentsAsync`) and name it in their heartbeat, and it's kept in the player's stats block (`Source`), so it shows within a minute of joining. It's their first visit's way in, not today's, and Roblox gives no ad id (not which campaign). Only games with a Spotlight Admin copy from 2026-12-03 or later send it; the Audience page has Roblox's totals per source for every game.
  - **AFK and tabbed out:** a player who's had no input for 2 minutes (keys, mouse, touch, gamepad) is **AFK**, one whose Roblox window isn't focused (another app or tab, or the app in the background on a phone) is **tabbed out**. Their avatar fades with a tag saying which and for how long (AFK 4m, Tab 25m); each server says how many are away, the tiles count them, and **Right now** filters to active, AFK or tabbed out (the all-games Live table has an Away column). Each client tells its server when it changes (Spotlight Admin's `StatsReport`) and the heartbeat names who's away (`Away`), so it's up to about 45 seconds behind and a quick alt-tab between heartbeats may not show. Only games with a Spotlight Admin copy that sends it (2026-12-12 or later) show it; the others show no tag and "—".
  - **Click a player** to focus them (visit, days played, time played, Robux, first played, device, country), **click again or More** for everything: their stats, how far they got in each funnel (every step and when), their recent visits from the journey log (the game's last 300), and every other plain value in their save (cash, levels…).
  - **Where it comes from:** the servers' heartbeats name their players; the collector turns names into user ids (the journey log, else Roblox's public users API) and gets each avatar from Roblox's thumbnails API (daily). It reads each online player's **save** with the key when it first sees them and every 5 minutes while they stay (at most 24 reads a minute per game). Spotlight Admin's stats block is in it wherever the game keeps it (`Data.Stats` in a ProfileService profile, `stats`, `PanelStats`…). A visit counts as soon as the player joins: a save written before they joined is their visits so far + 1.
  - **Your players also like:** the games and genres the players favorited on Roblox, for the players online now or the last 7 days (the latest 5,000), for everyone, returning or new players. A share is how many of them favorited it; our own game is left out and our other games are marked. **Returning vs new** lists what one group favorites more than the other, in points of share (once each has 10 players). Each player's details list their favorited games too. Favorites are only what they liked enough to favorite, not everything they play; Roblox shares no play history, and badges now need a signed-in account.
  - **Favorites, gently:** a player's favorites are read (Roblox's public `games.roblox.com/v2/users/{id}/favorite/games`, the newest 100) only once they've stayed 3 minutes, at most 10 players a minute across every game, and kept a week. The favorited games' genres and icons come in batches of 50 and 100 a minute, the most favorited first. If Roblox asks to slow down, favorites wait 10 minutes. It's all Roblox's website: players never see anything in the game.
  - Only a summary of each save is kept (the stats block and the save's plain values), for 3 days after a player was last seen; who played and whether they were back, 8 days (for the 7-day favorites). Details are only shown for players online now.
  - **Join server** (on a server card, and on a focused player): opens Roblox in that very server (`roblox.com/games/start?placeId=…&gameInstanceId=…`), to see what's going on there yourself. It uses the place the server says it runs (its heartbeat's `Place`) or the game's start place from Roblox's games API (`"placeId"` in `games.json` overrides it). Private servers and Studio can't be joined from a link, so they have none.
- **Highly engaged players** (top of the Overview, all games and each game): a big counter towards Roblox's goal of 250, Roblox's own count of unique plays in 60 days by highly engaged players (age-checked, some account age and playtime in the game, a purchase anywhere on Roblox). A game reaching 250 finishes Roblox's evaluation for Roblox Kids and Select; 25 keeps it there. Only Roblox can count them (it doesn't publish the exact rules, and the games' stats have no per-player data). The collector reads them **live from Creator Hub** every 15 minutes (Roblox updates them hourly), with Roblox's current goal, when it has a Roblox sign-in (below); otherwise the owner copies the number in from Creator Hub → the experience → **Publish settings → Manage audience** with **Copy in** / **Update**. Every reading is kept, for the trend and the change since the last one.

  **Live from Creator Hub (optional):** Roblox has no public API for this, and its Open Cloud keys don't work for it, so the collector makes the same call Creator Hub's Manage audience page does (`GET apis.roblox.com/core-content/v2/universe/{id}/audience-reach`, `collector/src/audience.js`) with a signed-in account's `.ROBLOSECURITY` cookie, put in `collector/.env` as `ROBLOX_CREATOR_COOKIE`. That cookie is the whole account, so: best a second Roblox account that can only see the games (a group role that can see the experiences' settings), signed in on the Mac itself (Roblox may end a session used from another network), and never shared. The collector only sends it to apis.roblox.com and never logs it. It stops working when that account signs out or Roblox ends the session: the log says so, and the counter falls back to copying in. Roblox can change this call without notice.
- **Milestones and celebrations**: when a game reaches a milestone, every open dashboard celebrates it once (a banner plus confetti; the big ones get cannons, the biggest fireworks; "reduce motion" leaves only the banner). A browser that wasn't open shows the ones from the last 7 days it hasn't shown yet. Milestones are all time:
  - **Sales**: the first sale (fireworks), then 10, 50, 100, 500, 1K... purchases
  - **Playing at once**: 10, 25, 50, 100 (fireworks), 250, 500, 1K... players online in one game
  - **Highly engaged players**: 25, 50, 100, 150, 200 and 250 (fireworks)
  - **Players** (everyone who ever played: 100, 1K, 5K...) and **Robux spent** (R$ 100, 1K, 10K...)

  The collector checks after every read and saves each milestone once (`milestones` in SQLite, backed up with the rest). Its first check of a game saves what the game had already reached quietly, as history; several steps reached at once (copying in 140 engaged players) celebrate only the highest. Each game's Overview lists what it reached (🎉 has the party again) and how far it is from the next step of each kind.

## Plans, Trends and chat

- **Plans** (`#/plans`): boards for new games and updates. A board starts from a template (New game, Update, Blank) and holds notes, text, to-do lists, sections, shapes, drawings, pictures and videos (95 MB each), YouTube videos, links, trending words, Roblox games and arrows between any of them. Paste or drop anything; paste a Roblox or YouTube link and it becomes that game or video. Plans can belong to games: a game's Plans tab shows its own, and **Plan an update** is on every game page. Feedback has a **+** that puts what a player said on a plan.
- **Together**: **Share** invites people from your chat (change or only look) or makes a link. Everyone sees everyone's cursor, what they've picked and what they're writing in, live. Changes made offline are kept and sent when you're back. Undo only takes back your own.
- **The AI in the games' admin panels** (owner only, the page **AI**): in a game with Spotlight Admin 2.0+, the owner chats in the panel (`? double coins for ten minutes`), and the AI answers with words and the exact runs; from Claude Code, Codex or any AI app with MCP, our own MCP server (`/mcp`) looks at the games and proposes cards. Both know each game's numbers (the last 7 days, what sold, every funnel: `createGameStats`), never what players wrote: an AI that can run commands must not read orders in feedback. The level the owner sets on the AI page decides what waits for their press, there and in the game's chat: everything (the default), only the important (gifts to others, announcements, restarts, every server), nothing, or a level per command of each game (Custom). What no command does, the AI can write a script for (Luau, in games with the panel 2.2+ and `LoadStringEnabled`): those wait for the owner's press at every level, unless the script commands have one of their own under Custom. An AI can't change the level, and kicks, bans and wipes are never on a card: its token opens only the MCP. It runs on the owner's own `claude` and `codex`, without tools. Everything goes through the game's own MemoryStore and messaging (`collector/src/panel.js`, `mcp.js`), so games need no key. The key needs `memory-store.sorted-map:write` and `universe-messaging-service:publish` for this. With more than one owner, set `PANEL_OWNER_ID` in `collector/.env` to the Roblox user id whose subscriptions these are.
- **The AI on a board**: the owner's own Claude or Codex, through the `claude` and `codex` apps signed in on the Mac (no API key). Only the owner can ask; everyone on the board reads the answers. It gets the board, what's picked (pictures too), the trends, and the plan's games' stats when everyone on the board may see those games. It gets no tools and runs sandboxed, because anyone on a board can write in it (`collector/src/planai.js`). If Claude says it isn't signed in although it is in Terminal, run `claude setup-token` and put the token in `collector/.env` as `CLAUDE_CODE_OAUTH_TOKEN`.
- **Trends** (`#/trends`): which words, themes and title formulas in Roblox game titles are growing or fading (day, week, month), new games doing well, new Roblox searches and what's trending on Google. Look up any word: Roblox players, YouTube and Google searches and Wikipedia readers, each with its growth. Growth only counts games measured at both ends, so a new game on the charts isn't mistaken for growth; the whole of Roblox takes a week of counting before a week can be compared, our own genres have it at once.
- **Chat**: at the bottom right of every page. Roblox friends who have signed in are in it by themselves (needs `ROBLOX_CREATOR_COOKIE`); anyone else is added by username and says yes. Groups, pictures, and each board has its own chat.

Where it's kept: `collector/data/plan.db` (backed up daily to `data/backups`, 14 kept), `collector/data/plan-files/` (pictures and videos: not backed up) and `collector/data/trends.db`. `TRENDS=off` in `.env` stops reading the trends. Everything live goes over one socket, `/v1/live` (`sockets.js`, `plan.js`).

## Roblox's own numbers (Analytics API, hourly)

The collector also reads Roblox's own analytics for each game every hour, from the Open Cloud [Analytics Query API](https://create.roblox.com/docs/cloud/guides/analytics) (`collector/src/analytics.js`), with the same key: it needs **universe.analytics:read** for each experience (in the `universe-analytics` system) besides the DataStore and MemoryStore permissions. What it reads:

- **The Benchmarks cards' values, as Roblox counts them:** average session length, D1 and D7 retention, payer conversion, ARPPU and play-through rate, as 7- and 30-day averages of Roblox's complete UTC days (retention: its last 7 / 30 days that have a value), and daily: Roblox's latest day that has one. They show on each card next to the live number, and play-through rate (only Roblox has impressions) no longer needs copying in. The API has no 50th/90th percentiles, so those still come from the sources below.
- **Players at Roblox's "High" engagement level** over 60 days (`UserSegmentationEngagementLevel = High`), shown under the highly engaged players counter. Roblox doesn't say whether that's Audience Reach's count, so the counter itself stays the copied-in number.

If the key lacks the permission, the log says so and everything else works as before.

## Benchmarks (Roblox's, live)

The game's Overview shows Roblox's Benchmarks cards. The value on each is counted here from the game's own stats, every minute, with Roblox's definitions; where it stands is placed on Roblox's own 50th and 90th percentiles:

| Card | Roblox's definition | Counted here as |
| --- | --- | --- |
| Average playtime | Average session time: time in the game ÷ sessions | length of the sessions that ended ÷ how many ended |
| Day 1 / Day 7 retention | New players of a day who played again 1 / 7 days later | the day cohorts; only days whose day 1 / day 7 is over |
| Payer conversion rate | Share of daily active users who paid | paying players ÷ players, each once a day |
| ARPPU | Revenue per paying user per day | Robux spent × 70% (what you earn) ÷ paying players |
| Play-through rate | Plays per home-recommendation impression | not countable (only Roblox has impressions): Roblox's own number |

- **Live:** the window (7 or 30 days, like Roblox's) ends now, today so far included, and is pooled (all tops ÷ all bottoms), so a quiet day can't swing it. Roblox averages complete days instead; that number is in each card's ⓘ, to compare.
- **The 50th and 90th:** Roblox only shows them once a game has 100+ daily users, so each card takes the best source there is, and says which:
  0. **Roblox's own, from its Open Cloud benchmark API** with the key (`POST analytics-benchmark/v1/universes/{id}/benchmarks`, `collector/src/analytics.js`), hourly: Roblox's peer group per day (similar experiences when Roblox has one, else the genre), averaged over the 7 / 30 days. Roblox makes them once a day, about 2 days late; nothing faster exists. With the account cookie (below, under highly engaged players) comes **Roblox's own percentile** for the game on its latest day (Creator Hub's scorecard, `universe-analytics-insights`), shown on each card. With these, nothing needs copying in.
  1. Roblox's own for this game, copied in by the owner (**Copy in Roblox's percentiles** on the Overview: paste Roblox's whole Benchmarks section, or type them in; every week or two is plenty). Roblox's own values come from its API (above); only the 50th and 90th need copying.
  2. Average playtime: **measured live on the other games in the game's Roblox genre** (e.g. Simulation → Tycoon). Roblox's public data has every game's players online and visit count, and average session = players online × time ÷ new visits (on our own games, visits are ~92% of sessions, so it runs a little high). The collector finds them from Roblox's charts and search (only the ones Roblox files under the same genre, with 100+ visits a day, like Roblox's own benchmark pool), samples them every 10 minutes, and the percentile is your place among them. Retention, conversion and revenue aren't public for other games.
  3. Roblox's benchmarks copied in for another of our games in the same genre.
  4. Roblox-wide medians from GameAnalytics' 2026 Roblox report (playtime, D1, D7), not genre-specific.
- **The percentile:** a log-normal spread through Roblox's two marks (and through Roblox's own value at its own percentile, if copied in), rounded down like Roblox. On a real Roblox section that lands within 10 points of Roblox's on 5 of 6 cards; with Roblox's own point copied in, it's exact there.
- Days are UTC. If Roblox's numbers differ from these, the usual reasons: a different day boundary, Roblox counting sessions or purchases the game's stats don't see, and Roblox's daily averaging.
- **Feedback**: every game's feedback, newest first, filter by game, sentiment, status or text.

## Set up on the Mac (once)

**Quick way:** in Terminal on the Mac run

```
curl -fsSL https://raw.githubusercontent.com/HamieBrooklyn/Game-Stats-Dashboard/main/deploy/setup-mac.sh | bash
```

It does the steps below (asks for the key and your Mac password), checks the key against every game (`collector/scripts/check.js`), and prints the dashboard's address and secret. Safe to run again.

The steps by hand:

1. **Node 24**: `brew install node@24`, or the official build from nodejs.org (it shares nothing with Homebrew; pass its path as `NODE_BIN` in step 7).
2. **Clone** this repo somewhere permanent, e.g. `~/Developer/Game-Stats-Dashboard`.
3. **Open Cloud key** (Creator Dashboard → Open Cloud → API Keys → Create): add every game's universe with
   - DataStores: **Read Entry** and **List Entry Keys**
   - Memory Stores: **Read sorted map** (`memory-store.sorted-map:read`), and **Write sorted map** (`memory-store.sorted-map:write`) for the AI in the games' admin panels
   - Messaging Service: **Publish** (`universe-messaging-service:publish`), also for the AI in the games' admin panels
   - Analytics: **universe.analytics:read** (`universe-analytics`), for Roblox's own numbers, benchmarks, Home and the ads' numbers
   - Thumbnails: **universe.thumbnail:read**, for the Home page's thumbnails and thumbnail test
   - Ads: **ad.campaign:read** (the key's owner's Ads Manager), for the Ads page's campaigns

   For owner pause and resume controls, also enable **ad.campaign:write** on the collector key. This [Roblox permission](https://create.roblox.com/docs/cloud/guides/advertising) also grants broader campaign management access. Keep the key server-side and restrict it to your home IP if that's stable.
4. **`collector/.env`**: copy `collector/.env.example`, fill in the key, a dashboard secret (`openssl rand -base64 33`), and `ALLOWED_ORIGINS` as in the example. Optional `HEALTHCHECK_URL`: a free [healthchecks.io](https://healthchecks.io) ping, so you get an email when the Mac or collection stops.
5. **Games**: copy `collector/games.json` to `collector/games.local.json` (git ignores it, so the Mac's checkout stays clean and keeps updating) and fill in each game's universe id (Creator Dashboard → the game → the id in the URL), its stats store (`SpotlightAdminStats_v1` unless the game set `stats.store`), live map, `feedback` if it keeps feedback pages (`Meta` + `Page_N`) or one entry per player (`{ "store": "PogoFeedback_v1", "playerKey": "User_{id}" }`, each `{ name, list: [{ t, text }] }`), and `playerSave` for the Live page's players: the DataStore with each player's save and its key, `{id}` for the user id (e.g. `{ "store": "PlayerData", "key": "Player_{id}" }`; without it, Spotlight Admin's own `SpotlightAdminStatsPlayers_v1` / `u{id}`, for games with no `stats.playerData`).
   To change the list for everyone instead, edit `games.json` on GitHub.
6. **Public address** (optional; without it the dashboard is only on this Mac). Its own Cloudflare Tunnel, so another tunnel on the Mac is never touched:
   ```
   cloudflared tunnel create game-stats
   # write ~/.cloudflared/game-stats.yml from deploy/cloudflared.example.yml, then:
   cloudflared --config ~/.cloudflared/game-stats.yml tunnel route dns --overwrite-dns <tunnel id> stats.<your-domain>
   ```
   Pass `--config` (and the tunnel id) to `route dns`: without it, cloudflared takes the tunnel from `~/.cloudflared/config.yml` and points the name at that tunnel instead. Add the address to `ALLOWED_ORIGINS` and set `PUBLIC_URL`.
7. **Install**: `sudo bash deploy/install-mac.sh` (it finds Homebrew's `node@24`; for a Node elsewhere: `sudo NODE_BIN=/path/to/node bash deploy/install-mac.sh`) — never sleep and restart after a power cut, the collector (and the optional tunnel) start at boot, updates every 10 minutes (pull, test, restart; it rolls back if tests fail), logs rotate.
8. **Check**: `curl -s http://127.0.0.1:8090/health` says `"ok": true` once every game with stats is read (it only answers on the Mac itself).

After pulling changes to `deploy/` (the launchd files), run the install again; everything else updates by itself.

**FileVault:** with FileVault on, a Mac that restarts after a power cut waits at the unlock screen and nothing starts until someone logs in. For a stats box, either turn FileVault off (System Settings → Privacy & Security), or accept that a power cut needs you at the Mac. The stats themselves are safe either way (they live in the games' DataStores).

## Open the dashboard

https://stats.pokepon.org (or http://127.0.0.1:8090 on the Mac).

Or the **app for Mac and Windows**: [download it](https://github.com/HamieBrooklyn/Game-Stats-Dashboard/releases/latest). It opens with the last numbers at once and keeps who's playing in the menu bar or tray. See [app/README.md](app/README.md).

Or the **app for Android and iPhone**, with widgets: [download it](https://github.com/HamieBrooklyn/Game-Stats-Dashboard/releases?q=phone-v). See [phone/README.md](phone/README.md).

## Sign in with Roblox, invites and permissions

- **Who gets in:** anyone with a Roblox account, while **Anyone with a Roblox account** is on (**People**; it is by default). They see nothing until they add a game or you tick some for them. Turn it off and new people need an invite: a link you make on **People** (or `node scripts/invite.js` on the Mac) that works once and expires in 7 days. Removing someone signs them out at once and keeps them out until you let them back in. **Roblox's limit:** an app Roblox hasn't reviewed can only be used by 10 people; ask for a review in the Creator Dashboard for more.
- **What they see:** the games they added themselves (see "Friends' games"), **plus the games you tick for them on People** (open "Games they see", tick, Save; it works at once and stays across sign-ins). Nothing else: the all-games totals and feedback are built from their games alone. The owner sees every game.
- **Why you pick who sees your games:** Roblox can't say who works on which game. Its consent screen has shared none of our group-owned games, its group-wide flags (`viewUniverseAnalytics`, `manageGroupUniverses`) don't match per-game access, and plain group members include players (Roll a Car Show rewards joining its group).
- **Changing icons:** everyone who sees a game can look at its Icons page, but only people the owner ticks under **Game icons** on People can change anything there (it changes the live icon on Roblox). Off for new members; those who were in before this switch existed kept it.
- **Countdown overlay:** on a game's Icons page, **Turn on** counts down to every Roblox event on the game's own icon, with nothing to draw: the icon goes darker, with a white hourglass and the time left ("24 HOURS", "15 MINS"), then just a big "NOW" in the middle while the event is on. Pick the times there. It's off until someone turns it on. The collector draws one picture for each time and uploads it to Roblox once (as Open Use, like every game icon); a new primary icon gets new ones by itself, and so does an icon changed by hand on Roblox. Your own event icons still work, with or without it, and one for the same time (or for during the event) goes on instead. If the primary icon belongs to another creator than the game, Roblox won't take it back after a countdown, so a copy owned by the game's creator is uploaded and used. The look is in `site/assets/overlay.js` (raise `VERSION` there when it changes).
- **What's kept:** their Roblox user id, username, display name, the games they added and the ones you gave them. Roblox's tokens are used once at sign-in and revoked.
- **The owner's secret** (`DASHBOARD_SECRET`) still signs in as the owner, from the Mac or anywhere: it's the fallback if Roblox sign-in breaks.

**Setting it up (once):**
1. Creator Dashboard → **OAuth 2.0 Apps** → Create. Redirect URL: `https://stats.pokepon.org/auth/callback`. Permissions: `openid` and `profile`. (With an experience permission as well, and the full list in `ROBLOX_OAUTH_SCOPES`, Roblox also asks which experiences to share, and people see those of yours too.)
2. Put its client id and secret in `collector/.env` (`ROBLOX_OAUTH_CLIENT_ID`, `ROBLOX_OAUTH_CLIENT_SECRET`) with `PUBLIC_URL`, and restart the collector.
3. Make your own owner invite on the Mac: `cd collector && node scripts/invite.js --owner`, open it, sign in with Roblox.

An app Roblox hasn't reviewed works for up to 10 different Roblox accounts; for more, submit it for review.

## Host the site somewhere else (optional)

`site/` also works from GitHub Pages: set `window.STATS_API` in `site/config.js` to an HTTPS address for the collector (step 6) and add the site's origin to `ALLOWED_ORIGINS`. Every push to `main` that touches `site/` publishes it.

## Try it locally

`cd collector && npm run demo`, then open http://127.0.0.1:8091 (secret `demo-secret-demo-secret-1234`): made-up stats for two games through the real collector.

## Tests

`cd collector && npm test`: the port matches the package's Luau (`test/parity-data.lua` makes the fixture in Roblox Studio), and the collector end to end against a fake Open Cloud. CI runs them on every push.

## Cached games

A cached game is on the dashboard but out of the way: it isn't in the main list, and nothing that adds up, compares or ranks the games counts it (all-games pages, "our other games", the alerts). It's collected like any other game, all its own pages work, and it can't make `/health` fail, so a project can be added the day it's created, before it's published or has any stats.

- **Add one:** give the game `"cached": true` in the games list, next to its other fields:
  ```json
  { "id": "my-new-game", "name": "My New Game", "universeId": 1234567890, "slot": 6, "cached": true }
  ```
  On the Mac `collector/games.local.json` is the list that counts when it exists, so put a new game in both it and `collector/games.json`, then restart the collector.
- **On the dashboard:** open **Cached** under the games on the left (on a phone: the game button at the top). **Bring out** moves a game to the main list. On a game's own page the button is **Move to cache**, or **Bring out of cache**. Only the owner has these buttons.
- `"cached"` is only how a game starts. Once it's been moved on the dashboard, that choice wins (it's saved in the database, so it's the same on every device and survives restarts and updates), whatever the games list says later.

## Dev places

A dev place, where the next update is tried out, is a game of its own on Roblox (another universe id). On the dashboard it's connected to its main game: a smaller row marked **DEV** right under it in the list (under Cached when the main game is there), and each one's header links to the other. All its own pages work, and it's changed separately: on the AI page it has its own levels per command under **Custom**. (The other levels are one setting for every game.)

- **Add one:** give it an entry like any other game, in `collector/games.json` and on the Mac in `collector/games.local.json`, with its main game's id as `devOf`, and restart the collector:
  ```json
  { "id": "my-game-dev", "name": "My Game [DEV]", "universeId": 1234567891, "slot": 6, "devOf": "my-game" }
  ```
  The API key needs access to its universe too.
- **Never counted:** not in totals, comparisons, rankings, milestones, the sales feed, alerts or `/health`, and it can't be moved in or out of the cache (`"cached"` does nothing on it).
- **Who sees it:** the owner, and members it's ticked for on the People page. Seeing the main game doesn't include it, and who only sees the dev place isn't told which game it's of.
- **`devOf` is checked at start:** the main game has to be on the list and can't be a dev place itself. A wrong one gets a line in the log, and the place is listed on its own, still marked DEV and never counted.
- **Nothing is shared:** no stats, settings or AI levels go from one to the other (`collector/src/cached.js`).

## Friends' games

Anyone who signs in can add their own Roblox games on **Add a game** and see their stats here. It takes three steps, all on that page: choose the games, send one message to their AI, publish. The message links to [Game-Stats-Roblox](https://github.com/HamieBrooklyn/Game-Stats-Roblox), the stats and feedback package on its own (no admin panel), with instructions their AI follows to put it in the game.

**No Roblox key changes hands.** Roblox can't make an Open Cloud key for someone through a sign-in, its sign-in can't read a game's stats, and its docs say never to give a key to anyone else's app. So a friend's game isn't read like ours: it sends its stats.

- **How it sends them** (`collector/src/pushed.js`): one of the game's servers posts to `POST /v1/ingest` every 30 seconds, with the game's *connection code*. The answer lists what the dashboard is missing (`want`), so the game catches up by itself after the Mac was off. The game's own DataStore stays the real record.
- **Connection codes** are only good for sending one game's stats, and only their hashes are kept. The newest three work, so an update doesn't cut off servers still running the version before. **Disconnect** stops them all.
- **Setup codes** (`collector/src/setup.js`) are in the message for the AI. One works for two days and lets the AI list that person's games and get a connection code for them (`GET /v1/ai/games`, `POST /v1/ai/connect`), nothing else.
- **Which games someone can add** (`collector/src/robloxgames.js`): their own, and those of groups they have a role in, from Roblox's public data. Others by link, when they or their group own it. You can add any game by link. At most 10 a person, 50 in all.
- **For you** they're under **Friends' games** on the left: never in your list, totals or comparisons, and they can't make `/health` fail. **People** lists them, and removing one deletes its stats.
- **What they don't have:** Audience, Roblox Home, Ads, Icons and the live highly engaged count. Those come from your own Roblox key and account.
- **What the Mac carries:** a game sends about 50 KB a minute without splits by platform, country and so on (those are 99% of our own games' data). Its pages are built only when someone opens them.
## When a game gets stats

Update its Spotlight Admin copy (the package has the stats built in), pass its `stats` options, publish, then add its universe id to `games.json`. The dashboard shows "No stats yet" until its first stats arrive.
