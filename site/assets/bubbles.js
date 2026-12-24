// Everyone playing right now as a bubble with their Roblox avatar (the top of a game's Live page). The better a player
// is for us (Fit, collector/src/ideal.js: time played, Robux, closeness to the ideal player), the bigger the bubble.
// All of them fall towards the middle, the big ones hardest, and push each other away; now and then one shoves its
// neighbours, so it never settles. A player who joins pops up, one who leaves goes in a puff.
// Hover (or tap) for who it is, click for everything about them.
//
// The page is drawn again every 15 seconds, so there's one field, kept here: its canvas moves into the new page and
// goes on where it was. It only runs while it's on screen; with reduced motion it's a still picture.

import { format, h } from './format.js';

const MAX_BUBBLES = 400; // the best ones, when more are playing
const STEP = 1 / 60;
const FILL = 0.42; // of the field covered by bubbles, at most
const RING_TEXT = { ideal: 'Ideal', core: 'Core', casual: 'Casual' };
const KIND_TEXT = { returning: 'returning', new: 'new' };
const TAU = Math.PI * 2;

const keyOf = (person) => person.Name.toLowerCase(); // a name is there from the start, the user id comes later
const random = (from, to) => from + Math.random() * (to - from);
const still = matchMedia('(prefers-reduced-motion: reduce)');

// A bubble's radius before the field's scale. Not read yet: as small as someone with nothing.
export const baseRadius = (person) => 15 + 47 * ((person.Fit?.Score ?? 0) / 100) ** 0.85;

// How much every radius is scaled so they all fit the field
export function fieldScale(radii, width, height) {
  const area = radii.reduce((sum, radius) => sum + Math.PI * radius * radius, 0);
  return area > 0 ? Math.min(2, Math.sqrt((FILL * width * height) / area)) : 1;
}

