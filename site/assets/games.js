// Our games as Roblox shows them right now (the collector keeps their titles, icons and thumbnails fresh): the
// icon that stands next to a game's name everywhere, the game picker and the banner of thumbnails.

import { format, h } from './format.js';

let byId = new Map();
let byName = new Map();

// The games from the all-games overview: [{ id, name, slot, icon, thumbs, online, ... }]
export function setGames(list) {
  byId = new Map(list.map((game) => [game.id, game]));
  byName = new Map(list.map((game) => [game.name, game]));
}

// Roblox's link into a game's place, or into one of its servers (a job id): opens the Roblox app
export const joinLink = (place, server = null) =>
  `https://www.roblox.com/games/start?placeId=${encodeURIComponent(place)}${server ? `&gameInstanceId=${encodeURIComponent(server)}` : ''}`;

const colorOf = (slot) => `var(--game-${slot || 1})`;

// A game's icon, or its color dot while Roblox hasn't given one. ref: { id?, name?, slot? } (a widget's Game,
// GameName and Slot do).
export function gameMark(ref, size = 16) {
  const game = (ref?.icon ? ref : null) || (ref?.id && byId.get(ref.id)) || (ref?.name && byName.get(ref.name)) || null;
  const dot = () => h('span', { class: 'game-dot', style: `background:${colorOf(ref?.slot || game?.slot)}`, 'aria-hidden': 'true' });
  if (!game?.icon) return dot();
  return h('img', {
    class: 'game-icon', src: game.icon, alt: '', width: size, height: size, loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer',
    style: `width:${size}px;height:${size}px;box-shadow:0 0 0 1.5px ${colorOf(ref?.slot || game.slot)}`,
    onerror: (event) => event.currentTarget.replaceWith(dot()),
  });
}

// An icon and a name on one line that cuts off long titles
export function gameLabel(ref, size = 16) {
  return h('span', { class: 'game-label' }, gameMark(ref, size), h('span', { class: 'game-name', title: ref?.name || '' }, ref?.name || ''));
}

// --- The game picker: a button showing the game in view; it opens a card for every game ---
// pick(id) is called with a game id or 'all'.
export function createPicker(host, pick) {
  let games = [];
  let current = 'all';
  const button = h('button', { class: 'picker-button', type: 'button', 'aria-haspopup': 'listbox', 'aria-expanded': 'false', onclick: () => (menu.hidden ? open() : close()) });
  const menu = h('div', { class: 'picker-menu', role: 'listbox', hidden: true, 'aria-label': 'Games' });
  host.replaceChildren(button, menu);

  const close = () => {
    menu.hidden = true;
    button.setAttribute('aria-expanded', 'false');
  };
  const open = () => {
    menu.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    (menu.querySelector('[aria-selected="true"]') || menu.firstChild)?.focus();
  };
  document.addEventListener('click', (event) => { if (!host.contains(event.target)) close(); });
  host.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !menu.hidden) {
      close();
      button.focus();
    }
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && !menu.hidden) {
      event.preventDefault();
      const cards = [...menu.children];
      const at = cards.indexOf(document.activeElement);
      cards[(at + (event.key === 'ArrowDown' ? 1 : cards.length - 1)) % cards.length]?.focus();
    }
  });

  const stack = (list) => h('span', { class: 'icon-stack', 'aria-hidden': 'true' }, list.slice(0, 3).map((game) => gameMark(game, 20)));
  const playing = (online) => (Number.isFinite(online) ? `${format(online, 'int')} playing` : '—');

  const card = (id, title, mark, online) => h('button', {
    class: 'picker-card', type: 'button', role: 'option', 'aria-selected': String(id === current),
    onclick: () => {
      close();
      if (id !== current) pick(id);
    },
  }, mark, h('span', { class: 'picker-text' }, h('span', { class: 'picker-title' }, title), h('span', { class: 'picker-meta' }, playing(online))));

  function draw() {
    const game = games.find((item) => item.id === current);
    const total = games.some((item) => Number.isFinite(item.online)) ? games.reduce((sum, item) => sum + (item.online || 0), 0) : null;
    button.replaceChildren(
      game ? gameMark(game, 22) : stack(games),
      h('span', { class: 'picker-title' }, game ? game.name : 'All games'),
      h('svg', { class: 'picker-caret', viewBox: '0 0 24 24', 'aria-hidden': 'true' }));
    button.lastChild.innerHTML = '<path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>';
    button.title = game ? game.name : 'All games';
    menu.replaceChildren(
      card('all', 'All games', stack(games), total),
      ...games.map((item) => card(item.id, item.name, gameMark(item, 40), item.online)));
  }

  return {
    update(list, id) {
      games = list;
      current = list.some((item) => item.id === id) ? id : 'all';
      draw();
    },
    set hidden(value) { host.hidden = value; },
  };
}

