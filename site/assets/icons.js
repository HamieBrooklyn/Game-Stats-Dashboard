// The Icons page: a game's icons scheduled some hours before its Roblox events, its primary icon (back on after
// each event), what switches when, and what was switched. The collector does the switching (collector/src/icons.js).

import { h, timeAgo } from './format.js';
import { card } from './widgets.js';

const MAX_IMAGE = 4 * 1024 * 1024;
const SIDE = 512; // what a cropped or very big image is scaled to
const MODERATION = {
  Approved: ['ok', 'Approved'],
  Reviewing: ['pending', 'Roblox is reviewing it'],
  Rejected: ['error', 'Rejected by Roblox'],
};

// The form's state, kept across refreshes: { game, image, preview, note, name, hours, target, busy, error, done }
let draft = null;

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function when(at) {
  const date = new Date(at * 1000);
  const pad = (value) => String(value).padStart(2, '0');
  return `${WEEKDAYS[date.getUTCDay()]} ${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}, ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())} UTC`;
}
function fromNow(at) {
  const seconds = at - Date.now() / 1000;
  if (seconds <= 0) return timeAgo(at);
  if (seconds < 3600) return `in ${Math.max(1, Math.round(seconds / 60))} min`;
  if (seconds < 86400 * 2) return `in ${Math.round(seconds / 3600)} h`;
  return `in ${Math.round(seconds / 86400)} days`;
}
const local = (at) => new Date(at * 1000).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const hoursText = (hours) => (hours === 0 ? 'when the event starts' : `${hours < 1 ? `${Math.round(hours * 60)} min` : `${hours} h`} before`);

function badge(state) {
  const [tone, text] = MODERATION[state] || ['pending', state || 'Unknown'];
  return h('span', { class: 'status' }, h('span', { class: `dot ${tone}` }), text);
}

function picture(src, size, label = '') {
  return src
    ? h('img', { class: 'icon-pic', src, alt: label, width: size, height: size, style: `width:${size}px;height:${size}px`, referrerpolicy: 'no-referrer' })
    : h('span', { class: 'icon-pic empty', style: `width:${size}px;height:${size}px`, title: label }, '?');
}

// A picked file -> { image (base64), preview (small data: URL), note } or throws. Square images up to 4 MB go as
// they are; others are cropped to the middle square and scaled to 512×512.
async function readImage(file) {
  if (!/^image\/(png|jpeg)$/.test(file.type) && !(file.type === '' && /\.(png|jpe?g)$/i.test(file.name))) throw new Error('Use a PNG or JPEG image.');
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error("That image can't be read."));
      element.src = url;
    });
    const { naturalWidth: width, naturalHeight: height } = img;
    if (Math.min(width, height) < 128) throw new Error('The image is too small (512×512 is best).');
    const square = Math.min(width, height);
    const draw = (side, type, quality) => {
      const canvas = document.createElement('canvas');
      canvas.width = side;
      canvas.height = side;
      canvas.getContext('2d').drawImage(img, (width - square) / 2, (height - square) / 2, square, square, 0, 0, side, side);
      return canvas.toDataURL(type, quality);
    };
    const preview = draw(128, 'image/webp', 0.85);
    if (width === height && file.size <= MAX_IMAGE) {
      const data = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error("That image can't be read."));
        reader.readAsDataURL(file);
      });
      return { image: data.slice(data.indexOf(',') + 1), preview, note: `${width}×${height}` };
    }
    const data = draw(Math.min(SIDE, square), 'image/png');
    return { image: data.slice(data.indexOf(',') + 1), preview, note: width === height ? `scaled to ${Math.min(SIDE, square)}×${Math.min(SIDE, square)}` : `cropped to the middle square, ${Math.min(SIDE, square)}×${Math.min(SIDE, square)}` };
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Lets an image file be dragged onto `element` from the computer; `onFile(file)` gets the first one.
function dropZone(element, onFile, enabled = true) {
  if (!enabled) return element;
  let depth = 0;
  const hasFiles = (event) => [...(event.dataTransfer?.types || [])].includes('Files');
  element.classList.add('drop-zone');
  element.addEventListener('dragenter', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    depth += 1;
    element.classList.add('dragging');
  });
  element.addEventListener('dragover', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  });
  element.addEventListener('dragleave', () => {
    depth = Math.max(0, depth - 1);
    if (!depth) element.classList.remove('dragging');
  });
  element.addEventListener('drop', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    event.stopPropagation();
    depth = 0;
    element.classList.remove('dragging');
    const file = event.dataTransfer.files?.[0];
    if (file) onFile(file);
  });
  return element;
}

