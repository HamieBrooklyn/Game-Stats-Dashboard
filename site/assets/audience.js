// The Audience page (collector/src/ideal.js): the rings, from the ideal player in the middle out to everyone Home
// and the ads showed the game to, with a dot per player; each day's rings; and Roblox's engagement levels per
// source (Home, ads, friends, search), with their trend.

import { format, change, h } from './format.js';
import { lineChart } from './charts.js';

const NS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}, text) => {
  const element = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attrs)) if (value !== null && value !== undefined) element.setAttribute(key, value);
  if (text !== undefined) element.textContent = text;
  return element;
};

function card(title, ...children) {
  return h('section', { class: 'card' }, title ? h('h3', { class: 'card-title' }, title) : null, ...children);
}

const pct = (value) => (Number.isFinite(value) ? `${(value * 100).toFixed(value > 0 && value < 0.1 ? 1 : 0)}%` : '—');
const points = (value, before) => {
  if (!Number.isFinite(value) || !Number.isFinite(before)) return null;
  const diff = (value - before) * 100;
  if (Math.abs(diff) < 0.05) return { text: 'no change', tone: '' };
  return { text: `${diff > 0 ? '▲' : '▼'} ${Math.abs(diff).toFixed(1)} pts`, tone: diff > 0 ? 'good' : 'bad' };
};
const plural = (count, word) => `${format(count, 'int')} ${word}${count === 1 ? '' : 's'}`;

// A steady place for each player's dot: two numbers in [0, 1) from their user id
function hash(id) {
  let x = Number(id) % 2147483647 || 1;
  const next = () => {
    x = (x * 48271) % 2147483647;
    return (x - 1) / 2147483646;
  };
  next();
  return [next(), next()];
}

// --- The rings ---
const SIZE = 400, C = SIZE / 2;
const R = { ideal: 66, core: 122, casual: 164, reach: 190 };
const SIGN_ANGLE = { far: -90, spends: 0, long: 90, back: 180 }; // degrees, SVG's (0 = right, 90 = down)
const LABEL_GAP = 20; // degrees kept clear at the bottom, under the ring names
const rad = (degrees) => (degrees * Math.PI) / 180;

// Away from the ring names at the bottom (90°): an angle in that gap moves to its edge
function clearOfLabels(degrees) {
  let d = ((degrees % 360) + 360) % 360;
  if (Math.abs(d - 90) < LABEL_GAP) d = d < 90 ? 90 - LABEL_GAP : 90 + LABEL_GAP;
  return d;
}

function place(dot) {
  const [a, b] = hash(dot.Id);
  let angle, radius;
  if (dot.Ring === 'ideal') {
    angle = a * 360;
    radius = R.ideal * (0.5 + 0.42 * Math.sqrt(b));
  } else if (dot.Ring === 'core') {
    angle = clearOfLabels((SIGN_ANGLE[dot.Sign] ?? a * 360) + (a - 0.5) * 84);
    radius = R.ideal + 6 + b * (R.core - R.ideal - 12);
  } else {
    angle = clearOfLabels(a * 360);
    radius = R.core + 5 + b * (R.casual - R.core - 10);
  }
  return { x: C + radius * Math.cos(rad(angle)), y: C + radius * Math.sin(rad(angle)) };
}

const RING_TEXT = {
  ideal: ['Ideal', 'plays games like ours and does the most'],
  core: ['Core', 'does the most, or plays games like ours and does some'],
  casual: ['Casual', 'everyone else who played'],
};
const MATCH_TEXT = { strong: 'plays games like ours', some: 'plays one game like ours', none: 'no games like ours in their favorites', unknown: 'favorites not read yet' };

