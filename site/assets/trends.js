// The Trends page: look up any word and see whether it's growing or fading, and what's moving in Roblox game titles,
// new games, searches and the web (collector/src/trendcore.js). Rows can be dragged onto a planning board, where the
// same lists are in the side panel.

import { h, format, timeAgo } from './format.js';
import { lineChart, sparkline } from './charts.js';
import { panel, stackPanel, sortTable, notice } from './ui.js';
import { gameMark, joinLink, shortName } from './games.js';
import { live } from './live.js';
import { icon, iconButton, menu, newId } from './planui.js';

export const DRAG = 'application/x-game-stats';
const SPANS = { day: 'day', week: 'week', month: 'month' };
const state = { scope: null, span: 'week', word: '', result: null, error: null, looking: false, followed: null, followedNow: new Map(), sorts: { themes: { key: 'players', descending: true }, formulas: { key: 'players', descending: true } } };

const value = (entry) => (!entry ? null : entry.fresh ? Infinity : entry.pct);
export function growthText(entry) {
  if (!entry) return '—';
  if (entry.fresh) return 'New';
  const size = Math.abs(entry.pct * 100);
  if (size < 0.5) return '0%';
  return `${entry.pct > 0 ? '▲' : '▼'} ${size >= 10 ? format(Math.round(size), 'int') : size.toFixed(1)}%`;
}
const tone = (entry) => { const change = value(entry); return change === null || Math.abs(change) < 0.005 ? '' : change > 0 ? 'good' : 'bad'; };
export const delta = (entry, title = null) => h('span', { class: `delta ${tone(entry)}`, title: title || (entry ? null : 'Not known yet: it takes a while of counting to say') }, growthText(entry));

// --- Onto a board ---
export const wordItem = (row) => ({ kind: 'word', word: row.label || row.word || row.name, week: row.week?.pct ?? null, month: row.month?.pct ?? null, players: row.players ?? row.roblox?.players ?? 0, at: Math.floor(Date.now() / 1000), w: 220, h: 92 });
export const gameItem = (row) => ({ kind: 'game', universe: row.universe, place: row.place || undefined, name: shortName(row.name), icon: row.icon || undefined, w: 260, h: 104 });
export const draggable = (item) => ({
  draggable: 'true',
  ondragstart: (event) => { event.dataTransfer.setData(DRAG, JSON.stringify([item])); event.dataTransfer.setData('text/plain', item.word || item.name || ''); event.dataTransfer.effectAllowed = 'copy'; },
});

export function addToPlan(anchor, item) {
  const place = async (board) => {
    try {
      if (!board) {
        const made = await live.ask('make', { title: item.word ? `“${item.word}” ideas` : item.kind === 'game' ? `Like ${item.name}` : 'New plan', items: [{ ...item, id: newId(), x: 0, y: 0 }] });
        return notice('Made a new plan with it', { label: 'Open', run: () => { location.hash = `#/plans?board=${made.board.id}`; } });
      }
      // to the right of everything that's on it
      const { boards } = await live.ask('boards');
      const mini = boards.find((entry) => entry.id === board.id)?.mini || [];
      const x = mini.length ? Math.max(...mini.map((box) => box[0] + box[2])) + 40 : 0, y = mini.length ? Math.min(...mini.map((box) => box[1])) : 0;
      await live.ask('ops', { board: board.id, set: [{ ...item, id: newId(), x, y }] });
      notice(`Added to ${board.title}`, { label: 'Open', run: () => { location.hash = `#/plans?board=${board.id}`; } });
    } catch (error) { notice(error.message); }
  };
  menu(anchor, [{ label: 'New plan', icon: 'plus', run: () => place(null) }, null, ...(live.state?.boards || []).filter((board) => board.role !== 'view').slice(0, 14).map((board) => ({ label: board.title, icon: 'note', run: () => place(board) }))]);
}
const addButton = (item) => iconButton('plus', `Add ${item.word || item.name} to a plan`, (event) => { event.stopPropagation(); addToPlan(event.currentTarget, item); }, { class: 'icon-button tr-add' });