// A file dropped anywhere else on the page would make the browser open it and leave the dashboard
let guarded = false;
function guardPageDrops() {
  if (guarded) return;
  guarded = true;
  const stop = (event) => {
    if ([...(event.dataTransfer?.types || [])].includes('Files') && !event.target.closest?.('.drop-zone')) {
      event.preventDefault();
      if (event.type === 'dragover') event.dataTransfer.dropEffect = 'none';
    }
  };
  window.addEventListener('dragover', stop);
  window.addEventListener('drop', stop);
}

const targetText = (target, events) => {
  if (target.kind === 'all') return 'every event';
  if (target.kind === 'title') return `every “${target.value}” event`;
  const event = events.find((item) => item.id === target.value);
  return event ? `“${event.title}” on ${when(event.start)}` : 'an event that has passed';
};

// ctx: { api(path) -> { data }, post(path, body) -> data, rerender() }
export async function iconsPage(gameId, ctx) {
  const base = `/v1/games/${encodeURIComponent(gameId)}/icons`;
  const { data } = await ctx.api(base);
  return draw(data, gameId, base, ctx);
}

function draw(data, gameId, base, ctx) {
  guardPageDrops();
  if (!draft || draft.game !== gameId) draft = { game: gameId, image: null, preview: null, note: '', name: '', hours: '24', target: 'all', busy: false, error: '', done: '' };
  const pictures = new Map([[data.primary?.asset, data.primary?.preview], ...data.icons.map((icon) => [icon.asset, icon.preview])]);
  const act = async (path, body, button) => {
    if (button) button.setAttribute('aria-disabled', 'true');
    try {
      await ctx.post(`${base}/${path}`, body);
      ctx.rerender();
    } catch (error) {
      alert(error.message);
      if (button) button.removeAttribute('aria-disabled');
    }
  };
  const filePicker = (onPick) => {
    const input = h('input', { type: 'file', accept: 'image/png,image/jpeg', hidden: true });
    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      input.value = '';
      if (file) await onPick(file);
    });
    return input;
  };

  const parts = [];
  if (!data.ready) {
    parts.push(card(null, h('p', { class: 'note error' }, 'Icons are switched with the Roblox account cookie: put ROBLOX_CREATOR_COOKIE in collector/.env on the Mac, then restart the collector.')));
  }

  // --- Now: what's on, the primary icon ---
  const pickPrimary = async (file) => {
    if (!data.ready) return;
    try {
      const image = await readImage(file);
      if (!confirm(`Upload this as ${data.game.name}'s primary icon? It goes on the game whenever no event icon is on (${image.note}).`)) return;
      await act('primary', { image: image.image, preview: image.preview });
    } catch (error) {
      alert(error.message);
    }
  };
  const primaryPick = filePicker(pickPrimary);
  const nowOn = data.now;
  const primary = data.primary;
  parts.push(card('Icon now',
    h('div', { class: 'icon-now' },
      h('div', { class: 'icon-slot' },
        picture(nowOn ? pictures.get(nowOn.asset) || data.game.icon : data.game.icon, 96, 'Icon now'),
        h('div', { class: 'icon-slot-text' },
          h('strong', {}, nowOn ? nowOn.label : 'Not managed yet'),
          h('span', { class: 'note' }, data.applied
            ? `Put on ${timeAgo(data.applied.at)}${data.applied.asset !== nowOn?.asset ? ' · switching within a minute' : ''}`
            : nowOn ? 'Goes on within a minute' : 'Add an icon below and the game icon is managed from then on.'))),
      dropZone(h('div', { class: 'icon-slot', title: data.ready ? 'Drop an image here to make it the primary icon' : null },
        picture(primary?.preview, 96, 'Primary icon'),
        h('div', { class: 'icon-slot-text' },
          h('strong', {}, 'Primary icon'),
          primary
            ? [badge(primary.moderation), h('span', { class: 'note' }, primary.from === 'roblox' ? `The icon the game had on Roblox${primary.by ? `, picked by ${primary.by}` : ''}` : `Uploaded by ${primary.by} ${timeAgo(primary.at)}`)]
            : h('span', { class: 'note' }, 'The game’s current icon becomes the primary one when you add the first event icon.'),
          h('span', { class: 'note' }, 'On whenever no event icon is.'),
          h('div', { class: 'icon-actions' },
            h('button', { class: 'button small', type: 'button', onclick: () => primaryPick.click(), 'aria-disabled': data.ready ? null : 'true' }, 'Upload a new primary'),
            h('button', { class: 'button small', type: 'button', 'aria-disabled': data.ready ? null : 'true', title: "Makes the icon the game has on Roblox right now the primary one (when you've changed it on Roblox yourself)", onclick: (event) => confirm('Make the icon the game has on Roblox right now its primary icon?') && act('primary', { fromRoblox: true }, event.currentTarget) }, 'Use the icon on Roblox now'),
            primaryPick))), pickPrimary, data.ready)),
    data.eventsError ? h('p', { class: 'note error', style: 'margin-top:10px' }, `Reading the events from Roblox failed: ${data.eventsError}`) : null));

  // --- Coming up ---
  parts.push(card('Coming up',
    h('p', { class: 'card-sub' }, 'Every switch in the next 45 days, from the events on Roblox. Times are UTC (hover one for your own time). The collector checks every minute.'),
    data.steps.length
      ? h('ol', { class: 'icon-steps' }, data.steps.map((step) => h('li', {},
        picture(pictures.get(step.asset), 36, step.label),
        h('div', {}, h('strong', {}, step.label), h('div', { class: 'note', title: local(step.at) }, `${when(step.at)} · ${fromNow(step.at)}`)))))
      : h('p', { class: 'note' }, data.icons.length ? 'No switch in the next 45 days: no event on Roblox matches the icons, or they wait for Roblox to approve them.' : 'Nothing scheduled.')));

  // --- The icons ---
  parts.push(dropZone(card(`Event icons (${data.icons.length})`,
    data.icons.length
      ? h('div', { class: 'icon-grid' }, [...data.icons].sort((a, b) => b.hours - a.hours).map((icon) => h('div', { class: 'icon-card' },
        picture(icon.preview, 64, icon.name),
        h('div', { class: 'icon-card-text' },
          h('strong', {}, icon.name),
          h('span', { class: 'note' }, `${hoursText(icon.hours)} ${targetText(icon.target, data.events)}`),
          badge(icon.moderation),
          h('span', { class: 'note' }, `Added by ${icon.by} ${timeAgo(icon.at)}`)),
        h('button', { class: 'button small', type: 'button', 'aria-label': `Delete ${icon.name}`, title: 'Delete (the image stays on Roblox)', onclick: (event) => confirm(`Delete “${icon.name}”? If it's on the game now, the icon it should have goes back on.`) && act('delete', { id: icon.id }, event.currentTarget) }, 'Delete'))))
      : h('p', { class: 'note' }, 'No event icons yet. Drop an image here to start one.')), (picked) => loadDraft(picked, ctx, true)));

  // --- Add one ---
  parts.push(addForm(data, base, ctx));

  // --- Roblox's events ---
  parts.push(card('Events on Roblox',
    h('p', { class: 'card-sub' }, `From Creator Hub${data.eventsAt ? `, read ${timeAgo(data.eventsAt)}` : ''}. Make or change events on Roblox; they show here within 10 minutes.`,
      ' ', h('button', { class: 'button small', type: 'button', 'aria-disabled': data.ready ? null : 'true', onclick: (event) => act('refresh', {}, event.currentTarget) }, 'Read again now')),
    data.events.length
      ? h('div', { class: 'table-wrap' }, h('table', {},
        h('thead', {}, h('tr', {}, ['Event', 'Starts', 'Ends', 'Icons'].map((name) => h('th', {}, name)))),
        h('tbody', {}, data.events.map((event) => h('tr', {},
          h('td', {}, event.title, event.start <= data.at ? h('span', { class: 'status', style: 'margin-left:8px' }, h('span', { class: 'dot ok' }), 'live') : null),
          h('td', { title: local(event.start) }, `${when(event.start)} · ${fromNow(event.start)}`),
          h('td', { title: local(event.end) }, when(event.end)),
          h('td', {}, event.icons.length ? h('span', { class: 'icon-row' }, event.icons.map((id) => data.icons.find((icon) => icon.id === id)).filter(Boolean).map((icon) => picture(icon.preview, 24, `${icon.name}: ${hoursText(icon.hours)}`))) : h('span', { class: 'muted' }, 'none')))))))
      : h('p', { class: 'note' }, 'No upcoming events on Roblox.')));

  // --- What was switched ---
  if (data.history.length) {
    parts.push(card('Changes',
      h('ul', { class: 'icon-history' }, data.history.map((entry) => h('li', {},
        picture(pictures.get(entry.asset), 24, entry.label),
        h('span', {}, entry.ok ? entry.label : h('span', { class: 'error-text' }, `${entry.label} failed: ${entry.error}`)),
        h('span', { class: 'note', title: `${when(entry.at)} (${local(entry.at)})` }, timeAgo(entry.at)))))));
  }
  return parts;
}