function createField() {
  const canvas = h('canvas', { role: 'img' });
  const context = canvas.getContext('2d');
  const tooltip = h('div', { class: 'tooltip', hidden: true });
  const empty = h('p', { class: 'note bubbles-empty', hidden: true }, "Nobody's playing right now. Players pop up here as they join.");
  const probe = h('span', { hidden: true });
  const stage = h('div', { class: 'bubbles' }, canvas, tooltip, empty, probe);

  const bubbles = new Map(); // key -> bubble
  let list = []; // the same, in the order they're drawn
  let puffs = [];
  let game = null, onOpen = null;
  let width = 0, height = 0, ratio = 1;
  let colors = {}, colorsAt = 0;
  let pointer = null, held = null, tapped = null;
  let running = false, seen = true, last = 0, spare = 0, clock = 0, nextShove = 1;

  // Canvas can't use the page's colour variables, so they're read through an element
  function readColors() {
    colorsAt = clock;
    const read = (value) => {
      probe.style.color = value;
      return getComputedStyle(probe).color;
    };
    colors = {
      returning: read('var(--returning)'), new: read('var(--new)'), unknown: read('var(--field)'),
      ink: read('var(--ink)'), soft: read('var(--ink-2)'),
      fill: {
        returning: read('color-mix(in srgb, var(--returning) 22%, var(--plate))'),
        new: read('color-mix(in srgb, var(--new) 22%, var(--plate))'),
        unknown: read('var(--plate)'),
      },
    };
  }

  function rescale() {
    if (!width) return;
    const scale = fieldScale(list.map((bubble) => baseRadius(bubble.person)), width, height);
    for (const bubble of list) bubble.target = baseRadius(bubble.person) * scale;
    list.sort((a, b) => a.target - b.target);
  }

  function loadPicture(bubble) {
    const url = bubble.person.Headshot;
    if (bubble.url === url) return;
    bubble.url = url;
    if (!url) { bubble.picture = null; return; }
    const picture = new Image();
    picture.referrerPolicy = 'no-referrer';
    picture.onload = () => {
      if (bubble.url !== url) return;
      bubble.picture = picture;
      if (still.matches) draw();
    };
    picture.src = url;
  }

  function add(person, wait) {
    const angle = random(0, TAU), out = random(0.35, 0.9);
    const bubble = {
      person, key: keyOf(person), wait, pop: 0, popSpeed: 0, radius: 0, target: 0, picture: null, url: null,
      x: width / 2 + Math.cos(angle) * out * (width / 2), y: height / 2 + Math.sin(angle) * out * (height / 2),
      vx: 0, vy: 0, phase: random(0, TAU), pace: random(0.25, 0.6),
    };
    bubbles.set(bubble.key, bubble);
    list.push(bubble);
    return bubble;
  }

  function leave(bubble) {
    bubbles.delete(bubble.key);
    list.splice(list.indexOf(bubble), 1);
    if (held === bubble) held = null;
    if (still.matches || bubble.pop < 0.2) return;
    const radius = bubble.radius;
    puffs.push({
      bubble, radius, age: 0,
      bits: Array.from({ length: 12 }, (_, index) => ({ angle: (index / 12) * TAU + random(-0.2, 0.2), far: random(0.7, 1.5), size: random(0.1, 0.22) })),
    });
    shove(bubble, radius * 3, 130);
  }

  // Everyone within reach of a bubble is pushed away from it
  function shove(from, reach, speed) {
    for (const other of list) {
      if (other === from || other.wait > 0) continue;
      const dx = other.x - from.x, dy = other.y - from.y, distance = Math.hypot(dx, dy) || 1;
      const near = 1 - (distance - other.radius) / reach;
      if (near <= 0) continue;
      const push = Math.min(1, near) * speed;
      other.vx += (dx / distance) * push;
      other.vy += (dy / distance) * push;
    }
  }

  function step(dt) {
    clock += dt;
    const cx = width / 2, cy = height / 2;
    // The pull is weaker along the field's longer side, so the crowd takes the field's shape
    const wide = Math.min(1, (height / width) ** 1.4), tall = Math.min(1, (width / height) ** 1.4);
    const drag = Math.exp(-1.5 * dt);
    for (const bubble of list) {
      if (bubble.wait > 0) { bubble.wait -= dt; continue; }
      // Popping up overshoots a little, like a spring
      bubble.popSpeed += (240 * (1 - bubble.pop) - 17 * bubble.popSpeed) * dt;
      bubble.pop = Math.max(0, bubble.pop + bubble.popSpeed * dt);
      bubble.size = (bubble.size ?? bubble.target) + (bubble.target - (bubble.size ?? bubble.target)) * (1 - Math.exp(-4 * dt));
      bubble.radius = bubble.size * bubble.pop;
      if (bubble === held) { bubble.vx = bubble.vy = 0; continue; }
      const pull = 2.6 + 5 * ((bubble.person.Fit?.Score ?? 0) / 100);
      const angle = bubble.phase + clock * bubble.pace;
      bubble.vx = (bubble.vx + (-(bubble.x - cx) * pull * wide + Math.cos(angle) * 34) * dt) * drag;
      bubble.vy = (bubble.vy + (-(bubble.y - cy) * pull * tall + Math.sin(angle * 1.3) * 34) * dt) * drag;
      bubble.x += bubble.vx * dt;
      bubble.y += bubble.vy * dt;
    }
    if (clock >= nextShove && list.length > 1) {
      const from = list[Math.floor(Math.random() * list.length)];
      if (!(from.wait > 0) && from !== held) {
        shove(from, from.radius * 2 + 40, 150);
        const angle = random(0, TAU);
        from.vx += Math.cos(angle) * 110;
        from.vy += Math.sin(angle) * 110;
      }
      nextShove = clock + random(0.5, 1.3);
    }
    collide();
    collide();
    for (const puff of puffs) puff.age += dt;
    puffs = puffs.filter((puff) => puff.age < 0.6);
  }

  function collide() {
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (a.wait > 0) continue;
      for (let j = i + 1; j < list.length; j++) {
        const b = list[j];
        if (b.wait > 0) continue;
        const room = a.radius + b.radius + 2;
        let dx = b.x - a.x, dy = b.y - a.y;
        if (dx > room || dx < -room || dy > room || dy < -room) continue;
        let distance = Math.hypot(dx, dy);
        if (distance >= room) continue;
        if (distance < 0.01) { dx = 0.01; dy = 0; distance = 0.01; }
        const nx = dx / distance, ny = dy / distance;
        // The bigger one moves less; the one under the pointer not at all
        const wa = a === held ? 0 : 1 / (a.radius * a.radius + 1), wb = b === held ? 0 : 1 / (b.radius * b.radius + 1);
        const weight = wa + wb;
        const overlap = ((room - distance) * 0.6) / weight;
        a.x -= nx * overlap * wa; a.y -= ny * overlap * wa;
        b.x += nx * overlap * wb; b.y += ny * overlap * wb;
        const closing = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
        if (closing >= 0) continue;
        const bounce = (-1.45 * closing) / weight;
        a.vx -= nx * bounce * wa; a.vy -= ny * bounce * wa;
        b.vx += nx * bounce * wb; b.vy += ny * bounce * wb;
      }
    }
    for (const bubble of list) {
      const edge = bubble.radius + 2;
      if (bubble.x < edge) { bubble.x = edge; bubble.vx = Math.abs(bubble.vx) * 0.5; }
      if (bubble.x > width - edge) { bubble.x = width - edge; bubble.vx = -Math.abs(bubble.vx) * 0.5; }
      if (bubble.y < edge) { bubble.y = edge; bubble.vy = Math.abs(bubble.vy) * 0.5; }
      if (bubble.y > height - edge) { bubble.y = height - edge; bubble.vy = -Math.abs(bubble.vy) * 0.5; }
    }
  }

  const circle = (x, y, radius) => { context.beginPath(); context.arc(x, y, Math.max(0, radius), 0, TAU); };

  function drawBubble(bubble, radius, alpha) {
    const kind = KIND_TEXT[bubble.person.Kind] ? bubble.person.Kind : 'unknown';
    context.globalAlpha = alpha;
    circle(bubble.x, bubble.y, radius);
    context.fillStyle = colors.fill[kind];
    context.fill();
    if (bubble.picture) {
      context.save();
      context.clip();
      context.drawImage(bubble.picture, bubble.x - radius, bubble.y - radius, radius * 2, radius * 2);
      context.restore();
    } else {
      context.fillStyle = colors.soft;
      context.font = `600 ${(radius * 0.8).toFixed(1)}px "Mona Sans", sans-serif`;
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      context.fillText((bubble.person.DisplayName || bubble.person.Name).slice(0, 1).toUpperCase(), bubble.x, bubble.y + radius * 0.05);
    }
    const line = Math.max(1.5, Math.min(4, radius * 0.09));
    circle(bubble.x, bubble.y, radius - line / 2);
    context.lineWidth = line;
    context.strokeStyle = colors[kind];
    context.stroke();
  }

  function draw() {
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    context.imageSmoothingQuality = 'high';
    for (const bubble of list) {
      if (bubble.wait > 0 || bubble === held) continue;
      drawBubble(bubble, bubble.radius, bubble.person.Away ? 0.5 : 1);
    }
    for (const { bubble, radius, age, bits } of puffs) {
      const at = age / 0.6, ease = 1 - (1 - at) ** 3;
      if (at < 0.4) drawBubble(bubble, radius * (1 + at * 0.7), 1 - at / 0.4);
      context.globalAlpha = 1 - at;
      context.fillStyle = colors[bubble.person.Kind] || colors.unknown;
      for (const bit of bits) {
        const far = radius * (0.7 + ease * bit.far);
        circle(bubble.x + Math.cos(bit.angle) * far, bubble.y + Math.sin(bit.angle) * far, radius * bit.size * (1 - at * 0.6));
        context.fill();
      }
    }
    if (held) {
      drawBubble(held, held.radius, 1);
      circle(held.x, held.y, held.radius + 2.5);
      context.lineWidth = 2;
      context.strokeStyle = colors.ink;
      context.stroke();
    }
    context.globalAlpha = 1;
  }

  // --- Who's under the pointer ---
  const row = (label, value) => h('div', { class: 'tooltip-row' }, label, h('span', { class: 'v' }, value));
  function describe(person) {
    const name = person.DisplayName || person.Name;
    const fit = person.Fit;
    const kind = KIND_TEXT[person.Kind];
    return [
      h('div', { class: 'tooltip-title' }, name, name !== person.Name ? ` @${person.Name}` : '', kind ? `, ${kind}` : ''),
      ...(fit ? [
        row('Score', `${fit.Score} of 100`),
        row('Played', person.Playtime ? format(person.Playtime, 'dur') : 'Just started'),
        row('Spent', person.Spent ? format(person.Spent, 'robux') : 'Nothing yet'),
        row('Audience match', `${Math.round(fit.Audience * 100)}%`),
        row('Ring', RING_TEXT[fit.Ring]),
      ] : [h('div', { class: 'muted' }, person.Note || "Their save hasn't been read yet")]),
    ];
  }

  function point() {
    const before = held;
    held = null;
    if (pointer) {
      // The one held keeps the pointer until it's clearly off it
      if (before && bubbles.has(before.key) && Math.hypot(before.x - pointer.x, before.y - pointer.y) <= before.radius + 3) held = before;
      for (let index = list.length - 1; !held && index >= 0; index--) {
        const bubble = list[index];
        if (!(bubble.wait > 0) && Math.hypot(bubble.x - pointer.x, bubble.y - pointer.y) <= bubble.radius) held = bubble;
      }
    }
    if (held !== before) canvas.style.cursor = held ? 'pointer' : '';
    if (!held) { tooltip.hidden = true; tooltip.person = null; return; }
    if (tooltip.person !== held.person) {
      tooltip.person = held.person;
      tooltip.replaceChildren(...describe(held.person));
    }
    tooltip.hidden = false;
    // Above it, or below when there's no room above; never off the sides
    const half = tooltip.offsetWidth / 2, tall = tooltip.offsetHeight;
    const above = held.y - held.radius - 8;
    tooltip.style.left = `${Math.min(Math.max(held.x, half), Math.max(half, width - half))}px`;
    tooltip.style.top = `${above - tall < -60 ? held.y + held.radius + 8 + tall : above}px`;
  }

  function movePointer(event) {
    const box = canvas.getBoundingClientRect();
    pointer = { x: event.clientX - box.left, y: event.clientY - box.top };
    if (still.matches) { point(); draw(); }
  }
  canvas.addEventListener('pointermove', movePointer);
  canvas.addEventListener('pointerdown', (event) => {
    // A first tap says who it is, the next one opens them; a mouse has already hovered
    tapped = event.pointerType === 'mouse' ? null : { held };
    movePointer(event);
    point();
  });
  canvas.addEventListener('pointerleave', (event) => {
    if (event.pointerType !== 'mouse') return; // a finger lifted: what it tapped stays up
    pointer = null;
    if (still.matches) { point(); draw(); }
  });
  canvas.addEventListener('click', () => {
    if (held && (!tapped || tapped.held === held)) onOpen?.(held.person);
  });
  document.addEventListener('pointerdown', (event) => { if (event.target !== canvas) pointer = null; });

  // --- Running ---
  function frame(now) {
    if (!running) return;
    if (!stage.isConnected || !seen || still.matches) { running = false; return; }
    requestAnimationFrame(frame);
    spare = Math.min(spare + (now - last) / 1000, STEP * 4); // back from a hidden tab: no leap
    last = now;
    if (!width) return;
    if (clock - colorsAt > 1) readColors(); // the theme may have changed
    while (spare >= STEP) { step(STEP); spare -= STEP; }
    point();
    draw();
  }
  function start() {
    if (still.matches) return settle();
    if (running) return;
    running = true;
    last = performance.now();
    spare = 0;
    requestAnimationFrame(frame);
  }
  // Reduced motion: where they'd end up, drawn once
  function settle() {
    if (!width || !stage.isConnected) return;
    readColors();
    for (const bubble of list) { bubble.wait = 0; bubble.pop = 1; bubble.popSpeed = 0; bubble.size = bubble.target; }
    nextShove = Infinity;
    for (let index = 0; index < 240; index++) step(STEP);
    nextShove = clock + 1;
    point();
    draw();
  }
  still.addEventListener('change', start);

  new ResizeObserver(() => {
    const before = { width, height };
    if (!canvas.clientWidth) return;
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    ratio = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    for (const bubble of list) {
      // The first size: they were added before the field had one
      bubble.x = before.width ? (bubble.x / before.width) * width : random(0.1, 0.9) * width;
      bubble.y = before.height ? (bubble.y / before.height) * height : random(0.1, 0.9) * height;
    }
    rescale();
    if (still.matches) settle();
    else if (list.length || puffs.length) { readColors(); draw(); }
  }).observe(canvas);
  new IntersectionObserver((entries) => {
    seen = entries[entries.length - 1].isIntersecting;
    if (seen && stage.isConnected) start();
  }).observe(canvas);

  return {
    stage,
    // people: everyone online in this game now. open(person): a click on one.
    update(id, people, open) {
      onOpen = open;
      if (game !== id) {
        game = id;
        bubbles.clear();
        list = [];
        puffs = [];
        held = pointer = null;
      }
      const now = new Map();
      const ranked = [...people].sort((a, b) => (b.Fit?.Score ?? -1) - (a.Fit?.Score ?? -1));
      for (const person of ranked) if (now.size < MAX_BUBBLES && !now.has(keyOf(person))) now.set(keyOf(person), person);
      for (const bubble of [...list]) if (!now.has(bubble.key)) leave(bubble);
      const fresh = [...now].filter(([key]) => !bubbles.has(key)).length;
      let index = 0;
      for (const [key, person] of now) {
        const bubble = bubbles.get(key) || add(person, index++ * Math.min(0.07, 2.2 / fresh)); // one after another
        bubble.person = person;
        loadPicture(bubble);
      }
      rescale();
      empty.hidden = list.length > 0;
      canvas.setAttribute('aria-label', `${list.length} player${list.length === 1 ? '' : 's'} online as bubbles, bigger the better they are for us. The same players are listed by server below.`);
      queueMicrotask(start); // once it's on the page
    },
  };
}

let field = null;

export function bubbleField(game, people, open) {
  field ??= createField();
  field.update(game, people, open);
  return field.stage;
}