// --- The lists ---
const least = (page) => Math.max(200, page.market.players * 0.0002); // smaller ones jump about too much to mean anything
export function moving(page, span, up) {
  const past = (row) => { const change = value(row[span]); return change === null || change === Infinity ? 0 : row.players / Math.max(0.01, 1 + change); };
  return page.words.filter((row) => { const change = value(row[span]); return change !== null && (up ? change > 0.03 && row.players >= least(page) : change < -0.03 && past(row) >= least(page)); })
    .sort((a, b) => (up ? value(b[span]) - value(a[span]) : value(a[span]) - value(b[span])));
}
const oneHit = (row) => (row.top && row.top.share > 0.75 && row.games > 1 ? `Mostly ${shortName(row.top.name)}` : `${row.games} game${row.games === 1 ? '' : 's'}`);
// onAdd: on a board, a click puts it there; on the page, a click looks it up
export function wordRow(row, span, { onAdd = null, onOpen = null } = {}) {
  const item = wordItem(row);
  return h('li', { class: 'tr-row', ...draggable(item) },
    h('button', { type: 'button', class: 'tr-main', title: onAdd ? 'Put it on the board (or drag it)' : 'Look it up', onclick: () => (onAdd ? onAdd(item) : onOpen(item.word)) },
      h('span', { class: 'tr-word' }, h('strong', {}, item.word), h('small', {}, oneHit(row))),
      sparkline((row.line || []).slice(span === 'day' ? -8 : span === 'week' ? -15 : 0), 'currentColor'),
      h('span', { class: 'tr-players', title: 'Playing games with it in the title, on average over the last 24 hours' }, format(row.players, 'big')), delta(row[span])),
    onAdd ? null : addButton(item));
}