function dotTooltip(dot, widget) {
  const sign = (id) => widget.SignList.find((entry) => entry.id === id)?.label || id;
  const rows = [
    ['Ring', RING_TEXT[dot.Ring][0]],
    ['Taste', dot.Match === 'unknown' ? MATCH_TEXT.unknown : `${dot.Similar} ${widget.Genre?.l2 || 'same-subgenre'} game${dot.Similar === 1 ? '' : 's'} favorited`],
    ['Signs', dot.Signs.length ? dot.Signs.map(sign).join(', ') : 'none yet'],
    ['Played', `${format(dot.Minutes * 60, 'dur')} · ${plural(dot.Days, 'day')}`],
  ];
  if (dot.Robux) rows.push(['Spent', format(dot.Robux, 'robux')]);
  if (dot.GameName) rows.push(['Game', dot.GameName]);
  return [
    h('div', { class: 'tooltip-title' }, dot.Name || `Player ${dot.Id}`, dot.User && dot.User !== dot.Name ? ` @${dot.User}` : '', dot.Back === true ? ' · returning' : dot.Back === false ? ' · new' : ''),
    ...rows.map(([label, value]) => h('div', { class: 'tooltip-row' }, label, h('span', { class: 'v' }, value))),
    dot.Likes?.length ? h('div', { class: 'tooltip-title', style: 'margin:4px 0 0;white-space:normal;max-width:260px' }, `Likes ${dot.Likes.join(', ')}`) : null,
  ];
}

function ringsPicture(widget) {
  const wrap = h('div', { class: 'rings-chart' });
  const tooltip = h('div', { class: 'tooltip', hidden: true, role: 'status' });
  const total = widget.Total || 0;
  const counts = widget.Counts || {};
  const chart = svg('svg', { viewBox: `-34 -22 ${SIZE + 68} ${SIZE + 44}`, role: 'img', 'aria-label': `Rings: ${counts.ideal || 0} ideal, ${counts.core || 0} core, ${counts.casual || 0} casual players` });
  // Bands, outside in
  chart.append(
    svg('circle', { cx: C, cy: C, r: R.reach, class: 'ring-reach' }),
    svg('circle', { cx: C, cy: C, r: R.casual, class: 'ring-casual' }),
    svg('circle', { cx: C, cy: C, r: R.core, class: 'ring-core' }),
    svg('circle', { cx: C, cy: C, r: R.ideal, class: 'ring-ideal' }));
  // The core ring's four signs: quarter lines between them, names outside
  const lines = svg('g', { class: 'ring-dividers' });
  for (const degrees of [-45, 45, 135, 225]) {
    lines.append(svg('line', { x1: C + R.ideal * Math.cos(rad(degrees)), y1: C + R.ideal * Math.sin(rad(degrees)), x2: C + R.core * Math.cos(rad(degrees)), y2: C + R.core * Math.sin(rad(degrees)) }));
  }
  chart.append(lines);
  // The dots
  const placed = (widget.Dots || []).map((dot) => ({ dot, ...place(dot) }));
  const dots = svg('g', { class: 'ring-dots' });
  for (const { dot, x, y } of placed) {
    dots.append(svg('circle', { cx: x.toFixed(1), cy: y.toFixed(1), r: 3.6, class: `ring-dot ${dot.Back === true ? 'returning' : dot.Back === false ? 'new' : 'unknown'}` }));
  }
  chart.append(dots);
  // The words: the middle's count, each ring's name at the bottom, the signs outside
  const middle = svg('g', { class: 'ring-middle' });
  middle.append(
    svg('text', { x: C, y: C + 2, class: 'ring-big', 'text-anchor': 'middle' }, format(counts.ideal || 0, 'int')),
    svg('text', { x: C, y: C + 16, class: 'ring-small', 'text-anchor': 'middle' }, 'IDEAL'));
  chart.append(middle);
  const bottomLabel = (radiusInner, radiusOuter, text) => svg('text', { x: C, y: C + (radiusInner + radiusOuter) / 2 + 4, class: 'ring-name', 'text-anchor': 'middle' }, text);
  chart.append(
    bottomLabel(R.ideal, R.core, `Core · ${format(counts.core || 0, 'int')}`),
    bottomLabel(R.core, R.casual, `Casual · ${format(counts.casual || 0, 'int')}`),
    bottomLabel(R.casual, R.reach, `Reached · ${format((widget.Reach?.Home || 0) + (widget.Reach?.Ads || 0), 'big')} shown`));
  for (const sign of widget.SignList || []) {
    const angle = SIGN_ANGLE[sign.id];
    const distance = R.reach + 14;
    const x = C + distance * Math.cos(rad(angle)), y = C + distance * Math.sin(rad(angle));
    // Left and right run along the ring's sides, so they fit a phone
    const side = angle === 0 || angle === 180;
    const text = svg('text', {
      x: side ? x + (angle === 0 ? -4 : 4) : x, y: side ? y : y + (angle === -90 ? -2 : 12), class: 'ring-sign', 'text-anchor': 'middle',
      transform: side ? `rotate(${angle === 0 ? 90 : -90} ${x + (angle === 0 ? -4 : 4)} ${y})` : null,
    });
    text.append(svg('tspan', {}, sign.label), svg('tspan', { class: 'ring-sign-count', dx: 5 }, format(widget.SignsCommitted?.[sign.id] || 0, 'int')));
    chart.append(text);
  }
  // Hover: the nearest dot within reach (a bigger target than the dot)
  const focus = svg('circle', { r: 6, class: 'ring-focus', visibility: 'hidden' });
  chart.append(focus);
  const pointAt = (event) => {
    const box = chart.getBoundingClientRect();
    const scale = (SIZE + 68) / box.width;
    return { x: (event.clientX - box.left) * scale - 34, y: (event.clientY - box.top) * scale - 22, box };
  };
  const hide = () => {
    tooltip.hidden = true;
    focus.setAttribute('visibility', 'hidden');
  };
  chart.addEventListener('pointermove', (event) => {
    const { x, y, box } = pointAt(event);
    let best = null, bestDistance = 12 * 12;
    for (const entry of placed) {
      const distance = (entry.x - x) ** 2 + (entry.y - y) ** 2;
      if (distance < bestDistance) {
        best = entry;
        bestDistance = distance;
      }
    }
    if (!best) return hide();
    focus.setAttribute('cx', best.x);
    focus.setAttribute('cy', best.y);
    focus.setAttribute('visibility', 'visible');
    tooltip.replaceChildren(...dotTooltip(best.dot, widget));
    tooltip.hidden = false;
    const scale = box.width / (SIZE + 68);
    tooltip.style.left = `${Math.min(Math.max((best.x + 34) * scale, 110), box.width - 110)}px`;
    tooltip.style.top = `${(best.y + 22) * scale}px`;
  });
  chart.addEventListener('pointerleave', hide);
  wrap.append(chart, tooltip);
  if (!total) wrap.append(h('p', { class: 'note rings-empty' }, 'No players with a save read in the last 3 days yet.'));
  return wrap;
}

