// "What you earn", the first part of the Money page: the games' sales in the person's own currency, by day, week, month
// and year, what's likely next, and how Roblox pays it out. The sums are in earncalc.js, the numbers and Roblox's rates
// come from the collector (collector/src/earnings.js), and the settings are kept there for every device.

import { format, h } from './format.js';
import { gameLabel } from './games.js';
import { columnChart } from './charts.js';
import { figures } from './widgets.js';
import { panel, stackPanel, sortTable, notice } from './ui.js';
import { perDollar, moneyOf, periodSums, columnsOf, until, reaches, steadiness, steadyWord, soldIn, dayLabel, isoDay, dayOfIso } from './earncalc.js';

const FIRST = ['USD', 'EUR', 'SEK', 'DKK', 'NOK', 'GBP']; // at the top of the list of currencies
const DOCS = 'https://create.roblox.com/docs/production/monetization';
const kept = (name, start) => { try { return localStorage.getItem(name) || start; } catch { return start; } };
const keep = (name, value) => { try { localStorage.setItem(name, value); } catch {} };
const picked = { unit: kept('earnUnit', 'day'), ahead: 30, day: null, robux: 30000 }; // what the page is set to show
const tableSort = { key: 'month', descending: true };
const UNITS = { day: 'Day', week: 'Week', month: 'Month' };
if (!UNITS[picked.unit]) picked.unit = 'day';

const link = (href, text) => h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, text);
const nameOfCurrency = (code) => { try { return new Intl.DisplayNames(['en'], { type: 'currency' }).of(code); } catch { return code; } };

function moneyWords(currency) {
  const make = (options) => new Intl.NumberFormat('en-US', { style: 'currency', currency, currencyDisplay: 'narrowSymbol', ...options });
  const small = make({}), large = make({ maximumFractionDigits: 0, minimumFractionDigits: 0 }), short = make({ notation: 'compact', maximumFractionDigits: 1, minimumFractionDigits: 0 });
  return { full: (value) => (value !== 0 && Math.abs(value) < 100 ? small : large).format(value), rough: (value) => (value !== 0 && Math.abs(value) < 10 ? small : large).format(value), short: (value) => short.format(value) };
}

