// In the Mac and Windows app (app/) and the phone app (phone/) the pages are these same ones, served from the device
// itself. This is all that's different there; in a browser APP is null and nothing here does anything. What an app offers:
// app/src/page.js and phone/page.js.

export const APP = window.STATS_APP || null;

// On a phone the app has the bar at the bottom, so it's told what's open and which pages there are: { page, game, pages }
let told = '';
export function tellPhone(what) {
  if (!APP?.phone) return;
  const text = JSON.stringify(what);
  if (text !== told) APP.call('page', what).catch(() => {});
  told = text;
}

// The website's own address, for links to send to people: in the app the page's address is only this computer's
export const HOME = APP?.home || `${location.origin}${location.pathname}`.replace(/\/(index\.html)?$/, '');

// The app shows a page's last numbers at once and says when there are newer ones. This header lets it.
export const SAVED = APP ? { 'X-Saved': '1' } : {};

// Did the app answer for a collector it couldn't reach?
export const isOffline = (response) => Boolean(APP) && response.headers.has('X-Offline');

// The short key for what goes straight to the collector: the live connection and uploads
let pass = null;
export const appPass = () => pass;
export async function renewPass() {
  pass = await APP.call('pass');
  return pass;
}

// What a link in the page needs, so it's there before the click. `query`: the range, as in "range=7d".
const RANGED = ['overview', 'funnels', 'money'];
const PER_GAME = [...RANGED, 'live', 'home', 'ads', 'audience', 'icons', 'feedback'];
export function pathOf(page, game, query) {
  if (!PER_GAME.includes(page)) return null;
  if (game && game !== 'all') return `/v1/games/${encodeURIComponent(game)}/${page}${RANGED.includes(page) ? `?${query}` : ''}`;
  if (page === 'overview' || page === 'money') return `/v1/${page}?${query}`;
  return ['home', 'ads', 'audience', 'feedback'].includes(page) ? `/v1/${page}` : '/v1/overview?range=24h';
}
// What the games earn, which the Money page asks for beside its own numbers
export const earningsPath = (game) => (game && game !== 'all' ? `/v1/games/${encodeURIComponent(game)}/earnings` : '/v1/earnings');
export function warm(paths) {
  const wanted = [...new Set(paths.filter(Boolean))];
  if (APP && wanted.length) APP.call('warm', wanted).catch(() => {}); // only ever a head start
}

// Pointing at a link is a head start too. query(): the range in view.
export function warmOnHover(query) {
  if (!APP) return;
  let last = null;
  document.addEventListener('pointerover', (event) => {
    const link = event.target.closest?.('a[href^="#/"]');
    if (!link || link === last) return;
    last = link;
    const [page, params = ''] = link.getAttribute('href').slice(2).split('?');
    const game = new URLSearchParams(params).get('game');
    warm([pathOf(page, game, query()), page === 'money' ? earningsPath(game) : null]);
  });
}
