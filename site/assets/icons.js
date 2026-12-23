// The Icons page: a game's icons scheduled before or during Roblox events (a during icon for the whole event, a
// set time from its start, or a set time after it), its primary icon (back on after each event), what switches
// when, and what was switched. The collector does the switching (collector/src/icons.js).

import { h, timeAgo } from './format.js';
import { panel } from './ui.js';

const MAX_IMAGE = 4 * 1024 * 1024;
const SIDE = 512; // what a cropped or very big image is scaled to
const MODERATION = {
  Approved: ['ok', 'Approved'],
  Reviewing: ['pending', 'Roblox is reviewing it'],
  Rejected: ['error', 'Rejected by Roblox'],
};

// Keep the draft and the last countdown choice across refreshes and switches to "During event". `stay` is how
// long a during icon is on: 'event' (the whole event), or `stayMinutes` from its 'start' or after its 'end'.
let draft = null;
const DAY = 24 * 60;
const presets = [1, 5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240, 360, 480, 720, DAY, 2 * DAY, 3 * DAY, 7 * DAY, 14 * DAY, 30 * DAY];
const blank = (game) => ({ game, editing: null, current: null, image: null, preview: null, note: '', name: '', during: false, minutes: DAY, custom: false, stay: 'event', stayMinutes: 60, target: 'all', busy: false, error: '', done: '' });
const targetValue = (target) => (target.kind === 'all' ? 'all' : `${target.kind}:${target.value}`);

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
function durationText(minutes) {
  const part = (n, unit) => n ? `${n} ${unit}${n === 1 ? '' : 's'}` : '';
  return [part(Math.floor(minutes / DAY), 'day'), part(Math.floor(minutes % DAY / 60), 'hour'), part(minutes % 60, 'minute')].filter(Boolean).join(' ');
}
const timingText = (hours) => hours === 0 ? 'During' : `${durationText(Math.round(hours * 60))} before`;
// A during icon's own time, after "During every event": ", for the first 2 hours" / ", and 1 hour after it ends"
function stayText(icon) {
  if (icon.hours !== 0 || !icon.until) return '';
  const time = durationText(Math.round(icon.until.seconds / 60));
  return icon.until.from === 'end' ? `, and ${time} after it ends` : `, for the first ${time}`;
}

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

