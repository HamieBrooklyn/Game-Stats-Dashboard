// What planning and chat ask Roblox: who someone's friends are, who a username is, avatars. And what the AI is told
// about one of our games, from the pages the dashboard already has.

const USERS = 'https://users.roblox.com/v1';

export function createPlanRoblox({ cookie = '', fetcher = fetch }) {
  async function ask(url, options = {}) {
    const response = await fetcher(url, { ...options, headers: { Accept: 'application/json', ...options.headers }, signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error(`${new URL(url).host} answered ${response.status}`);
    return response.json();
  }
  return {
    // Roblox only answers this for a signed-in account, so it's asked with the one the Audience page uses. null: there's
    // none, and people add each other by hand.
    async friendsOf(id) {
      if (!cookie) return null;
      const answer = await ask(`https://friends.roblox.com/v1/users/${id}/friends`, { headers: { Cookie: `.ROBLOSECURITY=${cookie}` } });
      return (answer?.data || []).map((friend) => friend?.id).filter(Number.isSafeInteger);
    },
    // The game a pasted roblox.com/games/<place> link is about
    async universeOf(place) {
      const answer = await ask(`https://apis.roblox.com/universes/v1/places/${place}/universe`);
      return Number.isSafeInteger(answer?.universeId) ? answer.universeId : null;
    },
    async findUser({ id, name }) {
      const user = id ? await ask(`${USERS}/users/${id}`).catch(() => null)
        : (await ask(`${USERS}/usernames/users`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ usernames: [name], excludeBannedUsers: true }) }))?.data?.[0];
      return Number.isSafeInteger(user?.id) ? { id: String(user.id), name: user.displayName || user.name } : null;
    },
    async facesOf(ids) {
      const answer = await ask(`https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${ids.join(',')}&size=100x100&format=Png&isCircular=false`);
      return Object.fromEntries((answer?.data || []).filter((entry) => /^https:\/\/[a-z0-9.-]+\.rbxcdn\.com\//i.test(entry?.imageUrl || '')).map((entry) => [String(entry.targetId), entry.imageUrl]));
    },
  };
}

const percent = (value) => (Number.isFinite(value) ? `${(value * 100).toFixed(1)}%` : 'unknown');
const minutes = (value) => (Number.isFinite(value) ? `${(value / 60).toFixed(1)} min` : 'unknown');
const count = (value) => (Number.isFinite(value) ? String(Math.round(value)) : 'unknown');

// getView: viewGate's. gameById(id): one of ours or a friend's.
export function createGameFacts({ getView, gameById }) {
  return async (id) => {
    const game = gameById(id);
    if (!game) return null;
    const who = { games: game.push ? [id] : null };
    const read = async (path, params = '') => { const view = await getView(path, new URLSearchParams(params), who); return view ? JSON.parse(view.json) : null; };
    const overview = await read('/v1/overview', 'range=7d');
    const row = [...(overview?.games || []), ...(overview?.cached || []), ...(overview?.dev || [])].find((entry) => entry.id === id);
    const feedback = ((await read('/v1/feedback'))?.items || []).filter((item) => item.game === id).slice(0, 30);
    const event = row?.events?.next;
    const text = row ? [`${JSON.stringify(row.name || game.name)}, one of their own games, last 7 days:`,
      `playing now ${count(row.online)}, players ${count(row.players)}, new players ${count(row.newPlayers)}, average session ${minutes(row.avgSession)}, back the next day (D1) ${percent(row.d1)}, Robux ${count(row.robux)}, days live ${count(row.daysLive)}`,
      ...(event?.title ? [`next event: ${JSON.stringify(event.title)}${event.start ? `, ${new Date(event.start * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC` : ''}`] : [])].join('\n') : JSON.stringify(game.name);
    return { text, feedback: feedback.length ? `Players' feedback in ${JSON.stringify(game.name)}, newest first:\n${feedback.map((item) => `- (${item.sentiment || 'no mood'}) ${String(item.text).replace(/\s+/g, ' ').slice(0, 300)}`).join('\n')}` : '' };
  };
}

const said = (value, format) => {
  if (!Number.isFinite(value)) return 'unknown';
  if (format === 'pct') return percent(value);
  if (format === 'dur') return minutes(value);
  return format === 'num' ? value.toFixed(1) : count(value);
};
const tilesText = (widgets) => (widgets.find((widget) => widget?.Type === 'Tiles')?.Items || [])
  .map(({ Label, Value, Prev, Format }) => `${Label} ${said(Value, Format)}${Number.isFinite(Prev) ? ` (week before ${said(Prev, Format)})` : ''}`).join(', ');

// What the AI in a game's admin panel, and our MCP, know of its numbers: the facts, both weeks' tiles, what sells and
// every funnel. Numbers only, never what players wrote: that AI can run commands, so feedback could give it orders.
export function createGameStats({ getView, gameById }) {
  const facts = createGameFacts({ getView, gameById });
  return async (id) => {
    const about = await facts(id);
    if (!about) return '';
    const page = async (name, range) => { const view = await getView(`/v1/games/${id}/${name}`, new URLSearchParams({ range }), { games: null }); return view ? JSON.parse(view.json).widgets : []; };
    const [overview, money, funnels] = await Promise.all([page('overview', '7d'), page('money', '7d'), page('funnels', '30d')]);
    const items = (money.find((widget) => widget?.Type === 'Items')?.Rows || []).filter((row) => row.Bought > 0).slice(0, 15);
    const steps = funnels.filter((widget) => widget?.Type === 'Funnel' && widget.Kind !== 'Events' && widget.Steps.some((step) => step.Value > 0));
    return [about.text,
      tilesText(overview) && `The last 7 days: ${tilesText(overview)}`,
      tilesText(money) && `Money, the last 7 days: ${tilesText(money)}`,
      items.length && `What sold, the last 7 days (Robux, bought, prompts): ${items.map((row) => `${row.Item} ${count(row.Robux)}, ${count(row.Bought)}, ${count(row.Prompts)}`).join('; ')}`,
      steps.length && `Funnels, the last 30 days (players who reached each step, in order):\n${steps.map((funnel) => `- ${funnel.Title}${funnel.Kind === 'Repeat' ? ' (each player once a day)' : ''}: ${funnel.Steps.map((step) => `${step.Label} ${count(step.Value)}`).join(', ')}`).join('\n')}`,
    ].filter(Boolean).join('\n');
  };
}