// data: /v1/earnings or a game's. settings: the person's. save(change) -> the settings as they are then. multi: every game.
export function earningsBlock({ data, settings, save, multi, title }) {
  const root = h('div', { class: 'earnings' });
  const DAY = 86400;

  async function change(what, from) {
    const label = from?.getAttribute('aria-label');
    try {
      settings = await save(what);
    } catch (error) {
      notice(error.message);
    }
    draw();
    if (label) [...root.querySelectorAll('[aria-label]')].find((node) => node.getAttribute('aria-label') === label)?.focus({ preventScroll: true });
  }

  function draw() {
    const now = Date.now() / 1000, today = Math.floor(now / DAY);
    // (a currency there's no rate for yet: dollars until there is)
    const known = perDollar(data.fx, settings.currency) !== null, currency = known ? settings.currency : 'USD';
    const terms = { rates: data.rates, settings, rate: perDollar(data.fx, currency) };
    const words = moneyWords(currency), money = (robux) => moneyOf(robux, terms).left;
    const say = (robux) => words.full(money(robux));

    const codes = [...new Set([...FIRST, ...Object.keys(data.fx?.perEuro || {}).sort()])].filter((code) => perDollar(data.fx, code) !== null || code === settings.currency);
    const bar = h('div', { class: 'page-bar' },
      h('div', {}, title, h('p', { class: 'note' }, known ? `What you earn, in ${nameOfCurrency(currency)}${currency === 'USD' ? '' : ` at ${terms.rate.toFixed(terms.rate < 10 ? 3 : 2)} to the dollar (European Central Bank, ${dayLabel(dayOfIso(data.fx.date))})`}. Days are UTC.` : `No exchange rate for ${settings.currency} yet, so these are dollars.`)),
      h('select', { class: 'select', 'aria-label': 'Currency', onchange: (event) => change({ currency: event.target.value, goal: null }, event.target) },
        codes.map((code) => h('option', { value: code, selected: code === settings.currency }, `${code}, ${nameOfCurrency(code)}`))));
    if (data.first === null) return root.replaceChildren(bar, panel(null, h('p', { class: 'note' }, 'Nothing sold yet. What you earn is here from the first sale on.')));

    root.replaceChildren(bar, periods(), chart(), steady(), ahead(), ...(multi ? [byGame()] : []), steps(), payout());

    // Today, this week, month and year
    function periods() {
      return figures([['day', 'Today', 'yesterday'], ['week', 'This week', 'last week'], ['month', 'This month', 'last month'], ['year', 'This year', 'last year']].map(([unit, label, before]) => {
        const period = periodSums(data, unit, today, now), last = soldIn(data, ...(({ from, to }) => [from, to])(periodSums(data, unit, period.from - 1, now)));
        return {
          label, value: say(period.sold), title: `${format(period.sold[0], 'robux')} spent by players${period.high ? `. In the end likely between ${say(period.low)} and ${say(period.high)}` : ''}`,
          foot: [period.coming ? h('span', {}, `about ${say([period.sold[0] + period.coming[0], period.sold[1] + period.coming[1]])} by the end`) : null, period.from > data.first ? h('span', {}, `${before} ${say(last)}`) : null].filter(Boolean),
        };
      }));
    }

    function chart() {
      const columns = columnsOf(data, picked.unit, now), half = (sold, coming) => money(sold.map((value, index) => value + coming[index]));
      const line = (name, value, kind = null) => h('div', { class: 'tooltip-row' }, kind ? h('span', { class: `col-key ${kind}` }) : null, name, h('span', { class: 'v' }, value));
      const items = columns.map((column) => {
        const value = money(column.sold), more = column.coming ? money(column.coming) : 0;
        return {
          label: column.label, value, more, now: column.now, low: column.low && money(column.low), high: column.high && money(column.high),
          tip: () => [
            h('div', { class: 'tooltip-title' }, column.title, column.now ? ' (in progress)' : ''),
            column.ahead ? null : line('Earned', words.full(value), 'is'),
            more ? line(column.now ? 'Expected in all' : 'Expected', words.full(half(column.sold, column.coming)), 'more') : null,
            column.high ? line('Likely between', `${words.full(money(column.low))} and ${words.full(money(column.high))}`) : null,
            column.ahead ? null : line('Players spent', format(column.sold[0], 'robux')),
          ].filter(Boolean),
        };
      });
      const picker = h('div', { class: 'segmented', role: 'group', 'aria-label': 'By' }, Object.entries(UNITS).map(([unit, name]) => h('button', {
        type: 'button', 'aria-pressed': String(unit === picked.unit), 'aria-label': `By ${unit}`,
        onclick: () => { picked.unit = unit; keep('earnUnit', unit); draw(); root.querySelector(`[aria-label="By ${unit}"]`)?.focus({ preventScroll: true }); },
      }, name)));
      const table = h('div', { class: 'table-wrap' }, h('table', {},
        h('thead', {}, h('tr', {}, [UNITS[picked.unit], 'Players spent', 'Earned', 'Expected in all'].map((name, index) => h('th', { class: index ? 'n' : '' }, name)))),
        h('tbody', {}, [...columns].reverse().map((column) => h('tr', {}, h('td', {}, column.title), h('td', { class: 'n' }, column.ahead ? '—' : format(column.sold[0], 'robux')), h('td', { class: 'n' }, column.ahead ? '—' : say(column.sold)),
          h('td', { class: 'n' }, column.high ? words.full(half(column.sold, column.coming)) : '—'))))));
      return stackPanel('How it develops', h('p', { class: 'card-sub' }, `${words.full(money(soldIn(data, data.first, today + 1)))} since the first sale on ${dayLabel(data.first, true)}.`),
        picker, h('div', {}, columnChart(items, { title: `What you earn by ${picked.unit}`, axis: words.short }),
          h('div', { class: 'legend' }, h('span', { class: 'legend-item' }, h('span', { class: 'col-key is' }), 'Earned'),
            data.next ? h('span', { class: 'legend-item' }, h('span', { class: 'col-key more' }), 'Expected') : null, data.next ? h('span', { class: 'legend-item' }, h('span', { class: 'col-key range' }), 'Likely range') : null),
          h('details', { class: 'data' }, h('summary', {}, 'Show data'), table)));
    }

    // The usual day, week, month and year, how far under and over it they go, and one score for it all
    function steady() {
      const found = steadiness(data);
      if (!found) return panel('How steady it is', h('p', { class: 'note' }, 'This needs two weeks of sales. It shows up here by itself.'));
      const NAMES = { day: 'A day', week: 'A week', month: 'A month', year: 'A year' };
      const edge = Math.min(8, 1.1 * Math.max(2, ...found.rows.flatMap((row) => [row.times, ...row.past.flatMap(({ times }) => [times, 1 / times])])));
      const place = (times) => `${50 + 50 * Math.max(-1, Math.min(1, Math.log(times) / Math.log(edge)))}%`;
      const scaled = (row, times) => words.rough(money(row.usual.map((value) => value * times)));
      const from = ({ unit, tries }) => (tries >= 10 ? `from the last ${tries} ${unit}s` : tries ? `an estimate, from ${tries} ${unit}${tries > 1 ? 's' : ''} so far` : unit === 'year' ? 'a guess: no whole year yet' : `an estimate: no second ${unit} yet`);
      const when = (period) => (period.to - period.from === 1 ? dayLabel(period.from) : `${dayLabel(period.from)} to ${dayLabel(period.to - 1)}`);
      const ticks = [[1 / 4, '¼'], [1 / 2, '½'], [1, 'usual'], [2, '2×'], [4, '4×']].filter(([times]) => times <= edge && 1 / times <= edge);
      const lines = (named) => ticks.map(([times, name]) => h('span', { class: `steady-line${times === 1 ? ' usual' : ''}`, style: `left: ${place(times)}` }, named ? name : null));
      const rows = found.rows.map((row) => h('div', { class: 'steady-row' },
        h('div', { class: 'steady-name' }, h('strong', {}, NAMES[row.unit]), h('span', {}, `about ${scaled(row, 1)}`), h('span', { class: 'note' }, from(row))),
        h('div', { class: 'steady-band', role: 'img', 'aria-label': `${NAMES[row.unit]} is usually between ${scaled(row, 1 / row.times)} and ${scaled(row, row.times)}` },
          lines(false),
          h('div', { class: `steady-range${row.tries < 10 ? ' guess' : ''}`, style: `left: ${place(1 / row.times)}; right: calc(100% - ${place(row.times)})` }),
          h('span', { class: 'steady-end', style: `right: calc(100% - ${place(1 / row.times)})` }, scaled(row, 1 / row.times)),
          h('span', { class: 'steady-end', style: `left: ${place(row.times)}` }, scaled(row, row.times)),
          row.past.map((period, index) => h('span', { class: `steady-dot${index === row.past.length - 1 ? ' last' : ''}`, style: `left: ${place(period.times)}`, title: `${when(period)}: ${say(period.sold)}` }))),
        h('div', { class: 'steady-score' }, h('strong', {}, String(row.score)), h('span', {}, steadyWord(row.score)))));
      const most = multi ? data.games.reduce((best, game) => (game.month[0] > best.month[0] ? game : best), data.games[0]) : null, part = most ? most.month[0] / data.games.reduce((sum, game) => sum + game.month[0], 0) : 0;
      const pace = found.week >= 1.25 ? `The last 7 days were ${found.week.toFixed(1)} times the usual: it's going up, so the prediction below starts higher.` : found.week <= 0.8 ? `The last 7 days were ${Math.round(found.week * 100)}% of the usual: it's going down, so the prediction below starts lower.` : 'The last 7 days were about the usual.';
      return stackPanel('How steady it is', h('p', { class: 'card-sub' }, 'The usual is the average of your last 30 days. The bars show where 8 out of 10 days, weeks, months and years would land around it.'),
        h('div', { class: 'steady-all' }, h('p', { class: 'expect-value' }, `${found.score} of 100`), h('p', {}, h('strong', {}, steadyWord(found.score)), h('span', { class: 'note' }, ' All four count the same. 100 is always the same amount, 50 is typically half or twice the usual.'))),
        h('div', { class: 'steady' },
          h('div', { class: 'steady-row names', 'aria-hidden': 'true' }, h('div', { class: 'steady-band' }, lines(true))),
          rows),
        h('div', { class: 'legend' }, h('span', { class: 'legend-item' }, h('span', { class: 'steady-key range' }), 'Usual range'), h('span', { class: 'legend-item' }, h('span', { class: 'steady-key range guess' }), 'Estimated range'),
          h('span', { class: 'legend-item' }, h('span', { class: 'steady-key dot' }), 'One that was'), h('span', { class: 'legend-item' }, h('span', { class: 'steady-key dot last' }), 'The latest')),
        h('ul', { class: 'earn-facts' }, h('li', {}, pace), part >= 0.5 && data.games.length > 1 ? h('li', {}, `${Math.round(part * 100)}% of the last 30 days came from ${most.name}. When that game goes up or down, so does nearly everything.`) : null),
        h('details', { class: 'data' }, h('summary', {}, 'Show data'), h('div', { class: 'table-wrap' }, h('table', {},
          h('thead', {}, h('tr', {}, ['Length', 'Usual', 'Low end', 'High end', 'Compared', 'Score'].map((name, index) => h('th', { class: index ? 'n' : '' }, name)))),
          h('tbody', {}, found.rows.map((row) => h('tr', {}, [NAMES[row.unit], scaled(row, 1), scaled(row, 1 / row.times), scaled(row, row.times), String(row.tries), `${row.score}, ${steadyWord(row.score).toLowerCase()}`].map((text, index) => h('td', { class: index ? 'n' : '' }, text)))))))));
    }

    // How much by a day, and by when an amount
    function ahead() {
      if (!data.next) return panel('What to expect', h('p', { class: 'note' }, 'A prediction needs a week of sales. It shows up here by itself.'));
      const last = data.today + data.next.robux.length - 1;
      const day = Math.min(last, Math.max(today, picked.day ?? today + picked.ahead)), { sum, low, high } = until(data, day, now);
      const chip = (days, name) => h('button', { type: 'button', 'aria-label': `In ${name}`, 'aria-pressed': String(day === today + days), onclick: () => { picked.day = null; picked.ahead = days; draw(); root.querySelector(`[aria-label="In ${name}"]`)?.focus({ preventScroll: true }); } }, name);
      const date = h('input', { class: 'input', type: 'date', 'aria-label': 'Until this day', min: isoDay(today), max: isoDay(last), value: isoDay(day), onchange: (event) => {
        const chosen = dayOfIso(event.target.value);
        if (chosen === null) return;
        picked.day = Math.min(last, Math.max(today, chosen));
        draw();
        root.querySelector('[aria-label="Until this day"]')?.focus({ preventScroll: true });
      } });
      const goal = h('input', { class: 'input', type: 'number', min: '1', step: 'any', inputmode: 'decimal', placeholder: 'Amount', 'aria-label': `Amount to reach, in ${currency}`, value: settings.goal, onchange: (event) => {
        const value = event.target.value === '' ? null : Number(event.target.value);
        change({ goal: value }, event.target);
      } });
      const when = settings.goal ? reaches(data, settings.goal, money, now) : null;
      const at = (value) => (value === null ? 'more than a year from now' : dayLabel(value, value > today + 300));
      return panel('What to expect', h('p', { class: 'card-sub' }, 'From how your games are selling now. A new update, an event or an ad changes it.'),
        h('div', { class: 'expect' },
          h('div', {}, h('h3', { class: 'sub-title' }, 'By a day'),
            h('div', { class: 'row' }, h('div', { class: 'segmented wraps', role: 'group', 'aria-label': 'How far ahead' }, chip(7, '7 days'), chip(30, '30 days'), chip(90, '90 days'), chip(365, '1 year')), date),
            h('p', { class: 'expect-value' }, `about ${say(sum)}`),
            h('p', { class: 'note' }, `more by the end of ${dayLabel(day, day > today + 300)}. Likely between ${say(low)} and ${say(high)}.`)),
          h('div', {}, h('h3', { class: 'sub-title' }, 'By an amount'),
            h('div', { class: 'row' }, goal, h('span', { class: 'muted' }, `${currency} more, from today`)),
            when ? [h('p', { class: 'expect-value' }, when.likely === null ? 'Over a year away' : `around ${at(when.likely)}`), h('p', { class: 'note' }, `At the early end ${at(when.early)}, at the late end ${at(when.late)}.`)]
              : h('p', { class: 'note' }, 'Fill in what you want to earn, and see about when you get there.'))),
        h('details', { class: 'data' }, h('summary', {}, 'How it predicts'), h('p', { class: 'note' }, `It starts from the last few days, moves towards the last four weeks over about a month, and knows which weekdays do better. The range is from trying the same on your past: it holds the real number about 8 times out of 10. ${data.next.spread[3].Tries >= 20 ? '' : 'There is little history over a month long yet, so far ahead is mostly a guess. '}Games usually fade without updates, and a hit can't be seen coming.`)));
    }

    function byGame() {
      const column = (key, name) => ({ key, name, value: (game) => (game[key] ? money(game[key]) : null), cell: (game) => (game[key] ? say(game[key]) : '—') });
      return stackPanel('By game', sortTable([{ key: 'name', name: 'Game', text: true, value: (game) => game.name, cell: (game) => h('a', { class: 'game-link', href: `#/money?game=${encodeURIComponent(game.id)}` }, gameLabel(game, 24)) },
        column('week', 'Last 7 days'), column('month', 'Last 30 days'), column('next', 'Next 30 days, expected'), column('all', 'Since its first sale')], data.games, tableSort));
    }

    // The last 30 days from what players spent to what's left, with the person's own numbers in it
    function steps() {
      const month = soldIn(data, today - 29, today + 1), sum = moneyOf(month, terms), us = month[0] > 0 ? month[1] / month[0] : 0;
      const field = (name, label, most) => h('label', { class: 'percent' }, h('input', { class: 'input', type: 'number', min: '0', max: String(most), step: 'any', inputmode: 'decimal', 'aria-label': label, value: String(settings[name]), onchange: (event) => change({ [name]: Number(event.target.value) }, event.target) }), '%');
      const row = (name, more, set, value, last = false) => h('tr', { class: last ? 'total' : '' }, h('td', {}, name, more ? h('div', { class: 'note' }, more) : null), h('td', { class: 'n' }, set), h('td', { class: 'n' }, value));
      const less = (value) => (value > 0 ? `−${words.full(value)}` : words.full(0));
      return stackPanel('From Robux to your money', h('p', { class: 'card-sub' }, 'The last 30 days, step by step. Set the percentages to yours: everything on this page follows.'),
        h('div', { class: 'table-wrap' }, h('table', { class: 'earn-steps' }, h('tbody', {},
          row('Players spent', data.usKnown ? `${Math.round(us * 100)}% of it in the US` : 'Your game doesn’t say how much of it in the US', null, format(month[0], 'robux')),
          row('Earned Robux', 'After Roblox’s cut', `${Math.round(data.rates.share * 100)}%`, format(sum.earned, 'robux')),
          row('Exchanged', `$${data.rates.devex} for each. US players who proved they’re 18+ pay you $${data.rates.adult}, in games that qualify for it: how much of your US sales is that?`, field('adult', 'US sales at the 18+ rate, percent', 100), words.full(sum.paid)),
          row('Your share', 'If you split it with others', field('share', 'Your share, percent', 100), words.full(sum.mine)),
          row('US tax', 'On US sales only, 0 to 30%', field('usTax', 'US tax, percent', 30), less(sum.usTax)),
          row('Tax at home', 'What you put aside for it', field('homeTax', 'Tax at home, percent', 100), less(sum.homeTax)),
          row('Yours', null, null, words.full(sum.left), true)))),
        h('p', { class: 'note' }, 'Only sales your games report are in here. Roblox’s Creator Rewards, refunds and what you spend on ads are not.'));
    }

    // DevEx or the Wallet, a converter, and what's different in the EU
    function payout() {
      const wallet = settings.pay === 'wallet', { least, hold } = data.rates;
      const perDay = data.next ? data.next.robux.slice(1, 29).reduce((a, b) => a + b, 0) / 28 * data.rates.share * (settings.share / 100) : 0;
      const days = perDay > 0 ? Math.ceil(least / perDay) : null;
      const choice = h('div', { class: 'segmented', role: 'group', 'aria-label': 'How you are paid' }, [['devex', 'Developer Exchange'], ['wallet', 'Roblox Wallet']].map(([id, name]) => h('button', { type: 'button', 'aria-label': name, 'aria-pressed': String(id === settings.pay), onclick: (event) => change({ pay: id }, event.currentTarget) }, name)));
      const about = wallet
        ? ['Every sale is paid out by itself, in dollars, on the first business day after its hold (30 days, some longer).',
          `Sales of the last ${hold} days would reach you over the next ${hold}: about ${say(soldIn(data, today - hold + 1, today + 1))}.`,
          'Only for people in the US who are 18 or older and paid as themselves, not as a company or a group. Roblox plans it for other countries in 2027, with your own currency as a choice.',
          'Once you open one, new sales are never paid in Robux. Robux you earned before still go through DevEx.']
        : [`Once a month at most, from ${least.toLocaleString('en-US')} Earned Robux: ${words.full(least * data.rates.devex * terms.rate)} before tax.${days ? ` At your pace that takes about ${days === 1 ? 'a day' : `${days.toLocaleString('en-US')} days`} of sales.` : ''}`,
          'You must be 13 or older and have your tax form in. A first cash out takes around 10 business days, later ones around 5.',
          'The US goes over to the Wallet in the middle of 2027. Elsewhere DevEx stays longer: Roblox gives each region its end date once the Wallet is there.'];
      const outs = h('div', { class: 'convert-out' });
      const convert = (robux) => {
        const show = (rate) => words.full(robux * rate * terms.rate);
        outs.replaceChildren(h('div', {}, h('strong', {}, show(data.rates.devex)), h('span', { class: 'note' }, `at $${data.rates.devex}, the normal rate`)), h('div', {}, h('strong', {}, show(data.rates.adult)), h('span', { class: 'note' }, `at $${data.rates.adult}, US players 18+`)));
      };
      const robuxIn = h('input', { class: 'input', type: 'number', min: '0', step: '1', inputmode: 'numeric', 'aria-label': 'Earned Robux', value: String(picked.robux), oninput: () => { picked.robux = Math.max(0, Number(robuxIn.value) || 0); moneyIn.value = (picked.robux * data.rates.devex * terms.rate).toFixed(2); convert(picked.robux); } });
      const moneyIn = h('input', { class: 'input', type: 'number', min: '0', step: 'any', inputmode: 'decimal', 'aria-label': `The same in ${currency}`, value: (picked.robux * data.rates.devex * terms.rate).toFixed(2), oninput: () => { picked.robux = Math.max(0, Math.round((Number(moneyIn.value) || 0) / (data.rates.devex * terms.rate))); robuxIn.value = String(picked.robux); convert(picked.robux); } });
      convert(picked.robux);
      return panel('Getting paid', h('p', { class: 'card-sub' }, `Both pay the same for a Robux. Rates checked ${dayLabel(dayOfIso(data.rates.checked), true)}.`),
        choice, h('ul', { class: 'earn-facts' }, about.map((text) => h('li', {}, text))),
        h('div', {}, h('h3', { class: 'sub-title' }, 'Convert'), h('div', { class: 'convert' }, h('label', { class: 'field' }, 'Earned Robux', robuxIn), h('span', { 'aria-hidden': 'true' }, '='), h('label', { class: 'field' }, currency, moneyIn), outs),
          h('p', { class: 'note' }, 'Before tax. The payment itself uses the payout company’s own exchange rate and may have a fee.')),
        h('details', { class: 'data', open: ['EUR', 'SEK', 'DKK', 'NOK'].includes(currency) || null }, h('summary', {}, 'In the EU, and elsewhere outside the US'), h('ul', { class: 'earn-facts' },
          h('li', {}, 'You’re paid through DevEx for now. The Wallet isn’t open in Europe yet.'),
          h('li', {}, 'The US can keep 0 to 30% of what comes from US players. How much depends on your country’s tax treaty with the US and on your W-8BEN form: put your own country’s tax number in it and claim the treaty. Without a valid form it can be 24% of everything. ', link(`${DOCS}/tax-information`, 'Roblox on tax forms')),
          h('li', {}, 'Tax at home comes on top, and this page doesn’t know your country’s rules: put your own percentage in above.'),
          h('li', {}, 'Roblox’s guides for creators say nothing about VAT. If you have a business, ask your tax office or an accountant.'))),
        h('p', { class: 'note' }, 'From Roblox: ', link(`${DOCS}/developer-exchange`, 'Developer Exchange'), ', ', link(`${DOCS}/18-plus-devex-rate`, 'the 18+ rate'), ', ', link(`${DOCS}/wallet`, 'Roblox Wallet'), '.'));
    }
  }
  draw();
  return root;
}