// --- The banner: the games' Roblox thumbnails, one after another, with the game's icon, title and players ---
const SHOW_FOR = 6000;
export function createBanner(host) {
  let slides = []; // [{ game, url }]
  let at = 0;
  let timer = null;
  let key = '';
  let away = false; // visible only on Overview
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const frames = [h('img', { class: 'banner-image', alt: '', referrerpolicy: 'no-referrer' }), h('img', { class: 'banner-image', alt: '', referrerpolicy: 'no-referrer' })];
  const caption = h('a', { class: 'banner-caption' });
  const dots = h('div', { class: 'banner-dots' });
  let front = 0;
  host.replaceChildren(...frames, h('div', { class: 'banner-shade' }), caption, dots);
  host.addEventListener('focusin', () => clearInterval(timer));
  host.addEventListener('focusout', () => restart());
  host.addEventListener('mouseenter', () => clearInterval(timer));
  host.addEventListener('mouseleave', () => restart());

  function showSlide(index, instant = false) {
    if (!slides.length) return;
    at = (index + slides.length) % slides.length;
    const slide = slides[at];
    const next = frames[1 - front];
    const reveal = () => {
      next.classList.add('shown');
      frames[front].classList.remove('shown');
      front = 1 - front;
    };
    if (instant || next.src === slide.url) {
      next.src = slide.url;
      reveal();
    } else {
      next.onload = reveal;
      next.onerror = reveal;
      next.src = slide.url;
    }
    drawCaption();
    for (const [index, dot] of [...dots.children].entries()) dot.setAttribute('aria-current', String(index === at));
  }

  function drawCaption() {
    const game = slides[at]?.game;
    if (!game) return;
    caption.href = `#/overview?game=${encodeURIComponent(game.id)}`;
    caption.replaceChildren(
      gameMark(game, 44),
      h('div', { class: 'banner-text' },
        h('div', { class: 'banner-title' }, game.name),
        h('div', { class: 'banner-meta' }, Number.isFinite(game.online) ? h('span', { class: 'live-dot', 'aria-hidden': 'true' }) : null,
          Number.isFinite(game.online) ? `${format(game.online, 'int')} playing now` : 'Not reporting players right now')));
  }

  function restart() {
    clearInterval(timer);
    if (!away && slides.length > 1 && !still.matches && !host.matches(':hover, :focus-within')) timer = setInterval(() => showSlide(at + 1), SHOW_FOR);
  }

  return {
    // list: the games to show (every game, or the one in view)
    update(list) {
      const next = list.flatMap((game) => (game.thumbs?.length ? game.thumbs : []).map((url) => ({ game, url })));
      // Round-robin over the games, so one game's many thumbnails don't come in a row
      const byGame = list.map((game) => next.filter((slide) => slide.game.id === game.id));
      const ordered = [];
      for (let round = 0; byGame.some((group) => group[round]); round++) for (const group of byGame) if (group[round]) ordered.push(group[round]);
      const newKey = ordered.map((slide) => slide.url).join('|');
      host.hidden = away || !ordered.length;
      if (newKey === key) {
        // the same pictures: only the titles and player counts may have changed
        slides = ordered;
        drawCaption();
        return;
      }
      key = newKey;
      slides = ordered;
      dots.replaceChildren(...slides.map((slide, index) => h('button', {
        type: 'button', class: 'banner-dot', 'aria-label': `${slide.game.name}, picture ${index + 1}`,
        onclick: () => { showSlide(index); restart(); },
      })));
      if (slides.length) {
        showSlide(Math.min(at, slides.length - 1), true);
        restart();
      } else clearInterval(timer);
    },
    set hidden(value) {
      if (value === away) return;
      away = value;
      restart();
      host.hidden = away || !slides.length;
    },
  };
}
