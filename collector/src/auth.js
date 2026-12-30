// Who may see what. Two ways in:
// - Sign in with Roblox (OAuth 2.0 + PKCE). While sign-up is open (a switch on the People page, on by default) anyone
//   can, and adds their own games on the "Add a game" page (pushed.js); while it's closed only members and people with an
//   invite (a single-use link the owner makes) get in. Somebody the owner removed can't come back until the owner
//   lets them. A member sees the games they added and the ones the owner gives them. The Roblox token is used once
//   (who they are) and then revoked: nothing of it is kept.
// - The dashboard secret (DASHBOARD_SECRET): the owner's own key, for this Mac and as a fallback.
// Sessions are signed tokens (expiry + who, HMAC'd with the secret), sent as an HttpOnly cookie (Roblox sign-in)
// or a Bearer header (secret). Members are looked up on every request, so removing someone works at once.
// - The Mac and Windows app (app/): it opens /auth/app in the browser, the person signs in with Roblox as always, and the
//   browser hands the app a code on 127.0.0.1 that only works together with the app's own secret half (PKCE). The app's
//   token lasts longer and is only ever a Bearer header; its pages get a short one, like the owner's secret gives.
//   The phone app (phone/) does the same with `to=phone`: the browser opens gamestats://signed-in instead of 127.0.0.1.

import crypto from 'node:crypto';
import { nameApart } from './cached.js';

const SECRET_SESSION_HOURS = 12;
const ROBLOX_SESSION_DAYS = 7;
const INVITE_DAYS = 7;
const APP_SESSION_DAYS = 60; // renewed whenever the app runs
const APP_CODE_TTL = 2 * 60 * 1000;
const LOGIN_TTL = 10 * 60 * 1000; // a sign-in has 10 minutes to come back from Roblox
const MAX_PENDING = 500;
const OWNER = 'owner'; // the session id of the secret

const b64url = (bytes) => Buffer.from(bytes).toString('base64url');
const random = (size) => b64url(crypto.randomBytes(size));
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('base64url');

// What Roblox's consent shared, for the log (ids only, nothing secret): "Group 123: 2 experiences; User 456: none"
export function describeResources(resources) {
  const infos = resources?.resource_infos || [];
  if (!infos.length) return 'nothing';
  return infos.map((info) => {
    const owner = `${info.owner?.type || '?'} ${info.owner?.id || '?'}`;
    const kinds = Object.entries(info.resources || {}).map(([kind, value]) => `${kind} [${(value?.ids || []).join(', ')}]`);
    return `${owner}: ${kinds.length ? kinds.join(', ') : 'none'}`;
  }).join('; ');
}