function lineOf(source, { name, color, height = 130 }) {
  const values = source.line.map(([, count]) => count);
  const labels = source.line.map(([day]) => new Date(day * 86400000).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' }));
  return lineChart([{ name, values, color }], { labels, format: 'big', height, title: name, area: true });
}

// What the numbers say, in words
function verdict(result) {
  const week = value(result.week), month = value(result.month);
  if (week === null && month === null) return ['', result.count ? 'Too small to say which way it’s going' : 'Nobody seems to be on this yet'];
  if (week === Infinity || month === Infinity) return ['good', 'New: hardly anything before now'];
  const main = week ?? month, words = Math.abs(main) < 0.05 ? 'Steady' : main > 0.5 ? 'Taking off' : main > 0 ? 'Growing' : main < -0.4 ? 'Dying out' : 'Fading';
  return [Math.abs(main) < 0.05 ? '' : main > 0 ? 'good' : 'bad', words];
}

function resultPanel(ctx) {
  const { result } = state;
  if (state.looking) return h('div', { class: 'tr-result' }, h('p', { class: 'note', role: 'status' }, `Asking Roblox, Google and Wikipedia about “${state.word}”…`), h('div', { class: 'skeleton' }));
  if (state.error) return h('div', { class: 'tr-result' }, h('p', { class: 'note error', role: 'alert' }, state.error));
  if (!result) return null;
  const [mood, words] = verdict(result);
  const following = state.followed?.includes(result.word);
  const card = (title, about, big, entry, chart, note) => h('section', { class: 'tr-source' }, h('h3', {}, title), h('p', { class: 'note' }, about),
    h('div', { class: 'tr-figure' }, h('strong', {}, big), h('span', {}, delta(entry?.week), ' week'), h('span', {}, delta(entry?.month), ' month')), chart, note ? h('p', { class: 'note' }, note) : null);
  const search = (source, title, about) => {
    const entry = result.sources[source];
    if (!entry || entry.error || !entry.line.length) return h('section', { class: 'tr-source' }, h('h3', {}, title), h('p', { class: 'note' }, entry?.error || 'Too few searches for Google to count.'));
    return card(title, about, `${entry.line.at(-1)[1]} of 100`, entry, lineOf(entry, { name: title, color: 'var(--primary)' }), null);
  };
  const { roblox, sources: { wiki } } = result;
  const robloxLine = roblox?.line.filter((entry) => entry !== null).length > 2 ? { line: roblox.line.map((count, index) => [Math.floor(Date.now() / 86400000) - (roblox.line.length - 1 - index), count]) } : null;
  return h('div', { class: 'tr-result' },
    h('header', { class: 'tr-verdict' }, h('div', {}, h('h2', {}, result.word), h('p', { class: `tr-says ${mood}` }, words, result.week && !result.week.fresh ? h('span', {}, `${growthText(result.week)} this week`) : null, result.month && !result.month.fresh ? h('span', {}, `${growthText(result.month)} this month`) : null),
      h('p', { class: 'note' }, 'The average of what’s below. ', result.rank ? `On Roblox it’s the ${ordinal(result.rank.above)} biggest of ${format(result.rank.of, 'int')} words in game titles.` : '')),
    h('div', { class: 'filters' }, h('button', { type: 'button', class: 'button', 'aria-pressed': String(Boolean(following)), onclick: () => ctx.follow(result.word, !following) }, icon('star'), following ? 'Following' : 'Follow'),
      h('button', { type: 'button', class: 'button primary', onclick: (event) => addToPlan(event.currentTarget, wordItem({ ...result, players: roblox?.players || 0 })) }, icon('plus'), 'Add to a plan'),
      iconButton('close', 'Close', () => ctx.look('')))),
    h('div', { class: 'tr-sources' },
      roblox || result.count ? card('Roblox games', 'Playing a game with it in the title', format(result.now, 'big'), roblox, robloxLine ? lineOf(robloxLine, { name: 'Players', color: 'var(--primary)' }) : null, robloxLine ? null : 'Growth shows once these games have been counted for a day.')
        : h('section', { class: 'tr-source' }, h('h3', {}, 'Roblox games'), h('p', { class: 'note' }, 'No game with it in the title. That can be a gap, or a warning.')),
      search('youtube', 'YouTube searches', 'Worldwide. 100 is its best day in 3 months'), search('web', 'Google searches', 'Worldwide. 100 is its best day in 3 months'),
      wiki?.line?.length ? card('Wikipedia', `People reading “${wiki.title}” yesterday`, format(wiki.line.at(-1)[1], 'big'), wiki, lineOf(wiki, { name: 'Readers', color: 'var(--primary)' })) : h('section', { class: 'tr-source' }, h('h3', {}, 'Wikipedia'), h('p', { class: 'note' }, wiki?.error || 'No article about it.'))),
    result.games.length ? [h('h3', { class: 'tr-sub' }, `Games with it in the title${result.count > result.games.length ? `, the biggest of ${result.count}` : ''}`), h('ul', { class: 'tr-games' }, result.games.map((game) => gameCard(game)))] : null);
}
const ordinal = (n) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : { 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th'}`;

export function gameCard(game, { onAdd = null } = {}) {
  const item = gameItem(game), age = game.created ? Math.floor(Date.now() / 86400000 - game.created / 86400) : null;
  const about = h('span', { class: 'tr-word' }, h('strong', { title: game.name }, shortName(game.name)), h('small', {}, `${format(game.now ?? game.players, 'big')} playing${age !== null && age <= 60 ? `, ${age < 1 ? 'made today' : `${age} day${age === 1 ? '' : 's'} old`}` : ''}`));
  return h('li', { class: 'tr-game', ...draggable(item) },
    onAdd ? h('button', { type: 'button', class: 'tr-main', title: 'Put it on the board (or drag it)', onclick: () => onAdd(item) }, gameMark(game, 40), about, game.week ? delta(game.week) : null)
      : [h('a', { class: 'tr-main', href: game.place ? `https://www.roblox.com/games/${game.place}` : joinLink(0), target: '_blank', rel: 'noopener noreferrer', draggable: 'false' }, gameMark(game, 40), about, game.week ? delta(game.week) : null), addButton(item)]);
}

function table(name, first, rows, ctx, item) {
  const change = (key, label) => ({ key, name: label, value: (row) => { const number = value(row[key]); return number === Infinity ? 1e9 : number; }, cell: (row) => delta(row[key]) });
  return sortTable([
    { key: 'label', name: first, text: true, value: (row) => row.label, cell: (row) => h('span', { class: 'item-name' }, row.label) },
    { key: 'players', name: 'Players', title: 'Average over the last 24 hours', value: (row) => row.players, cell: (row) => format(row.players, 'big') },
    { key: 'games', name: 'Games', value: (row) => row.games, cell: (row) => format(row.games, 'int') },
    change('day', 'Day'), change('week', 'Week'), change('month', 'Month'),
    { key: 'line', name: 'Last 30 days', sortable: false, cell: (row) => (row.line.some(Boolean) ? sparkline(row.line, 'var(--primary)') : '') },
    { key: 'top', name: 'Biggest', text: true, value: (row) => row.top?.name, cell: (row) => h('span', { class: 'tr-top', title: row.top?.name }, shortName(row.top?.name), h('span', { class: 'muted' }, ` ${Math.round((row.top?.share || 0) * 100)}%`)) },
    { key: 'add', name: '', sortable: false, cell: (row) => addButton(item(row)) },
  ], rows, state.sorts[name], (row) => draggable(item(row)));
}

// ctx: { page (the collector's, or { waiting }), look(word), follow(word, on), rerender, setScope(scope) }
export function trendsPage(ctx) {
  const { page } = ctx;
  const input = h('input', { class: 'input tr-input', type: 'search', value: state.word, placeholder: 'capybara, tower defense, ice skating…', 'aria-label': 'Look up a word, theme or idea', maxlength: '60', autocomplete: 'off', enterkeyhint: 'search' });
  const lookup = h('section', { class: 'tr-lookup' },
    h('h1', {}, 'What’s popular right now'),
    h('form', { role: 'search', onsubmit: (event) => { event.preventDefault(); ctx.look(input.value); } }, icon('search'), input, h('button', { class: 'button primary', type: 'submit', disabled: state.looking }, 'Look it up')),
    state.followed?.length ? h('div', { class: 'filters' }, h('span', { class: 'note' }, 'Following'), state.followed.map((word) => h('button', { type: 'button', class: 'chip', onclick: () => ctx.look(word) }, word, state.followedNow.get(word) ? delta(state.followedNow.get(word)) : null)))
      : h('p', { class: 'note' }, 'Type anything: a word, an animal, a kind of game. You’ll see how big it is and by how much it’s growing or fading.'),
    resultPanel(ctx));
  if (!page || page.waiting) return [lookup, panel(null, h('p', { class: 'note' }, 'Reading Roblox’s charts for the first time. The lists show up here in a minute.'))];

  const segments = (label, entries, current, pick) => h('div', { class: 'segmented', role: 'group', 'aria-label': label }, entries.map(([key, name]) => h('button', { type: 'button', 'aria-pressed': String(key === current), onclick: () => pick(key) }, name)));
  const { span } = state, up = moving(page, span, true).slice(0, 14), down = moving(page, span, false).slice(0, 14);
  const list = (rows, none) => (rows.length ? h('ul', { class: 'tr-list' }, rows.map((row) => wordRow(row, span, { onOpen: ctx.look }))) : h('p', { class: 'note' }, none));
  const early = !up.length && !down.length, rough = page.market[span] === null; // rough: the whole of Roblox hasn't been counted that long, only some games have
  const none = early ? `Not enough counted yet to compare a ${SPANS[span]} back. ${page.scopes.length && page.scope === 'all' ? 'Your own genres have been counted for longer: pick one above.' : ''}` : 'Nothing much right now.';
  const everyone = page.market[span];
  return [lookup,
    h('div', { class: 'page-bar' }, h('div', {}, h('h2', {}, 'In Roblox game titles'),
      h('p', { class: 'note' }, `${format(page.market.games, 'int')} games with ${format(page.market.players, 'big')} players, read ${timeAgo(page.at)}.${everyone && !everyone.fresh ? ` All of them together: ${growthText(everyone)} in a ${SPANS[span]}.` : ''}`)),
    h('div', { class: 'filters' }, segments('Which games', [['all', 'All of Roblox'], ...page.scopes.map((scope) => [scope, scope])], page.scope, ctx.setScope), segments('Compared with', [['day', 'Day'], ['week', 'Week'], ['month', 'Month']], span, (next) => { state.span = next; ctx.rerender(); }))),
    early ? null : h('div', { class: 'tr-pair' }, panelOf('Growing', 'Words more people are playing', list(up, none)), panelOf('Fading', 'Words that are losing players', list(down, none))),
    early || rough ? panelOf('Biggest words', early ? none : `The dashboard hasn’t counted all of Roblox for a ${SPANS[span]} yet, so words without a percentage can’t be compared. They fill in by themselves.`, h('ul', { class: 'tr-list tr-wide' }, page.words.slice(0, 24).map((row) => wordRow(row, span, { onOpen: ctx.look })))) : null,
    stackPanel('Themes', h('p', { class: 'card-sub' }, 'What games are about, from the words in their titles. A game can be in more than one.'), table('themes', 'Theme', page.themes, ctx, wordItem)),
    stackPanel('Title formulas', h('p', { class: 'card-sub' }, 'How titles are built, and how games with each kind are doing.'), table('formulas', 'Formula', page.formulas, ctx, wordItem)),
    page.fresh.length ? stackPanel('New games doing well', h('p', { class: 'card-sub' }, 'Made in the last 45 days, the most played first.'), h('ul', { class: 'tr-games' }, page.fresh.slice(0, 18).map((game) => gameCard(game)))) : null,
    page.climbing.length ? stackPanel('Older games climbing', h('p', { class: 'card-sub' }, 'The biggest growth in a week, from 1,000 players up.'), h('ul', { class: 'tr-games' }, page.climbing.slice(0, 12).map((game) => gameCard(game)))) : null,
    h('div', { class: 'tr-pair' },
      panelOf('New in Roblox’s search', 'What Roblox started suggesting to players this week', page.searches.fresh.length ? h('div', { class: 'filters' }, page.searches.fresh.slice(0, 40).map((entry) => h('button', { type: 'button', class: 'chip', onclick: () => ctx.look(entry.query), ...draggable(wordItem({ word: entry.query })) }, entry.query))) : h('p', { class: 'note' }, `Watching since ${new Date(page.searches.since * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}. Anything new shows up here.`)),
      panelOf('Everyone’s searching', 'Google, US and UK, in the last hours', page.web.length ? h('ul', { class: 'tr-web' }, page.web.slice(0, 12).map((entry) => h('li', { title: entry.news }, h('button', { type: 'button', onclick: () => ctx.look(entry.title) }, entry.title), h('span', { class: 'muted' }, entry.traffic)))) : h('p', { class: 'note' }, 'Nothing from Google right now.')))];
}
const panelOf = (title, sub, ...children) => h('section', { class: 'panel stack' }, h('header', { class: 'panel-head' }, h('h2', { class: 'card-title' }, title), h('p', { class: 'card-sub' }, sub)), h('div', { class: 'panel-body' }, children));

// The page's own doings. shell: { api, post, draw(nodes) }
export function createTrends({ api, post, draw, asOf = () => {} }) {
  let page = null, asked = 0, soon = null;
  const rerender = () => { const typed = document.querySelector('.tr-input'), had = typed && document.activeElement === typed ? typed.selectionStart : null; if (typed && had !== null) state.word = typed.value; draw(trendsPage(ctx)); if (had !== null) { const next = document.querySelector('.tr-input'); next?.focus({ preventScroll: true }); next?.setSelectionRange(had, had); } };
  const ctx = {
    get page() { return page; }, rerender,
    async look(word) {
      const clean = word.trim(), turn = ++asked;
      Object.assign(state, { word: clean, result: null, error: null, looking: Boolean(clean) });
      rerender();
      if (!clean) return;
      window.scrollTo({ top: 0, behavior: 'smooth' });
      try {
        const { data } = await api(`/v1/trends/word?q=${encodeURIComponent(clean)}`);
        if (turn === asked) { state.result = data; state.followedNow.set(data.word, data.week); }
      } catch (error) { if (turn === asked) state.error = error.message; }
      if (turn === asked) { state.looking = false; rerender(); }
    },
    async follow(word, on) { try { state.followed = (await post('/v1/trends/follow', { word, on })).words; rerender(); } catch (error) { notice(error.message); } },
    setScope(scope) { state.scope = scope; load(); },
  };
  async function load(quiet = false) {
    if (state.followed === null) {
      const { data } = await api('/v1/trends/followed');
      state.followed = data.words;
      for (const word of data.words) api(`/v1/trends/word?quick=1&q=${encodeURIComponent(word)}`).then(({ data: known }) => { state.followedNow.set(word, known.week); }, () => {});
    }
    let { data, changed } = await api(`/v1/trends?scope=${encodeURIComponent(state.scope || 'all')}`);
    // In the first days only our own genres have been counted long enough to say anything: start there
    if (state.scope === null && !data.waiting && data.words.filter((row) => row.week).length < 12 && data.scopes.length) {
      const all = await Promise.all(data.scopes.map((scope) => api(`/v1/trends?scope=${encodeURIComponent(scope)}`).then((answer) => answer.data)));
      const best = all.filter((entry) => entry.market.week).sort((a, b) => b.market.players - a.market.players)[0];
      if (best) { data = best; changed = true; }
      state.scope = data.scope;
    }
    clearTimeout(soon);
    if (data.waiting) soon = setTimeout(() => load(true), 5000);
    if (quiet && !changed && page) return;
    page = data;
    asOf(data.at || Math.floor(Date.now() / 1000));
    rerender();
  }
  return { load };
}