function addForm(data, base, ctx) {
  const titles = data.titles || [];
  const options = [
    h('option', { value: 'all' }, 'Every event'),
    ...titles.map((title) => h('option', { value: `title:${title}` }, `Every “${title}” event`)),
    ...data.events.map((event) => h('option', { value: `event:${event.id}` }, `Only “${event.title}”, ${when(event.start)}`)),
  ];
  const target = h('select', { class: 'select', id: 'icon-target', onchange: (event) => { draft.target = event.currentTarget.value; } }, options);
  target.value = [...target.options].some((option) => option.value === draft.target) ? draft.target : 'all';
  draft.target = target.value;
  const name = h('input', { class: 'input', id: 'icon-name', maxlength: '60', placeholder: 'Frost Week teaser', value: draft.name, oninput: (event) => { draft.name = event.currentTarget.value; } });
  const hours = h('input', { class: 'input', id: 'icon-hours', type: 'number', min: '0', max: '720', step: '0.5', value: draft.hours, style: 'width:100px', oninput: (event) => { draft.hours = event.currentTarget.value; } });
  const status = h('p', { class: `note${draft.error ? ' error' : ''}`, role: 'status' }, draft.error || draft.done || (draft.busy ? 'Uploading to Roblox…' : ''));
  const file = h('input', { type: 'file', accept: 'image/png,image/jpeg', hidden: true });
  const redraw = () => ctx.rerender();
  const show = h('button', { class: 'icon-drop', type: 'button', onclick: () => file.click() },
    draft.preview ? picture(draft.preview, 96, 'The new icon') : h('span', { class: 'icon-drop-empty' }, '+ Pick or drop an image'),
    h('span', { class: 'note' }, draft.preview ? `${draft.note} · pick or drop another` : 'PNG or JPEG, square, 512×512 is best'));
  file.addEventListener('change', () => {
    const picked = file.files?.[0];
    file.value = '';
    if (picked) loadDraft(picked, ctx);
  });
  const submit = h('button', { class: 'button primary', type: 'submit', 'aria-disabled': !data.ready || draft.busy ? 'true' : null }, draft.busy ? 'Uploading…' : 'Upload to Roblox and schedule');
  const form = h('form', {
    class: 'icon-form',
    onsubmit: async (event) => {
      event.preventDefault();
      if (draft.busy || !data.ready) return;
      if (!draft.image) {
        draft.error = 'Pick an image first.';
        return redraw();
      }
      const [kind, ...rest] = draft.target.split(':');
      Object.assign(draft, { busy: true, error: '', done: '' });
      redraw();
      try {
        await ctx.post(`${base}/add`, { name: draft.name, hours: Number(draft.hours), target: kind === 'all' ? { kind } : { kind, value: rest.join(':') }, image: draft.image, preview: draft.preview });
        Object.assign(draft, { image: null, preview: null, note: '', name: '', busy: false, done: 'Uploaded. Roblox reviews new images first; the icon goes on at its time once it’s approved.' });
      } catch (error) {
        Object.assign(draft, { busy: false, error: error.message });
      }
      redraw();
    },
  },
  show, file,
  h('div', { class: 'icon-fields' },
    h('label', { class: 'field' }, h('span', { class: 'fact-label' }, 'Name'), name),
    h('label', { class: 'field' }, h('span', { class: 'fact-label' }, 'Hours before the event starts'), hours),
    h('label', { class: 'field' }, h('span', { class: 'fact-label' }, 'For'), target),
    h('div', { class: 'icon-actions' }, submit),
    status));
  return dropZone(card('Add an event icon',
    h('p', { class: 'card-sub' }, 'The icon goes on the game this many hours before each matching event starts and stays until the event ends, then the primary icon comes back. With several icons for one event, the one closest to the start wins (24 h teaser, then a 1 h “starting soon”, then 0 for while it’s live). Anyone who can see this game can schedule its icons.'),
    form), (picked) => loadDraft(picked, ctx));
}

// An image picked or dropped for a new event icon -> the form's draft
async function loadDraft(picked, ctx, scroll = false) {
  if (draft.busy) return;
  try {
    Object.assign(draft, await readImage(picked), { error: '', done: '' });
    if (!draft.name) draft.name = picked.name.replace(/\.[a-z]+$/i, '').slice(0, 60);
  } catch (error) {
    Object.assign(draft, { image: null, preview: null, error: error.message, done: '' });
  }
  await ctx.rerender();
  if (scroll) document.querySelector('.icon-form')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

// While an upload runs or an image is picked, a refresh doesn't redraw the page
export const iconsBusy = () => Boolean(draft && (draft.busy || draft.image));