function ringsSide(widget) {
  const total = widget.Total || 0;
  const counts = widget.Counts || {};
  const yesterday = widget.Yesterday;
  const row = (id) => {
    const share = total ? counts[id] / total : null;
    const before = yesterday?.total ? yesterday[id] / yesterday.total : null;
    const delta = id === 'casual' ? null : points(share, before);
    return h('div', { class: 'ring-row' },
      h('span', { class: `ring-swatch ${id}` }),
      h('div', { class: 'ring-row-text' },
        h('div', {}, h('strong', {}, RING_TEXT[id][0]), ' ', h('span', { class: 'muted' }, RING_TEXT[id][1])),
        h('div', { class: 'ring-row-num' }, h('strong', {}, format(counts[id] || 0, 'int')), h('span', { class: 'muted' }, pct(share)),
          delta ? h('span', { class: `delta ${delta.tone}`, title: `Yesterday: ${pct(before)}` }, delta.text) : null)));
  };
  const reach = (widget.Reach?.Home || 0) + (widget.Reach?.Ads || 0);
  const match = widget.Match || {};
  const rules = widget.Rules || {};
  const known = total - (match.unknown || 0);
  const genre = widget.Genre ? `${widget.Genre.l1} → ${widget.Genre.l2} games` : "games in their game's own Roblox genre and subgenre";
  return h('div', { class: 'rings-side' },
    row('ideal'), row('core'), row('casual'),
    h('div', { class: 'ring-row' },
      h('span', { class: 'ring-swatch reach' }),
      h('div', { class: 'ring-row-text' },
        h('div', {}, h('strong', {}, 'Reached'), ' ', h('span', { class: 'muted' }, 'times Roblox showed the game, last 3 days')),
        h('div', { class: 'ring-row-num' }, h('strong', {}, format(reach, 'big')),
          h('span', { class: 'muted' }, `Home ${format(widget.Reach?.Home || 0, 'big')} · ads ${format(widget.Reach?.Ads || 0, 'big')}`)))),
    h('div', { class: 'facts rings-facts' },
      h('div', { class: 'fact' }, h('div', { class: 'fact-label' }, 'Play games like ours'), h('div', { class: 'fact-value' }, `${format(match.strong || 0, 'int')} · ${pct(known ? (match.strong || 0) / known : null)}`)),
      h('div', { class: 'fact' }, h('div', { class: 'fact-label' }, 'Do the most'), h('div', { class: 'fact-value' }, `${format(widget.DoingMost || 0, 'int')} · ${pct(total ? widget.DoingMost / total : null)}`)),
      h('div', { class: 'fact' }, h('div', { class: 'fact-label' }, 'Players'), h('div', { class: 'fact-value' }, format(total, 'int')))),
    h('div', { class: 'legend' },
      h('span', { class: 'legend-item' }, h('span', { class: 'kind-dot returning' }), 'returning'),
      h('span', { class: 'legend-item' }, h('span', { class: 'kind-dot new' }), 'new'),
      h('span', { class: 'legend-item' }, h('span', { class: 'kind-dot unknown' }), 'not known')),
    h('p', { class: 'note' },
      `Plays games like ours: ${rules.SimilarStrong}+ of their Roblox favorites are ${genre} (${format(match.unknown || 0, 'int')} players' favorites aren't read yet: they're read after 3 minutes in the game). `,
      `Does the most: ${rules.DoingMost}+ of the four signs round the ring: comes back (played on ${rules.BackDays}+ days), plays long (${Math.round((rules.LongPlay || 0) / 60)}+ minutes in all), goes far (${widget.FarSteps ? `${widget.FarSteps}+ funnel steps, ` : ''}as far as the top quarter of players) and spends (any Robux). `,
      'Ideal is both; core is one of them, or a game like ours and one sign. The number by each sign counts the core and ideal players who show it.'),
    h('p', { class: 'note' },
      `Every player seen in the last 3 days whose save was read${widget.Unread ? ` (${format(widget.Unread, 'int')} more were seen before their save was read)` : ''}. `,
      widget.Sampled ? `The picture has ${format((widget.Dots || []).length, 'int')} of them (the newest of each ring, in proportion); the numbers count everyone.` : 'A dot is a player: point at one for who it is.'));
}