export function parseCookies(header) {
  const cookies = {};
  for (const part of String(header || '').split(';')) {
    const index = part.indexOf('=');
    if (index > 0) cookies[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return cookies;
}

// Requests through the tunnel arrive as http from cloudflared, but the visitor used https
const isHttps = (request) => /"scheme":"https"/.test(String(request.headers['cf-visitor'] || '')) || request.headers['x-forwarded-proto'] === 'https';

function cookie(name, value, { maxAge, path = '/', secure }) {
  return `${name}=${encodeURIComponent(value)}; Path=${path}; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

// options: { db, games, pushed, secret, oauth: { clientId, clientSecret, publicUrl, scopes, base }, log, now }
// pushed: friends' games (pushed.js), a list that can grow
export function createAuth({ db, games: ours, pushed = [], secret, oauth = {}, log = () => {}, now = () => Date.now() }) {
  const every = () => [...ours, ...pushed];
  const sign = (payload) => crypto.createHmac('sha256', secret).update(`session:${payload}`).digest('base64url');
  const robloxReady = Boolean(oauth.clientId && oauth.clientSecret && oauth.publicUrl);
  const apis = (oauth.base || 'https://apis.roblox.com').replace(/\/$/, '');
  const redirectUri = robloxReady ? `${oauth.publicUrl.replace(/\/$/, '')}/auth/callback` : '';
  // Only who they are. With an experience scope added (e.g. universe.user-restriction:read) Roblox's screen also asks
  // which experiences to share, and a member then sees those of ours too.
  const scopes = oauth.scopes || 'openid profile';
  const askGames = /(^|\s)universe/.test(scopes);
  const pending = new Map(); // state -> { verifier, invite, app, at }
  const appCodes = new Map(); // sha256(code) -> { id, challenge, at }: an app that's about to be signed in

  function issue(who, hours) {
    const expires = now() + hours * 3600 * 1000;
    const payload = `${expires}.${who}`;
    return { token: `${payload}.${sign(payload)}`, expires };
  }

  // The session's owner, or null. who: "owner" (the secret), a Roblox user id, or "app" and one (the app's own token).
  function verify(token) {
    const match = /^(\d+)\.(owner|(?:app)?\d+)\.([\w-]+)$/.exec(String(token || ''));
    if (!match || Number(match[1]) < now()) return null;
    const expected = Buffer.from(sign(`${match[1]}.${match[2]}`));
    const given = Buffer.from(match[3]);
    if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
    return match[2];
  }

  // A member's games: the ones they added, what the owner gave them and what Roblox shared at their last sign-in, in
  // games.json order
  const seenBy = (member) => every().filter((game) => member.games.includes(game.id) || (member.granted || []).includes(game.id) || (game.push && game.addedBy === member.id)).map((game) => game.id);

  // The games one person sees (null = every one), for deciding what may be shown to them together with others
  function gamesFor(id) {
    const member = db.member(String(id));
    return !member ? [] : member.role === 'owner' ? null : seenBy(member);
  }

  // Pictures and videos on a page are asked for by the browser itself, which can't send the Bearer token the owner's
  // secret gives: this cookie, only ever sent for those, stands in for it
  const filePass = (request, who) => cookie('gs_files', issue(who.id, SECRET_SESSION_HOURS).token, { maxAge: SECRET_SESSION_HOURS * 3600, path: '/v1/plan/file', secure: isHttps(request) });
  const fileVisitor = (request) => principal(request) || principal({ headers: { authorization: `Bearer ${parseCookies(request.headers.cookie).gs_files || ''}` } });

  // { id, role, name, games: null (every game) or [ids], icons: may change icons }, or null when not signed in
  function principal(request) {
    const bearer = /^Bearer (\S+)$/.exec(request.headers.authorization || '');
    const who = (bearer ? verify(bearer[1])?.replace(/^app/, '') : verify(parseCookies(request.headers.cookie).gs_session));
    if (!who) return null;
    if (who === OWNER) return { id: OWNER, role: 'owner', name: 'Owner (secret)', games: null, icons: true };
    const member = db.member(who);
    if (!member) return null; // removed since
    return {
      id: member.id, role: member.role, name: member.displayName || member.username || member.id, username: member.username,
      games: member.role === 'owner' ? null : seenBy(member), icons: member.role === 'owner' || member.icons === true,
    };
  }

  function checkSecret(given) {
    const a = crypto.createHash('sha256').update(String(given || '')).digest();
    const b = crypto.createHash('sha256').update(secret).digest();
    return crypto.timingSafeEqual(a, b);
  }

  // --- Invites ---
  function createInvite({ role = 'member', note = '', days = INVITE_DAYS } = {}) {
    if (!['member', 'owner'].includes(role)) throw new Error('bad role');
    const code = random(24);
    const at = Math.floor(now() / 1000);
    const id = db.addInvite(sha256(code), role, String(note).slice(0, 120), at, at + Math.round(days * 86400));
    const base = (oauth.publicUrl || '').replace(/\/$/, '');
    return { id, code, link: `${base}/?invite=${code}`, expiresAt: at + Math.round(days * 86400) };
  }

  function inviteState(row, at) {
    if (row.revoked) return 'revoked';
    if (row.used_by) return 'used';
    if (row.expires_at < at) return 'expired';
    return 'open';
  }

  function people() {
    const at = Math.floor(now() / 1000);
    const names = Object.fromEntries(every().map((game) => [game.id, nameApart(game)]));
    const members = db.members();
    const nameOf = Object.fromEntries(members.map((member) => [member.id, member.displayName || member.username || member.id]));
    return {
      members: members.map((member) => ({
        id: member.id, username: member.username, displayName: member.displayName, role: member.role,
        games: member.role === 'owner' ? ['Every game'] : seenBy(member).map((id) => names[id]),
        shared: member.games.filter((id) => names[id]), added: pushed.filter((game) => game.addedBy === member.id).map((game) => game.id), granted: (member.granted || []).filter((id) => names[id]),
        icons: member.role === 'owner' || member.icons === true,
        createdAt: member.createdAt, lastLogin: member.lastLogin,
      })),
      allGames: every().map((game) => ({ id: game.id, name: nameApart(game), ...(game.push ? { friend: true, addedBy: nameOf[game.addedBy] || null } : {}) })),
      open: isOpen(), blocked: db.blocked(),
      invites: db.invites().map((row) => ({
        id: row.id, role: row.role, note: row.note, createdAt: row.created_at, expiresAt: row.expires_at,
        state: inviteState(row, at), usedBy: row.used_by ? nameOf[row.used_by] || row.used_by : null,
      })),
    };
  }

  function removeMember(id, by) {
    const member = db.member(id);
    if (!member) return false;
    if (member.role === 'owner' && db.ownerCount() <= 1 && by !== OWNER) throw new Error("You can't remove the last owner.");
    // Out, and they can't just sign in again
    db.block(member.id, member.displayName || member.username, Math.floor(now() / 1000));
    return db.removeMember(id);
  }

  // Whether anyone with a Roblox account can sign in, or only invited people
  const isOpen = () => db.setting('open_signup') !== '0';
  function setOpen(open) {
    if (typeof open !== 'boolean') throw new Error('Say whether anyone can sign in: true or false.');
    db.putSetting('open_signup', open ? '1' : '0');
    return open;
  }

  // The owner gives a member games (all of them replace the earlier choice); returns the ids kept
  function grantGames(id, gameIds) {
    const member = db.member(id);
    if (!member) throw new Error('No such member.');
    if (!Array.isArray(gameIds)) throw new Error('games must be a list.');
    const kept = every().filter((game) => gameIds.includes(game.id)).map((game) => game.id);
    db.grantGames(member.id, kept);
    return kept;
  }

  // The owner lets a member change their games' live Roblox icons, or stops them
  function allowIcons(id, allowed) {
    if (typeof allowed !== 'boolean') throw new Error('Say whether they may change icons: true or false.');
    if (!db.allowIcons(String(id), allowed)) throw new Error('No such member.');
    return allowed;
  }

  // --- Sign in with Roblox ---
  // app: { challenge, port (null: the phone app), state } when it's the app signing in (appLogin)
  function startLogin(request, invite, app = null) {
    if (!robloxReady) return { location: '/?auth_error=not_configured' };
    for (const [state, entry] of pending) if (now() - entry.at > LOGIN_TTL) pending.delete(state);
    if (pending.size >= MAX_PENDING) return { location: '/?auth_error=busy' };
    const state = random(24);
    const verifier = random(32);
    pending.set(state, { verifier, invite: typeof invite === 'string' && invite.length <= 64 ? invite : '', app, at: now() });
    const query = new URLSearchParams({
      client_id: oauth.clientId, redirect_uri: redirectUri, scope: scopes, response_type: 'code',
      // Roblox requires the account picker for apps with experience scopes; consent lets them re-pick their games
      prompt: 'select_account consent',
      state, code_challenge: sha256(verifier), code_challenge_method: 'S256',
    });
    return {
      location: `${apis}/oauth/v1/authorize?${query}`,
      // ties the sign-in to this browser, so nobody can finish it with a link
      cookies: [cookie('gs_login', state, { maxAge: LOGIN_TTL / 1000, path: '/auth', secure: isHttps(request) })],
    };
  }

  async function post(path, fields) {
    const response = await fetch(`${apis}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ ...fields, client_id: oauth.clientId, client_secret: oauth.clientSecret }),
      signal: AbortSignal.timeout(15000),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`${path} ${response.status} ${text.slice(0, 200)}`);
    return text ? JSON.parse(text) : {};
  }

  // Back from Roblox: who is it, which experiences did they share, may they come in
  async function finishLogin(request, url) {
    const secure = isHttps(request);
    const clear = cookie('gs_login', '', { maxAge: 0, path: '/auth', secure });
    let front = '/?'; // where they end up: the dashboard, or the app that asked
    const fail = (code) => ({ location: `${front}auth_error=${code}`, cookies: [clear] });
    const state = url.searchParams.get('state') || '';
    const entry = pending.get(state);
    pending.delete(state);
    if (!entry || now() - entry.at > LOGIN_TTL || parseCookies(request.headers.cookie).gs_login !== state) return fail('expired');
    if (entry.app) front = `${entry.app.port ? `http://127.0.0.1:${entry.app.port}/` : 'gamestats://'}signed-in?state=${entry.app.state}&`;
    if (url.searchParams.get('error')) return fail('denied');
    const code = url.searchParams.get('code');
    if (!code) return fail('denied');

    let tokens;
    try {
      tokens = await post('/oauth/v1/token', { grant_type: 'authorization_code', code, code_verifier: entry.verifier });
      const userinfo = await (await fetch(`${apis}/oauth/v1/userinfo`, { headers: { Authorization: `Bearer ${tokens.access_token}` }, signal: AbortSignal.timeout(15000) })).json();
      const resources = askGames ? await post('/oauth/v1/token/resources', { token: tokens.access_token }) : null;
      const universes = new Set();
      for (const info of resources?.resource_infos || []) for (const id of info.resources?.universe?.ids || []) universes.add(String(id));
      const userId = String(userinfo.sub || '');
      if (!/^\d+$/.test(userId)) throw new Error('no user id from Roblox');
      const shared = ours.filter((game) => game.universeId && universes.has(String(game.universeId))).map((game) => game.id);
      const result = admit({ id: userId, username: userinfo.preferred_username, displayName: userinfo.name || userinfo.nickname }, shared, entry.invite);
      if (result.error) return fail(result.error);
      log(`signed in with Roblox: ${userinfo.preferred_username || userId} (${result.member.role}${entry.app ? ', in the app' : ''}${askGames ? `, ${shared.length} game${shared.length === 1 ? '' : 's'} shared; Roblox shared ${describeResources(resources)}` : ''}${result.fresh ? ', new' : ''})`);
      if (entry.app) {
        const code = random(24);
        appCodes.set(sha256(code), { id: userId, challenge: entry.app.challenge, at: now() });
        return { location: `${front}code=${code}`, cookies: [clear] };
      }
      const session = issue(userId, ROBLOX_SESSION_DAYS * 24);
      return {
        location: '/',
        cookies: [clear, cookie('gs_session', session.token, { maxAge: ROBLOX_SESSION_DAYS * 86400, secure })],
      };
    } catch (error) {
      log(`Roblox sign-in failed: ${error.message}`);
      return fail('failed');
    } finally {
      // Nothing of Roblox's tokens is kept: revoking the refresh token ends the grant
      if (tokens?.refresh_token) await post('/oauth/v1/token/revoke', { token: tokens.refresh_token }).catch((error) => log(`revoking Roblox's token failed: ${error.message}`));
    }
  }

  // --- The app ---
  function appLogin(request, params) {
    const app = { challenge: params.get('challenge') || '', port: params.get('to') === 'phone' ? null : Number(params.get('port')), state: params.get('state') || '' };
    if (!/^[\w-]{43}$/.test(app.challenge) || !/^[\w-]{16,64}$/.test(app.state) || (app.port !== null && (!Number.isInteger(app.port) || app.port < 1024 || app.port > 65535))) return { location: '/?auth_error=failed' };
    return startLogin(request, '', app);
  }

  // What the app keeps (token) and what its pages use (pass)
  const appSession = (id) => {
    const { token, expires } = issue(`app${id}`, APP_SESSION_DAYS * 24);
    return { token, expires, pass: issue(id, SECRET_SESSION_HOURS).token };
  };

  // The code from the browser and the app's secret half: a session, or null. A code works once.
  function appToken({ code, verifier } = {}) {
    for (const [key, entry] of appCodes) if (now() - entry.at > APP_CODE_TTL) appCodes.delete(key);
    const key = sha256(String(code || ''));
    const entry = appCodes.get(key);
    appCodes.delete(key);
    return entry && sha256(String(verifier || '')) === entry.challenge && db.member(entry.id) ? appSession(entry.id) : null;
  }

  // Only the app's own token renews itself: a page's short one can't become a long one
  function appRenew(token) {
    const id = /^app(\d+)$/.exec(verify(token) || '')?.[1];
    return id && db.member(id) ? appSession(id) : null;
  }

  // A member signs in again (their games refresh), or an invite makes them one
  function admit(user, shared, invite) {
    const at = Math.floor(now() / 1000);
    return db.transaction(() => {
      const existing = db.member(user.id);
      if (existing) {
        const member = { ...existing, ...user, games: askGames ? shared : existing.games }; // not asked: what they had
        db.putMember(member, at);
        return { member };
      }
      if (db.blocked(user.id)) return { error: 'blocked' };
      const row = invite ? db.inviteByHash(sha256(invite)) : null;
      const state = row ? inviteState(row, at) : 'none';
      if (state !== 'open') {
        if (!isOpen()) return { error: row ? `invite_${state}` : 'no_invite' };
        const member = { ...user, role: 'member', games: shared };
        db.putMember(member, at);
        return { member, fresh: true };
      }
      if (!db.useInvite(row.id, user.id, at)) return { error: 'invite_used' };
      const member = { ...user, role: row.role, games: shared };
      db.putMember(member, at);
      return { member, fresh: true };
    });
  }

  return {
    robloxReady, redirectUri, OWNER,
    principal, checkSecret, issue, gamesFor, filePass, fileVisitor,
    ownerSession: () => issue(OWNER, SECRET_SESSION_HOURS),
    sessionCookie: (request, token, hours) => cookie('gs_session', token, { maxAge: hours * 3600, secure: isHttps(request) }),
    signOutCookie: (request) => cookie('gs_session', '', { maxAge: 0, secure: isHttps(request) }),
    startLogin, finishLogin, admit, appLogin, appToken, appRenew,
    isOpen, setOpen, letBack: (id) => db.unblock(id),
    createInvite, people, removeMember, grantGames, allowIcons, revokeInvite: (id) => db.revokeInvite(Number(id)),
  };
}
