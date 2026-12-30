// Planning and Trends over plain requests: uploads and files (planfiles.js), games on cards, the Trends page and its
// word search. Everything else about boards and chat goes over the socket (plan.js).

const JSON_TYPE = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
const ASKS = 30, ASKS_IN = 5 * 60 * 1000; // looked-up words per person: each one asks Google and Wikipedia

export function createPlanHttp({ plan, files, trends, auth, universeOf }) {
  const asked = new Map(); // person -> [times]
  const slow = (id) => {
    const recent = (asked.get(id) || []).filter((time) => Date.now() - time < ASKS_IN);
    asked.set(id, recent);
    if (asked.size > 1000) asked.delete(asked.keys().next().value);
    return recent.length >= ASKS || !recent.push(Date.now());
  };

  // Answers when it's one of these; false when it isn't. who: the signed-in principal (null for a file: it has its own
  // way in). readBody(request, limit) parses JSON.
  async function handle(request, response, url, who, cors, readBody) {
    const send = (status, body, headers = {}) => { response.writeHead(status, { ...JSON_TYPE, ...cors, ...headers }); response.end(body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)); return true; };
    const file = /^\/v1\/plan\/file\/([A-Za-z0-9_-]{22})$/.exec(url.pathname)?.[1];
    if (file) {
      const me = plan.identify(auth.fileVisitor(request));
      if (!me) return send(401, { error: 'Sign in again.' });
      if (!['GET', 'HEAD'].includes(request.method) || !plan.mayRead(file, me) || !files.send(request, response, file)) return send(404, { error: 'not found' });
      return true;
    }
    if (!who) return false;
    const me = plan.identify(who);
    const get = request.method === 'GET', json = request.method === 'POST' && /^application\/json/.test(request.headers['content-type'] || '');
    try {
      if (url.pathname === '/v1/plan/pass' && json) return send(200, { ok: true }, { 'Set-Cookie': auth.filePass(request, who) });
      if (url.pathname === '/v1/plan/upload' && request.method === 'POST' && /^application\/octet-stream/.test(request.headers['content-type'] || '')) {
        const scope = url.searchParams.get('scope') || '';
        if (!plan.mayUpload(scope, me)) { request.resume(); return send(403, { error: "You can't add files there." }); }
        return send(200, await files.save(request, { person: me.id, owner: me.owner, name: url.searchParams.get('name'), scope }));
      }
      if (url.pathname === '/v1/plan/games' && get) return send(200, { games: await trends.games((url.searchParams.get('ids') || '').split(',').map(Number).filter((id) => Number.isSafeInteger(id) && id > 0).slice(0, 50)) });
      if (url.pathname === '/v1/plan/place' && get) {
        const place = Number(url.searchParams.get('id'));
        if (!Number.isSafeInteger(place) || place <= 0) return send(400, { error: "That isn't a Roblox game." });
        const universe = await universeOf(place).catch(() => null), game = universe && (await trends.games([universe]))[0];
        return game ? send(200, { game: { ...game, place } }) : send(404, { error: "Roblox doesn't know that game." });
      }
      if (url.pathname === '/v1/trends' && get) {
        const page = trends.page(url.searchParams.get('scope') || 'all');
        if (!page) return send(200, { waiting: true });
        if (String(request.headers['if-none-match'] || '').replace(/^W\//, '') === page.etag) return send(304, undefined, { ETag: page.etag });
        return send(200, page.json, { ETag: page.etag, 'Access-Control-Expose-Headers': 'ETag' });
      }
      if (url.pathname === '/v1/trends/word' && get) {
        const quick = url.searchParams.get('quick') === '1';
        if (!quick && slow(me.id)) return send(429, { error: 'That was a lot of words. Wait a few minutes.' });
        return send(200, await trends.lookup(String(url.searchParams.get('q') || '').slice(0, 60), quick));
      }
      if (url.pathname === '/v1/trends/followed' && get) return send(200, { words: plan.wordsOf(me.id) });
      if (url.pathname === '/v1/trends/follow' && json) { const body = await readBody(request); return send(200, { words: plan.follow(me, body.word, body.on === true) }); }
    } catch (error) {
      if (response.headersSent) return true;
      return send(400, { error: error.message });
    }
    return false;
  }
  return { handle };
}