function ringsWidget(widget) {
  if (!widget.Ready) return card(widget.Title, h('p', { class: 'note' }, 'The rings are worked out a minute after the collector starts, from the players of the Live page.'));
  return card(widget.Title,
    h('p', { class: 'card-sub' }, `The ideal player plays games like ours and is willing to do the most in ours. Each player of the last 3 days sits as close to the middle as they are to that${widget.PerGame ? ', each measured against their own game' : ''}.`),
    h('div', { class: 'rings' }, ringsPicture(widget), ringsSide(widget)));
}

function ringTrendWidget(widget) {
  const labels = widget.Labels || [];
  if (labels.length < 2) {
    return card(widget.Title, h('p', { class: 'note' }, `One point a day: the rings are saved each day from ${labels[0] || 'today'} on, so the trend shows from tomorrow. More players in the middle = closer to the ideal player.`));
  }
  const colors = { ideal: 'var(--primary)', core: 'var(--ring-core-line)' };
  const series = widget.Series.map((entry) => ({ name: entry.Name, values: entry.Values, color: colors[entry.Key] }));
  return card(widget.Title,
    h('p', { class: 'card-sub' }, 'Share of each day\'s players (the 3 days up to it) who are ideal, and core or ideal. Up = more of the players are the ones we want.'),
    lineChart(series, { labels, format: 'pct', title: widget.Title }));
}

// --- Where they come from (Roblox's levels) ---
let sourceWindow = 7;
const SOURCE_COLOR = { home: 'var(--src-home)', ads: 'var(--src-ads)', friends: 'var(--src-friends)', search: 'var(--src-search)', other: 'var(--src-other)', all: 'var(--foreground)' };

