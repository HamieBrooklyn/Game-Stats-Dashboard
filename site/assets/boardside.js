// The panel beside a planning board: the AI (the owner's own Claude or Codex, planai.js), the board's chat, what's
// popular to drag in, and games to drag in.

import { h } from './format.js';
import { notice } from './ui.js';
import { shortName } from './games.js';
import { live } from './live.js';
import { clock, faceOf, icon, iconButton, markdown, nearBottom, newId } from './planui.js';
import { thread } from './chat.js';
import { delta, draggable, gameCard, growthText, moving, wordItem, wordRow } from './trends.js';
import { labelOf, SIZES, COLORS } from './cards.js';

const TABS = [['ai', 'spark', 'AI'], ['chat', 'chat', 'Chat'], ['trends', 'trend', 'Trends'], ['games', 'games', 'Games']];
const IDEAS = {
  none: ['What’s missing on this board?', 'Give me 8 ideas from what’s growing right now', 'Which of these ideas is the strongest, and why?', 'Turn this into a to-do list for the first version'],
  some: ['What do you think of this?', 'Make this idea better', 'What could go wrong with this?', 'Break this down into tasks'],
};
// "```board [...]```" at the end of an answer: what it wants to put on the board
function split(text) {
  const found = /```board\s*\n([\s\S]*?)(?:```|$)/.exec(text);
  if (!found) return { text: text.replace(/```b?o?a?r?d?$/, ''), items: null, writing: false };
  let items = null;
  try { items = JSON.parse(found[1]); } catch { /* still being written, or broken */ }
  return { text: (text.slice(0, found.index) + text.slice(found.index + found[0].length)).trim(), items: Array.isArray(items) && items.length ? items.slice(0, 24) : null, writing: !items };
}

// board: what canvas.js gives (get, picked, add, focus, mayEdit, ...)
export function createSide(board) {
  const { id, api, ours, chat, stage } = board;
  const body = h('div', { class: 'pl-side-body' });
  const tabs = h('div', { class: 'pl-side-tabs', role: 'tablist' }, TABS.map(([key, mark, label]) => h('button', { type: 'button', role: 'tab', 'data-tab': key, onclick: () => show(key) }, icon(mark), h('span', {}, label), h('b', { hidden: true }))), iconButton('close', 'Close the panel', () => toggle(false)));
  const node = h('aside', { class: 'pl-side', 'aria-label': 'Side panel' }, tabs, body);
  let tab = null, talk = null, ai = [], writing = null, quoted = [], draft = '', option = localStorage.getItem('board-ai') || '', trends = null, search = null, stopped = false;
  const views = {};

  function toggle(open = node.hidden) {
    node.hidden = !open;
    stage.parentNode?.classList.toggle('sided', open);
    localStorage.setItem('board-side', open ? tab || 'ai' : 'closed');
    if (open && !tab) show('ai');
    if (!open && talk) { talk.stop(); talk = null; tab = null; body.replaceChildren(); }
  }
  function show(next) {
    if (node.hidden) { node.hidden = false; stage.parentNode?.classList.add('sided'); }
    localStorage.setItem('board-side', next);
    if (tab === next && body.firstChild) return;
    if (talk) { talk.stop(); talk = null; }
    tab = next;
    for (const button of tabs.querySelectorAll('[data-tab]')) button.setAttribute('aria-selected', String(button.dataset.tab === tab));
    views[tab]();
    dots();
  }
  const mark = (key, text) => { const dot = tabs.querySelector(`[data-tab="${key}"] b`); dot.hidden = !text; dot.textContent = text || ''; };
  const dots = () => { const unread = live.state?.rooms.find((room) => room.id === `b:${id}`)?.unread || 0; mark('chat', tab !== 'chat' && unread ? String(unread) : ''); };

  // --- The AI ---
  const list = h('div', { class: 'ai-list', role: 'log', 'aria-live': 'polite', tabindex: '0' }), about = h('div', { class: 'ct-attached' }), unfinished = h('div', { class: 'ai-writing' });
  const input = h('textarea', { class: 'ct-input', rows: '1', placeholder: 'Ask about the board', 'aria-label': 'Ask the AI', maxlength: '8000' });
  const grow = () => { input.style.height = 'auto'; input.style.height = `${Math.min(180, input.scrollHeight)}px`; };
  const refs = () => (quoted.length ? quoted : board.picked()).filter((key) => board.get(key)).slice(0, 60);
  function drawAbout() {
    const ids = refs(), owner = live.state?.me.owner;
    about.replaceChildren(...(owner && ids.length ? [h('span', { class: 'ct-chip' }, icon('link'), h('span', {}, ids.length === 1 ? labelOf(board.get(ids[0])) : `About ${ids.length} things you picked`), quoted.length ? iconButton('close', 'Leave it out', () => { quoted = []; drawAbout(); }) : null)] : []));
    if (tab === 'ai' && !ai.length && !writing) drawAnswers();
  }
  const name = (key) => live.state?.ai.find((entry) => entry.id === key)?.name || (key?.startsWith('codex') ? 'Codex' : 'Claude');
  function answer(message) {
    if (message.by) {
      const person = live.person(message.by);
      return h('div', { class: 'ai-asked' }, message.refs.length ? h('button', { type: 'button', class: 'ct-ref', onclick: () => board.focus(message.refs.map((ref) => ref.id)) }, message.refs.slice(0, 3).map((ref) => h('span', {}, ref.label)), message.refs.length > 3 ? h('span', {}, `and ${message.refs.length - 3} more`) : null) : null, h('p', {}, message.text), message.by === live.state?.me.id ? null : h('small', {}, person.name));
    }
    const { text, items } = split(message.text);
    return h('div', { class: `ai-answer${message.failed ? ' failed' : ''}` }, h('small', { title: clock(message.at) }, name(message.option)), h('div', { class: 'ai-text' }, markdown(text)),
      message.failed ? null : h('div', { class: 'filters' },
        items && board.mayEdit() ? h('button', { type: 'button', class: 'button small primary', onclick: (event) => { put(items); event.currentTarget.lastChild.textContent = 'Added'; } }, icon('plus'), h('span', {}, `Add ${items.length} to the board`)) : null,
        text && board.mayEdit() ? h('button', { type: 'button', class: 'button small', ...draggable({ kind: 'note', text: plain(text), color: 'blue', size: 's', w: 320, h: 160 }), onclick: () => { const said = String(getSelection()).trim(), own = said && list.contains(getSelection().anchorNode) ? said : plain(text); board.add([{ kind: 'note', text: own.slice(0, 8000), color: 'blue', size: 's', w: 320, h: 160 }]); } }, icon('note'), 'As a note') : null,
        text ? iconButton('copy', 'Copy', () => navigator.clipboard.writeText(text).then(() => notice('Copied'), () => {})) : null));
  }
  const plain = (text) => text.replace(/\*\*(.+?)\*\*/g, '$1').replace(/^#+\s*/gm, '').replace(/`([^`]+)`/g, '$1');
  function drawAnswers(jump = false) {
    if (tab !== 'ai') return;
    const stick = jump || nearBottom(list), owner = live.state?.me.owner, works = live.state?.ai.length;
    list.replaceChildren(...(ai.length || writing ? ai.map(answer) : [h('div', { class: 'ai-empty' }, h('p', {}, owner ? (works ? 'It sees this whole board, what you’ve picked, what’s popular on Roblox, and the stats of the plan’s games.' : 'Neither Claude nor Codex is on the Mac. Install one and sign in to it there, and it shows up here.') : 'The AI is the owner’s own Claude or Codex, so only they can ask it. What it says shows up here for everyone.'),
      owner && works ? h('div', { class: 'ai-ideas' }, IDEAS[refs().length ? 'some' : 'none'].map((idea) => h('button', { type: 'button', class: 'chip', onclick: () => ask(idea) }, idea))) : null)]), unfinished);
    drawWriting();
    if (stick) list.scrollTop = list.scrollHeight;
  }
  function drawWriting() {
    const stick = nearBottom(list), said = writing ? split(writing.text) : null;
    unfinished.hidden = !writing;
    if (writing) unfinished.replaceChildren(h('small', {}, name(writing.option)), h('div', { class: 'ai-text' }, said.text ? markdown(said.text) : h('p', { class: 'ai-thinking' }, 'Thinking…')), said.writing ? h('p', { class: 'ai-thinking' }, 'Preparing things for the board…') : '');
    send.replaceChildren(icon(writing ? 'stop' : 'send'));
    send.setAttribute('aria-label', writing ? 'Stop' : 'Ask');
    send.title = writing ? 'Stop' : 'Ask';
    if (stick) list.scrollTop = list.scrollHeight;
  }
  const send = iconButton('send', 'Ask', () => (writing ? live.ask('ask-stop', { board: id }).catch(() => {}) : ask(input.value)), { class: 'icon-button ct-send' });
  async function ask(text) {
    if (!text.trim() || writing) return;
    const ids = refs();
    try {
      await live.ask('ask', { board: id, text, option, about: ids, refs: ids.slice(0, 60).map((key) => ({ id: key, label: labelOf(board.get(key)) })) });
      input.value = ''; quoted = [];
      grow(); drawAbout();
    } catch (error) { notice(error.message); }
    input.focus();
  }
  input.addEventListener('input', () => { grow(); draft = input.value; });
  input.addEventListener('keydown', (event) => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); ask(input.value); } });
  views.ai = () => {
    const options = live.state?.ai || [];
    if (options.length && !options.some((entry) => entry.id === option)) option = options[0].id;
    const pick = h('select', { class: 'ai-model', 'aria-label': 'Which AI', onchange: (event) => { option = event.target.value; localStorage.setItem('board-ai', option); } }, options.map((entry) => h('option', { value: entry.id, selected: entry.id === option }, entry.name)));
    body.replaceChildren(h('div', { class: 'ct-thread' }, list, options.length ? h('div', { class: 'ct-write' }, about, h('div', { class: 'ct-line' }, input, send), h('div', { class: 'ai-foot' }, pick, h('span', { class: 'spacer' }), ai.length ? h('button', { type: 'button', class: 'button small', onclick: () => { if (confirm('Clear this conversation for everyone on the board?')) live.ask('ask-clear', { board: id }).catch((error) => notice(error.message)); } }, 'Start over') : null)) : ''));
    drawAbout();
    drawAnswers(true);
  };
  // What the AI wrote as cards: in columns, arrows where it said
  function put(items) {
    const made = [], ids = [], heights = { word: 92 };
    const known = items.map((item) => (item && typeof item === 'object' && ['note', 'list', 'text', 'word'].includes(item.kind) ? item : null));
    const cards = known.filter((item) => item && item.kind !== 'text').length, columns = Math.max(1, cards <= 4 ? cards : Math.min(5, Math.ceil(Math.sqrt(cards)))), tall = Array(columns).fill(0);
    const [cx, cy] = board.center();
    known.forEach((item, index) => {
      if (!item) return;
      const say = (value) => (typeof value === 'string' ? value : ''), key = newId(), color = COLORS.includes(item.color) ? item.color : undefined;
      const rows = (Array.isArray(item.rows) ? item.rows : []).slice(0, 60).map((row) => ({ id: newId(), text: say(row?.text ?? row).slice(0, 500), done: false }));
      const text = say(item.text), wide = columns * 290 - 30;
      if (item.kind === 'text') { // a heading: across all the columns, over what comes after it
        const top = Math.max(...tall) + (made.length ? 20 : 0), height = 12 + Math.ceil(text.length / (wide / 15)) * 32;
        ids[index] = key;
        made.push({ id: key, kind: 'text', x: Math.round(cx - (columns * 290) / 2), y: Math.round(cy - 160 + top), w: wide, h: height, text, color: color || 'ink', size: 'm' });
        return tall.fill(top + height + 24);
      }
      const column = tall.indexOf(Math.min(...tall));
      const height = item.kind === 'list' ? Math.max(120, 60 + rows.length * 34) : item.kind === 'note' ? Math.max(130, 60 + Math.ceil(text.length / 24) * 24) : heights[item.kind];
      ids[index] = key;
      made.push({ id: key, kind: item.kind, x: Math.round(cx - (columns * 290) / 2 + column * 290), y: Math.round(cy - 160 + tall[column]), w: item.kind === 'word' ? SIZES.word[0] : 260, h: height, ...(item.kind === 'note' ? { text, color: color || 'yellow', size: 'm' } : item.kind === 'list' ? { title: say(item.title), rows, color: color || 'white' } : { ...wordItem({ word: say(item.word) || text }), w: 220, h: 92 }) });
      tall[column] += height + 30;
    });
    const end = (value) => (Number.isInteger(value) ? ids[value] : typeof value === 'string' && board.get(value) ? value : null);
    const arrows = items.filter((item) => item?.kind === 'arrow').map((item) => ({ kind: 'link', from: end(item.from), to: end(item.to), text: String(item.text || '').slice(0, 200), color: COLORS.includes(item.color) ? item.color : 'ink' })).filter((item) => item.from && item.to && item.from !== item.to);
    board.put(made, arrows);
  }

  // --- The board's chat ---
  views.chat = () => {
    talk = thread(`b:${id}`, { openBoard: (other, ids) => (other === id ? board.focus(ids) : (location.hash = `#/plans?board=${other}`)), placeholder: 'Message everyone on this board' });
    body.replaceChildren(h('div', { class: 'pl-side-chat', 'data-room': `b:${id}` }, talk.node));
    talk.focus();
  };

  // --- What's popular ---
  views.trends = () => {
    const field = h('input', { class: 'input', type: 'search', placeholder: 'Any word or idea', 'aria-label': 'Look up a word', maxlength: '60', value: search?.word || '' });
    const found = h('div', { class: 'pl-found' }), rest = h('div', { class: 'pl-lists' });
    const add = (item) => board.add([item]);
    const drawFound = () => {
      if (!search) return found.replaceChildren();
      if (search.error) return found.replaceChildren(h('p', { class: 'note error' }, search.error));
      if (!search.result) return found.replaceChildren(h('p', { class: 'note', role: 'status' }, `Looking up “${search.word}”…`));
      const { result } = search, line = (label, entry, now) => (entry && !entry.error ? h('div', {}, h('span', {}, label), h('span', {}, now), delta(entry.week), h('small', {}, entry.month ? `${growthText(entry.month)} month` : '')) : null);
      found.replaceChildren(h('div', { class: 'pl-result', ...draggable(wordItem({ ...result, players: result.roblox?.players || 0 })) },
        h('header', {}, h('strong', {}, result.word), delta(result.week), h('span', { class: 'spacer' }), h('button', { type: 'button', class: 'button small', onclick: () => add(wordItem({ ...result, players: result.roblox?.players || 0 })) }, 'Add')),
        line('Roblox', result.roblox, result.now ? `${new Intl.NumberFormat(undefined, { notation: 'compact' }).format(result.now)} playing` : ''), line('YouTube', result.sources.youtube, 'searches'), line('Google', result.sources.web, 'searches'), line('Wikipedia', result.sources.wiki, 'readers'),
        result.count ? null : h('p', { class: 'note' }, 'No Roblox game has it in its title.')),
      h('a', { class: 'pl-more', href: '#/trends' }, 'See everything in Trends'));
    };
    const look = async (word) => {
      const now = search = word.trim() ? { word: word.trim() } : null;
      drawFound();
      if (!now) return;
      try { now.result = (await api(`/v1/trends/word?q=${encodeURIComponent(now.word)}`)).data; } catch (error) { now.error = error.message; }
      if (search === now && tab === 'trends') drawFound();
    };
    views.look = (word) => { field.value = word; look(word); };
    body.replaceChildren(h('div', { class: 'pl-side-scroll' }, h('form', { class: 'pl-row', onsubmit: (event) => { event.preventDefault(); look(field.value); } }, field, h('button', { class: 'button', type: 'submit' }, 'Look up')), found, rest));
    drawFound();
    loadTrends().then(() => {
      if (tab !== 'trends' || !trends) return;
      if (trends.waiting) return rest.replaceChildren(h('p', { class: 'note' }, 'Reading Roblox’s charts for the first time. Come back in a minute.'));
      const span = trends.words.some((row) => row.week) ? 'week' : 'day', part = (title, rows) => (rows.length ? [h('h3', {}, title), h('ul', { class: 'tr-list' }, rows.map((row) => wordRow(row, span, { onAdd: add })))] : []);
      const up = moving(trends, span, true).slice(0, 12), down = moving(trends, span, false).slice(0, 10);
      rest.replaceChildren(h('p', { class: 'note' }, 'Drag one onto the board, or click it.'), ...part('Growing', up), ...part('Fading', down), ...part('Biggest', trends.words.slice(0, 12)), ...part('Themes', trends.themes.slice(0, 14)));
    }, (error) => rest.replaceChildren(h('p', { class: 'note error' }, error.message)));
  };
  async function loadTrends() {
    let { data } = await api('/v1/trends?scope=all');
    if (!data.waiting && data.words.filter((row) => row.week).length < 12 && data.scopes.length) {
      const all = await Promise.all(data.scopes.map((scope) => api(`/v1/trends?scope=${encodeURIComponent(scope)}`).then((entry) => entry.data)));
      data = all.filter((entry) => entry.market?.week).sort((a, b) => b.market.players - a.market.players)[0] || data;
    }
    trends = data;
  }

  // --- Games ---
  views.games = () => {
    const rest = h('div', { class: 'pl-lists' }), link = h('input', { class: 'input', placeholder: 'Link to any Roblox game', 'aria-label': 'Link to a Roblox game' });
    const mine = ours().map((game) => ({ ...game, now: game.online, own: game.id }));
    const own = (game) => ({ kind: 'game', game: game.id, universe: game.universe || undefined, place: game.place || undefined, name: shortName(game.name), icon: game.icon || undefined, w: 260, h: 104 });
    body.replaceChildren(h('div', { class: 'pl-side-scroll' }, h('form', { class: 'pl-row', onsubmit: (event) => { event.preventDefault(); if (link.value.trim()) { board.addText(link.value); link.value = ''; } } }, link, h('button', { class: 'button', type: 'submit' }, 'Add')), h('p', { class: 'note' }, 'Drag one onto the board, or click it.'),
      mine.length ? [h('h3', {}, 'Your games'), h('ul', { class: 'tr-games' }, mine.map((game) => { const row = gameCard({ ...game, week: null, created: null }, { onAdd: () => board.add([own(game)]) }); row.addEventListener('dragstart', (event) => { event.dataTransfer.setData('application/x-game-stats', JSON.stringify([own(game)])); }); return row; }))] : null, rest));
    loadTrends().then(() => {
      if (tab !== 'games' || trends.waiting) return;
      const part = (title, games) => (games.length ? [h('h3', {}, title), h('ul', { class: 'tr-games' }, games.map((game) => gameCard(game, { onAdd: (item) => board.add([item]) })))] : []);
      rest.replaceChildren(...part('New and doing well', trends.fresh.slice(0, 12)), ...part('Climbing', trends.climbing.slice(0, 12)));
    }, () => {});
  };

  const off = [
    live.on('ai', (message) => { if (message.board !== id) return; ai.push(message.message); if (!message.message.by) writing = null; if (tab === 'ai') { if (ai.length === 1) views.ai(); else drawAnswers(Boolean(message.message.by)); } else if (!message.message.by) mark('ai', '•'); }),
    live.on('ai-writing', (message) => { if (message.board !== id) return; const first = !writing; writing = message; if (tab === 'ai') { if (first) drawAnswers(); else drawWriting(); } }),
    live.on('ai-cleared', (message) => { if (message.board === id) { ai = []; if (tab === 'ai') views.ai(); } }),
    live.on('state', dots),
  ];
  const before = localStorage.getItem('board-side');
  node.hidden = true;
  setTimeout(() => { if (!stopped && !tab && before !== 'closed' && !matchMedia('(max-width: 860px)').matches) show(TABS.some(([key]) => key === before) ? before : live.state?.me.owner ?? true ? 'ai' : 'chat'); }, 300);
  return {
    node, show, toggle,
    load(answered) { ({ ai, writing } = answered); if (tab === 'ai') views.ai(); },
    picked: drawAbout,
    quote(ids) { quoted = ids; show('ai'); mark('ai', ''); drawAbout(); input.value ||= draft; input.focus(); },
    attach(ref) { show('chat'); talk.attach({ ...ref, label: ref.label }); },
    look(word) { show('trends'); views.look(word); },
    stop() { stopped = true; talk?.stop(); for (const undo of off) undo(); },
  };
}