// Lets an image file be dragged onto `element` from the computer; `onFile(file)` gets the first one. With zones
// inside zones (an icon's card in the icons card), the innermost one under the pointer takes the file.
let lit = null;
let unlight = null;
function dropZone(element, onFile, enabled = true) {
  if (!enabled) return element;
  const hasFiles = (event) => [...(event.dataTransfer?.types || [])].includes('Files');
  const mine = (event) => hasFiles(event) && event.target.closest?.('.drop-zone') === element;
  element.classList.add('drop-zone');
  element.addEventListener('dragover', (event) => {
    if (!mine(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    if (lit !== element) {
      lit?.classList.remove('dragging');
      lit = element;
      element.classList.add('dragging');
    }
    // dragover keeps coming while the pointer is over it: once it stops, the zone goes dark again
    clearTimeout(unlight);
    unlight = setTimeout(() => {
      lit?.classList.remove('dragging');
      lit = null;
    }, 150);
  });
  element.addEventListener('drop', (event) => {
    if (!mine(event)) return;
    event.preventDefault();
    clearTimeout(unlight);
    element.classList.remove('dragging');
    lit = null;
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
  // Someone who may only look (the owner decides on People) sees it all with nothing to press
  const locked = data.allowed === false;
  const cookie = data.ready;
  if (locked) data = { ...data, ready: false };
  if (!draft || draft.game !== gameId) draft = blank(gameId);
  if (draft.editing && !draft.busy && !data.icons.some((icon) => icon.id === draft.editing)) Object.assign(draft, blank(gameId), { error: 'The icon you were editing was deleted.' });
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
  if (locked) {
    parts.push(panel(null, h('p', { class: 'note' }, "You can look at this game's icons, but not change them. Ask the owner if you should be able to.")));
  } else if (!cookie) {
    parts.push(panel(null, h('p', { class: 'note error' }, 'Icons are switched with the Roblox account cookie: put ROBLOX_CREATOR_COOKIE in collector/.env on the Mac, then restart the collector.')));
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
  parts.push(panel('Icon now',
    h('div', { class: 'icon-now' },
      h('div', { class: 'icon-slot' },
        picture(nowOn ? pictures.get(nowOn.asset) || data.game.icon : data.game.icon, 96, 'Icon now'),
        h('div', { class: 'icon-slot-text' },
          h('strong', {}, nowOn ? nowOn.label : 'Not managed yet'),
          h('span', { class: 'note' }, data.applied
            ? `Put on ${timeAgo(data.applied.at)}${data.applied.asset !== nowOn?.asset ? ', switching within a minute' : ''}`
            : nowOn ? 'Goes on within a minute' : locked ? 'The icon it has on Roblox.' : 'Add an icon below and the game icon is managed from then on.'))),
      dropZone(h('div', { class: 'icon-slot', title: data.ready ? 'Drop an image here to make it the primary icon' : null },
        picture(primary?.preview, 96, 'Primary icon'),
        h('div', { class: 'icon-slot-text' },
          h('strong', {}, 'Primary icon'),
          primary
            ? [badge(primary.moderation), h('span', { class: 'note' }, primary.from === 'roblox' ? `The icon the game had on Roblox${primary.by ? `, picked by ${primary.by}` : ''}` : `Uploaded by ${primary.by} ${timeAgo(primary.at)}`)]
            : h('span', { class: 'note' }, 'The game’s current icon becomes the primary one when you add the first event icon.'),
          h('span', { class: 'note' }, 'On whenever no event icon is.'),
          locked ? null : h('div', { class: 'icon-actions' },
            h('button', { class: 'button small', type: 'button', onclick: () => primaryPick.click(), 'aria-disabled': data.ready ? null : 'true' }, 'Upload a new primary'),
            h('button', { class: 'button small', type: 'button', 'aria-disabled': data.ready ? null : 'true', title: "Makes the icon the game has on Roblox right now the primary one (when you've changed it on Roblox yourself)", onclick: (event) => confirm('Make the icon the game has on Roblox right now its primary icon?') && act('primary', { fromRoblox: true }, event.currentTarget) }, 'Use the icon on Roblox now'),
            primaryPick))), pickPrimary, data.ready)),
    data.eventsError ? h('p', { class: 'note error', style: 'margin-top:10px' }, `Reading the events from Roblox failed: ${data.eventsError}`) : null));

  // --- Coming up ---
  parts.push(panel('Coming up',
    h('p', { class: 'card-sub' }, 'Every switch in the next 45 days, from the events on Roblox. Times are UTC (hover one for your own time). The collector checks every minute.'),
    data.steps.length
      ? h('ol', { class: 'icon-steps' }, data.steps.map((step) => h('li', {},
        picture(pictures.get(step.asset), 36, step.label),
        h('div', {}, h('strong', {}, step.label), h('div', { class: 'note', title: local(step.at) }, `${when(step.at)}, ${fromNow(step.at)}`)))))
      : h('p', { class: 'note' }, data.icons.length ? 'No switch in the next 45 days: no event on Roblox matches the icons, or they wait for Roblox to approve them.' : 'Nothing scheduled.')));

  // --- The icons ---
  const allEvents = [...data.events, ...(data.past || [])];
  const iconCard = (icon) => {
    const next = icon.replacement;
    return dropZone(h('div', { class: `icon-card${draft.editing === icon.id ? ' editing' : ''}`, title: data.ready ? 'Drop an image here to upload it again for this icon' : null },
      picture(icon.preview, 64, icon.name),
      h('div', { class: 'icon-card-text' },
        h('strong', {}, icon.name),
        h('span', { class: 'note' }, `${timingText(icon.hours)} ${targetText(icon.target, allEvents)}${stayText(icon)}`),
        badge(icon.moderation),
        next ? h('span', { class: 'icon-next' },
          picture(next.preview, 28, 'The new image'),
          h('span', { class: `note${next.moderation === 'Rejected' ? ' error' : ''}` }, next.moderation === 'Rejected'
            ? 'Roblox rejected the new image; the old one stays.'
            : 'New image: Roblox is reviewing it. The old one stays on until it’s approved.'),
          next.moderation === 'Rejected' && !locked ? h('button', { class: 'button small', type: 'button', onclick: (event) => act('edit', { id: icon.id, name: icon.name, hours: icon.hours, target: icon.target, dropReplacement: true }, event.currentTarget) }, 'Dismiss') : null) : null,
        h('span', { class: 'note' }, `Added by ${icon.by} ${timeAgo(icon.at)}${icon.edited ? `, edited by ${icon.edited.by} ${timeAgo(icon.edited.at)}` : ''}`)),
      locked ? null : h('div', { class: 'icon-card-actions' },
        h('button', { class: 'button small', type: 'button', 'aria-label': `Edit ${icon.name}`, 'aria-disabled': data.ready ? null : 'true', title: 'Change its settings or upload a new image for it', onclick: () => startEdit(icon, ctx) }, 'Edit'),
        h('button', { class: 'button small', type: 'button', 'aria-label': `Delete ${icon.name}`, title: 'Delete (the image stays on Roblox)', onclick: (event) => confirm(`Delete “${icon.name}”? If it's on the game now, the icon it should have goes back on.`) && act('delete', { id: icon.id }, event.currentTarget) }, 'Delete'))),
    (picked) => startEdit(icon, ctx, picked), data.ready);
  };
  parts.push(dropZone(panel(`Event icons (${data.icons.length})`,
    data.icons.length
      ? h('div', { class: 'icon-grid' }, [...data.icons].sort((a, b) => b.hours - a.hours).map(iconCard))
      : h('p', { class: 'note' }, locked ? 'No event icons yet.' : 'No event icons yet. Drop an image here to start one.')), (picked) => {
    if (draft.busy) return;
    if (draft.editing) Object.assign(draft, blank(draft.game)); // a file dropped beside the icons starts a new one
    loadDraft(picked, ctx, true);
  }, !locked));

  // --- Add one ---
  if (!locked) parts.push(addForm(data, base, ctx));

  // --- Roblox's events ---
  parts.push(panel('Events on Roblox',
    h('p', { class: 'card-sub' }, `From Creator Hub${data.eventsAt ? `, read ${timeAgo(data.eventsAt)}` : ''}. Make or change events on Roblox; they show here within 10 minutes.`,
      ' ', locked ? null : h('button', { class: 'button small', type: 'button', 'aria-disabled': data.ready ? null : 'true', onclick: (event) => act('refresh', {}, event.currentTarget) }, 'Read again now')),
    data.events.length
      ? h('div', { class: 'table-wrap' }, h('table', {},
        h('thead', {}, h('tr', {}, ['Event', 'Starts', 'Ends', 'Icons'].map((name) => h('th', {}, name)))),
        h('tbody', {}, data.events.map((event) => h('tr', {},
          h('td', {}, event.title, event.start <= data.at ? h('span', { class: 'status', style: 'margin-left:8px' }, h('span', { class: 'dot ok' }), 'live') : null),
          h('td', { title: local(event.start) }, `${when(event.start)}, ${fromNow(event.start)}`),
          h('td', { title: local(event.end) }, when(event.end)),
          h('td', {}, event.icons.length ? h('span', { class: 'icon-row' }, event.icons.map((id) => data.icons.find((icon) => icon.id === id)).filter(Boolean).map((icon) => picture(icon.preview, 24, `${icon.name}: ${timingText(icon.hours)} the event${stayText(icon)}`))) : h('span', { class: 'muted' }, 'none')))))))
      : h('p', { class: 'note' }, 'No upcoming events on Roblox.'),
    data.past?.length ? h('details', { class: 'icon-past' },
      h('summary', {}, `Past events (${data.past.length}, last 90 days)`),
      h('p', { class: 'note' }, 'Their names are in the “For” list, so an icon can be for every event with that name, like the next one you make.'),
      h('ul', { class: 'icon-history' }, data.past.map((event) => h('li', {}, h('span', {}, event.title), h('span', { class: 'note', title: local(event.start) }, `${when(event.start)}, ${timeAgo(event.end)}`))))) : null));

  // --- What was switched ---
  if (data.history.length) {
    parts.push(panel('Changes',
      h('ul', { class: 'icon-history' }, data.history.map((entry) => h('li', {},
        picture(pictures.get(entry.asset), 24, entry.label),
        h('span', {}, entry.ok ? entry.label : h('span', { class: 'error-text' }, `${entry.label} failed: ${entry.error}`)),
        h('span', { class: 'note', title: `${when(entry.at)} (${local(entry.at)})` }, timeAgo(entry.at)))))));
  }
  return parts;
}

// Days, hours and minutes (30 days at most) for one of the draft's times, draft[key] in minutes
function durationFields(key, empty, onChange) {
  const unit = (max) => h('select', { class: 'select', onchange: read },
    Array.from({ length: max + 1 }, (_, n) => h('option', { value: n }, n)));
  const days = unit(30);
  const hours = unit(23);
  const minutes = unit(59);
  const field = (label, select) => h('label', { class: 'field' }, h('span', { class: 'fact-label' }, label), select);
  const element = h('div', { class: 'icon-offset' }, field('Days', days), field('Hours', hours), field('Minutes', minutes));

  function read() {
    hours.disabled = minutes.disabled = days.value === '30';
    if (hours.disabled) hours.value = minutes.value = '0';
    draft[key] = Number(days.value) * DAY + Number(hours.value) * 60 + Number(minutes.value);
    days.setCustomValidity(draft[key] ? '' : empty);
    onChange?.();
  }
  // Shown with the draft's time, or hidden and left out of the form's check
  function show(visible) {
    element.hidden = !visible;
    days.disabled = !visible;
    if (!visible) return;
    days.value = String(Math.floor(draft[key] / DAY));
    hours.value = String(Math.floor(draft[key] % DAY / 60));
    minutes.value = String(draft[key] % 60);
    read();
  }
  return { element, show };
}

function timingPicker(data, target) {
  const before = h('button', { type: 'button', onclick: () => setMode(false) }, 'Before event');
  const during = h('button', { type: 'button', onclick: () => setMode(true) }, 'During event');
  const offset = h('select', { class: 'select', id: 'icon-offset', 'aria-label': 'Time before event' },
    presets.map((minutes) => h('option', { value: minutes }, `${durationText(minutes)} before`)),
    h('option', { value: 'custom' }, 'Custom time before…'));
  offset.value = draft.custom ? 'custom' : String(draft.minutes);
  const choice = (value, label) => h('label', {},
    h('input', { type: 'radio', name: 'icon-stay', value, checked: draft.stay === value, onchange: () => {
      draft.stay = value;
      setMode(true);
    } }), label);
  const stay = h('fieldset', { class: 'icon-stay' },
    h('legend', { class: 'fact-label' }, 'Hide icon'),
    choice('event', 'When the event ends'),
    choice('start', 'A set time after the event starts'),
    choice('end', 'A set time after the event ends'));
  const hint = h('p', { class: 'note', 'aria-live': 'polite' });
  const custom = durationFields('minutes', 'Choose at least 1 minute or select During event.');
  const stayTime = durationFields('stayMinutes', 'Choose at least 1 minute or select “When the event ends”.', describe);

  function describe() {
    if (!draft.during) {
      hint.textContent = 'Shows until the next countdown takes over or the event starts.';
      return;
    }
    const event = data.events.find((item) => `event:${item.id}` === target.value);
    const time = durationText(draft.stayMinutes);
    if (draft.stay !== 'event' && !time) {
      hint.textContent = 'Choose a duration of at least 1 minute.';
    } else if (event) {
      const off = draft.stay === 'event' ? event.end : event[draft.stay] + draft.stayMinutes * 60;
      hint.textContent = off <= data.at
        ? `This cutoff has already passed (${when(off)}). The icon won’t show for this event.`
        : `Shows from the event start until ${when(off)}.`;
    } else {
      hint.textContent = draft.stay === 'start' ? `Hides ${time} after the event starts, even if the event is still running.`
        : draft.stay === 'end' ? `Stays on for ${time} after the event ends.`
          : 'Shows from the start of the event until it ends.';
    }
  }
  function setMode(live) {
    draft.during = live;
    before.setAttribute('aria-pressed', String(!live));
    during.setAttribute('aria-pressed', String(live));
    offset.hidden = live;
    custom.show(!live && draft.custom);
    stay.hidden = !live;
    stayTime.show(live && draft.stay !== 'event');
    describe();
  }
  offset.addEventListener('change', () => {
    draft.custom = offset.value === 'custom';
    if (!draft.custom) draft.minutes = Number(offset.value);
    setMode(false);
  });
  target.addEventListener('change', describe);
  setMode(draft.during);
  return h('div', { class: 'field' },
    h('span', { class: 'fact-label' }, 'Show icon'),
    h('div', { class: 'segmented icon-timing', role: 'group', 'aria-label': 'Show icon' }, before, during),
    offset, custom.element, stay, stayTime.element, hint);
}

function addForm(data, base, ctx) {
  const titles = data.titles || [];
  const editing = draft.editing ? data.icons.find((icon) => icon.id === draft.editing) : null;
  const options = [
    h('option', { value: 'all' }, 'Every event'),
    h('optgroup', { label: 'Coming up on Roblox' }, data.events.length
      ? data.events.map((event) => h('option', { value: `event:${event.id}` }, `Only “${event.title}”, ${when(event.start)}${event.start <= data.at ? ' (live now)' : ` (${fromNow(event.start)})`}`))
      : h('option', { disabled: true }, 'No events coming up on Roblox')),
    titles.length ? h('optgroup', { label: 'Every event with this name (later ones too)' }, titles.map((title) => h('option', { value: `title:${title}` }, `Every “${title}” event`))) : null,
  ].filter(Boolean);
  // An edited icon's own event when it's over: kept as it is unless another is picked
  if (editing?.target.kind === 'event' && !data.events.some((event) => event.id === editing.target.value)) {
    const gone = (data.past || []).find((event) => event.id === editing.target.value);
    options.push(h('option', { value: targetValue(editing.target) }, gone ? `Only “${gone.title}”, ${when(gone.start)} (over)` : 'Only the event it was made for (over)'));
  }
  const target = h('select', { class: 'select', id: 'icon-target', onchange: (event) => { draft.target = event.currentTarget.value; } }, options);
  target.value = [...target.options].some((option) => option.value === draft.target && !option.disabled) ? draft.target : 'all';
  draft.target = target.value;
  const name = h('input', { class: 'input', id: 'icon-name', maxlength: '60', placeholder: 'Frost Week teaser', value: draft.name, oninput: (event) => { draft.name = event.currentTarget.value; } });
  const status = h('p', { class: `note${draft.error ? ' error' : ''}`, role: 'status' }, draft.error || draft.done || (draft.busy ? (draft.image ? 'Uploading to Roblox…' : 'Saving…') : ''));
  const file = h('input', { type: 'file', accept: 'image/png,image/jpeg', hidden: true });
  const redraw = () => ctx.rerender();
  const shown = draft.preview || (editing ? draft.current : null);
  const show = h('button', { class: 'icon-drop', type: 'button', onclick: () => file.click() },
    shown ? picture(shown, 96, draft.preview ? 'The new image' : 'The current image') : h('span', { class: 'icon-drop-empty' }, 'Pick or drop an image'),
    h('span', { class: 'note' }, draft.preview
      ? `${editing ? 'New image, ' : ''}${draft.note}. Pick or drop another`
      : editing ? 'The current image. Pick or drop a new one to upload it again' : 'PNG or JPEG, square, 512×512 is best'));
  file.addEventListener('change', () => {
    const picked = file.files?.[0];
    file.value = '';
    if (picked) loadDraft(picked, ctx);
  });
  const submit = h('button', { class: 'button primary', type: 'submit', 'aria-disabled': !data.ready || draft.busy ? 'true' : null },
    draft.busy ? (draft.image ? 'Uploading…' : 'Saving…') : editing ? (draft.image ? 'Upload the new image and save' : 'Save changes') : 'Upload to Roblox and schedule');
  const cancel = editing ? h('button', { class: 'button', type: 'button', 'aria-disabled': draft.busy ? 'true' : null, onclick: () => { if (!draft.busy) { Object.assign(draft, blank(draft.game)); redraw(); } } }, 'Cancel') : null;
  const keepOld = editing && draft.image ? h('button', { class: 'button', type: 'button', 'aria-disabled': draft.busy ? 'true' : null, onclick: () => { if (!draft.busy) { Object.assign(draft, { image: null, preview: null, note: '' }); redraw(); } } }, 'Keep the current image') : null;
  const form = h('form', {
    class: 'icon-form',
    onsubmit: async (event) => {
      event.preventDefault();
      if (draft.busy || !data.ready) return;
      if (!draft.image && !editing) {
        draft.error = 'Pick an image first.';
        return redraw();
      }
      const [kind, ...rest] = draft.target.split(':');
      const until = draft.during && draft.stay !== 'event' ? { from: draft.stay, seconds: draft.stayMinutes * 60 } : null;
      const settings = { name: draft.name, hours: draft.during ? 0 : draft.minutes / 60, until, target: kind === 'all' ? { kind } : { kind, value: rest.join(':') } };
      const upload = draft.image ? { image: draft.image, preview: draft.preview } : {};
      const newImage = Boolean(draft.image);
      Object.assign(draft, { busy: true, error: '', done: '' });
      redraw();
      try {
        if (editing) {
          const saved = await ctx.post(`${base}/edit`, { id: editing.id, ...settings, ...upload });
          const after = saved?.icons?.find((icon) => icon.id === editing.id);
          Object.assign(draft, blank(draft.game), {
            done: !newImage ? `Saved “${settings.name || editing.name}”.`
              : after?.replacement ? 'Saved. Roblox reviews the new image first; the old one stays in use until it’s approved.'
                : 'Saved with the new image.',
          });
        } else {
          await ctx.post(`${base}/add`, { ...settings, ...upload });
          Object.assign(draft, { image: null, preview: null, note: '', name: '', busy: false, done: 'Uploaded. Roblox reviews new images first; the icon goes on at its time once it’s approved.' });
        }
      } catch (error) {
        Object.assign(draft, { busy: false, error: error.message });
      }
      redraw();
    },
  },
  show, file,
  h('div', { class: 'icon-fields' },
    h('label', { class: 'field' }, h('span', { class: 'fact-label' }, 'Name'), name),
    h('label', { class: 'field' }, h('span', { class: 'fact-label' }, 'For'), target),
    timingPicker(data, target),
    h('div', { class: 'icon-actions' }, submit, keepOld, cancel),
    status));
  if (editing) {
    return dropZone(panel(`Edit “${editing.name}”`,
      h('p', { class: 'card-sub' }, 'Change the schedule or drop a new image here. The current image stays in use until Roblox approves its replacement.'),
      form), (picked) => loadDraft(picked, ctx));
  }
  return dropZone(panel('Add an event icon',
    h('p', { class: 'card-sub' }, 'Add each image separately. Countdowns stop when the event starts. If there’s no active live icon, the primary icon returns.'),
    form), (picked) => loadDraft(picked, ctx));
}

// An image picked or dropped for a new event icon -> the form's draft
async function loadDraft(picked, ctx, scroll = false) {
  if (draft.busy) return;
  try {
    Object.assign(draft, await readImage(picked), { error: '', done: '' });
    if (!draft.name && !draft.editing) draft.name = picked.name.replace(/\.[a-z]+$/i, '').slice(0, 60);
  } catch (error) {
    Object.assign(draft, { image: null, preview: null, error: error.message, done: '' });
  }
  await ctx.rerender();
  if (scroll) document.querySelector('.icon-form')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

// An icon put in the form to edit, with a new image dropped on it or not
async function startEdit(icon, ctx, picked = null) {
  if (draft.busy) return;
  const minutes = Math.round(icon.hours * 60) || DAY;
  Object.assign(draft, blank(draft.game), {
    editing: icon.id, current: icon.preview, name: icon.name, target: targetValue(icon.target),
    during: icon.hours === 0, minutes, custom: !presets.includes(minutes),
    ...(icon.hours === 0 && icon.until ? { stay: icon.until.from, stayMinutes: Math.max(1, Math.round(icon.until.seconds / 60)) } : {}),
  });
  if (picked) return loadDraft(picked, ctx, true);
  await ctx.rerender();
  document.querySelector('.icon-form')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

// Keep a refresh from closing the time picker or interrupting an edit or upload.
export const iconsBusy = () => Boolean(draft && (draft.busy || draft.image || draft.editing || document.activeElement?.closest('.icon-form')));