function sourcesWidget(widget) {
  const root = h('section', { class: 'card' });
  const draw = () => {
    const data = widget.Windows?.[sourceWindow];
    const rows = data?.Rows || [];
    const through = widget.Through !== null ? new Date((widget.Through + 1) * 86400 * 1000 - 1).toISOString().slice(0, 10) : null;
    const toggle = h('div', { class: 'segmented', role: 'group', 'aria-label': 'Days' },
      [7, 30].map((days) => h('button', { type: 'button', 'aria-pressed': String(sourceWindow === days), onclick: () => { sourceWindow = days; draw(); } }, `${days} days`)));
    const head = [
      h('h3', { class: 'card-title' }, widget.Title, h('span', { class: 'meta' }, "Roblox's engagement levels")),
      h('p', { class: 'card-sub' },
        "Roblox doesn't say which player came from Home or an ad, so here are Roblox's own engagement levels for each place players first came from: ",
        h('strong', {}, 'engaged'), ' = Roblox\'s Medium or High, ', h('strong', {}, 'highly engaged'),
        ` = High (Roblox's "highly engaged players", the 250 goal). Unique players over Roblox's latest ${sourceWindow} days${through ? ` (to ${through}; Roblox's days come 1–2 days late)` : ''}, against the ${sourceWindow} before.`),
      toggle,
    ];
    if (!widget.Ready || !rows.length) return root.replaceChildren(...head, h('p', { class: 'note' }, 'Roblox\'s numbers by source come a minute after the collector starts (they need the key\'s universe.analytics:read).'));
    const top = Math.max(0.01, ...rows.map((row) => row.Share || 0), ...rows.map((row) => row.PrevShare || 0));
    const table = h('table', { class: 'table sources-table' },
      h('thead', {}, h('tr', {},
        h('th', {}, 'First came from'), h('th', { class: 'n' }, 'Players'), h('th', {}, 'Engaged'), h('th', { class: 'n' }, 'Highly engaged'),
        h('th', { class: 'n' }, 'Shown'), h('th', { class: 'n' }, 'Cost per engaged'))),
      h('tbody', {}, rows.map((row) => {
        const delta = points(row.Share, row.PrevShare);
        return h('tr', {},
          h('td', {}, h('span', { class: 'src-swatch', style: `background:${SOURCE_COLOR[row.Source]}` }), row.Label),
          h('td', { class: 'n' }, format(row.Players, 'int'), h('div', { class: 'muted small' }, (() => {
            const c = change(row.Players, row.PrevPlayers, 'up');
            return c ? c.text : '';
          })())),
          h('td', { class: 'src-share' },
            h('div', { class: 'src-bar', title: `Before: ${pct(row.PrevShare)}` },
              h('div', { class: 'src-fill', style: `width:${((row.Share || 0) / top) * 100}%;background:${SOURCE_COLOR[row.Source]}` }),
              Number.isFinite(row.PrevShare) ? h('div', { class: 'src-prev', style: `left:${(row.PrevShare / top) * 100}%` }) : null),
            h('span', { class: 'src-num' }, h('strong', {}, pct(row.Share)), ' ', h('span', { class: 'muted' }, format(row.Engaged, 'int')),
              delta ? h('span', { class: `delta ${delta.tone}` }, delta.text) : null)),
          h('td', { class: 'n' }, format(row.High, 'int'), h('div', { class: 'muted small' }, row.HighPer1000 !== null ? `${row.HighPer1000.toFixed(1)} per 1K` : '')),
          h('td', { class: 'n' }, row.Shown !== null ? format(row.Shown, 'big') : '—'),
          h('td', { class: 'n' }, row.CostPerEngaged !== null ? format(row.CostPerEngaged, 'usd') : '—',
            row.Spend ? h('div', { class: 'muted small' }, `${format(row.Spend, 'usd')} spent`) : null));
      })));
    root.replaceChildren(...head, h('div', { class: 'table-wrap' }, table),
      h('p', { class: 'note' }, `Every source: ${pct(data.All.Share)} engaged, ${format(data.All.High, 'int')} highly engaged of ${format(data.All.Players, 'int')} players. The bar's tick is the ${sourceWindow} days before. Shown is impressions on Home or of the ads over the same days; cost per engaged is the ads' spend over them ÷ engaged players who first came from an ad. Roblox counts a player once per game, so across games someone can count twice.`));
  };
  draw();
  return root;
}

function sourceTrendWidget(widget) {
  const series = widget.Series.map((entry) => ({ name: entry.Name, values: entry.Values, color: SOURCE_COLOR[entry.Source], dashed: entry.Source === 'all' }));
  return card(widget.Title,
    h('p', { class: 'card-sub' }, 'Of each source\'s players over the 7 days up to each day, the share Roblox counts as engaged. Up = that source is bringing players closer to the ones we want. A source with under 20 players in a week is left blank.'),
    lineChart(series, { labels: widget.Labels, format: 'pct', title: widget.Title }));
}

export const audienceWidgets = { Rings: ringsWidget, RingTrend: ringTrendWidget, Sources: sourcesWidget, SourceTrend: sourceTrendWidget };
