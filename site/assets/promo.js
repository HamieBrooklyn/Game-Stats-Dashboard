// The Ads and Home pages' own widgets: each ad image (AdImages) and each Home thumbnail (HomeThumbs) as a card
// with its picture and numbers. Everything else on those pages is the usual Tiles, Line and Table.

import { format, h, timeAgo } from './format.js';
import { gameLabel } from './games.js';

function card(title, ...children) {
  return h('section', { class: 'card' }, title ? h('h3', { class: 'card-title' }, title) : null, ...children);
}

const fact = (label, value) => h('div', { class: 'fact' }, h('div', { class: 'fact-label' }, label), h('div', { class: 'fact-value' }, value));
const lower = (text) => (text ? String(text).toLowerCase().replace(/_/g, ' ') : null);

function image(url, alt) {
  if (!url) return h('div', { class: 'promo-image missing' }, 'No picture yet');
  return h('img', { class: 'promo-image', src: url, alt, loading: 'lazy', referrerpolicy: 'no-referrer',
    onerror: (event) => event.currentTarget.replaceWith(image(null, alt)) });
}

const VERDICT = {
  better: ['good', 'Clearly better'],
  worse: ['bad', 'Clearly worse'],
};

function share(value) {
  return h('div', { class: 'promo-share', title: `${format(value, 'pct')} of impressions` }, h('div', { style: `width:${Math.round((value || 0) * 100)}%` }));
}

const dollars = (value) => value > 0 && value < 0.01 ? (value < 0.0001 ? '<$0.0001' : `$${value.toFixed(4)}`) : format(value, 'usd');
const budgetText = (budget) => budget?.usd == null ? 'Budget unavailable' : `$${budget.usd.toFixed(2)} ${lower(budget.type) || 'budget'}`;
const dateText = (time) => new Date(time * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';

// Keep paused ads accessible across the page's automatic refresh.
const expanded = new Set();
function disclosure(key, label, children) {
  return h('details', { class: 'ad-more', open: expanded.has(key), ontoggle: (event) => {
    if (event.currentTarget.open) expanded.add(key);
    else expanded.delete(key);
  } }, h('summary', {}, label), ...children);
}

function statusButton(group, ad, changeStatus) {
  if (!changeStatus || !group.Editable || (ad && group.Status !== 'ACTIVE')) return null;
  const status = (ad || group).Status;
  if (!['ACTIVE', 'PAUSED'].includes(status)) return null;
  const resume = status === 'PAUSED';
  const action = resume ? 'Resume' : 'Pause';
  const label = `${action} ${ad ? 'ad' : 'campaign'}`;
  return h('button', { type: 'button', class: 'button', 'aria-label': `${label} ${ad?.Asset || ad?.Id || group.Campaign}`, onclick: () => {
    const cancel = h('button', { class: 'button', type: 'button', onclick: () => dialog.close() }, 'Cancel');
    const apply = h('button', { class: 'button primary', type: 'button' }, label);
    const message = h('p', { class: 'note error', role: 'alert', hidden: true });
    const dialog = h('dialog', { class: 'ad-confirm', 'aria-label': label },
      h('h2', {}, `${label}?`), h('strong', {}, group.GameName), h('p', {}, group.Campaign),
      ad ? image(ad.Image, `Ad ${ad.Asset || ad.Id}`) : null,
      ad ? h('p', { class: 'fact-label' }, `Ad ${ad.Id}`) : null,
      h('p', { class: 'note' }, resume
        ? `Delivery can spend money again under the existing campaign budget (${budgetText(group.Budget)}).`
        : ad ? 'Only this ad will pause. Other ads can keep spending the campaign budget.' : 'This stops delivery for every ad in this campaign.'),
      message, h('div', { class: 'ad-actions' }, cancel, apply));
    dialog.addEventListener('close', () => dialog.remove());
    dialog.addEventListener('cancel', (event) => { if (cancel.disabled) event.preventDefault(); });
    apply.onclick = async () => {
      apply.disabled = cancel.disabled = true;
      apply.textContent = 'Saving…';
      try {
        await changeStatus({ game: group.Game, campaign: group.Id, target: ad ? 'ad' : 'campaign', ad: ad?.Id,
          status: resume ? 'ACTIVE' : 'PAUSED', budget: group.Budget });
        dialog.close();
        const notice = h('div', { class: 'ad-result', role: 'status' },
          `${ad ? 'Ad' : 'Campaign'} ${resume ? 'enabled' : 'paused'} · ${group.Campaign}`);
        document.body.append(notice);
        setTimeout(() => notice.remove(), 4500);
      } catch (error) {
        message.textContent = error.message;
        message.hidden = false;
        apply.hidden = true;
        cancel.disabled = false;
        cancel.textContent = 'Close';
        cancel.focus();
      }
    };
    document.body.append(dialog);
    dialog.showModal();
  } }, label);
}

function deliveryText(group, ad) {
  if (group.Unknown) return 'Unverified';
  if (ad.Live) return 'Live';
  if (ad.Status !== 'ACTIVE') return lower(ad.Status);
  if (group.Status === 'PAUSED') return 'Campaign paused';
  if (ad.Review && ad.Review !== 'APPROVED') return lower(ad.Review);
  return ad.Delivery !== 'SERVING' ? lower(ad.Delivery) : 'Not serving';
}

function creative(group, ad, changeStatus) {
  const [tone, text] = VERDICT[ad.Verdict] || [];
  const status = deliveryText(group, ad);
  return h('div', { class: `promo-item ${ad.Verdict || ''}` },
    image(ad.Image, `Ad ${ad.Asset || ad.Id}`),
    h('div', { class: 'promo-body' },
      h('div', { class: 'promo-flags' },
        h('span', { class: ad.Live ? 'flag good' : 'flag' }, status || 'Unknown'),
        text ? h('span', { class: `flag ${tone}` }, text) : null),
      ad.Reported ? h('div', { class: 'promo-stats' },
        fact('Impressions', format(ad.Impressions, 'int')), fact('Clicks', format(ad.Clicks, 'int')),
        fact('Click rate', format(ad.ClickRate, 'pct')), fact('Click rate · 6h', format(ad.Last6, 'pct')),
        fact('Spend', dollars(ad.Spend)), fact('Cost per click', dollars(ad.CostPerClick)))
        : h('p', { class: 'note' }, 'No numbers reported in the last 24 hours.'),
      ad.Reported ? h('div', { class: 'fact-label' }, `${format(ad.Share, 'pct')} of campaign impressions`, share(ad.Share)) : null,
      h('div', { class: 'ad-head' }, h('span', { class: 'fact-label', title: ad.Id }, ad.Asset ? `Asset ${ad.Asset}` : `Ad ${ad.Id}`),
        statusButton(group, ad, changeStatus))));
}

function projection(group) {
  if (group.Delayed) return h('p', { class: 'note' }, 'Stats are delayed. Showing the last available numbers.');
  if (!group.Live) return null;
  const f = group.Forecast;
  if (!f) return h('p', { class: 'note' }, 'Forecast needs 100 impressions across at least two completed hours in the last six.');
  return h('p', { class: 'ad-forecast' },
    h('strong', {}, f.Seconds < 21600 ? 'Estimated until campaign ends' : 'Estimated next 6 hours'),
    ` · ${dollars(f.Spend)} spend · ${format(f.Impressions, 'int')} impressions · ${format(f.Clicks, 'int')} clicks`,
    h('span', { class: 'muted' }, ` if the pace of the last ${f.Hours} full hours holds.`));
}

function campaignGroup(group, ctx) {
  const live = group.Ads.filter((ad) => ad.Live);
  const rest = group.Ads.filter((ad) => !ad.Live);
  const grid = (ads) => h('div', { class: 'promo-grid' }, ads.map((ad) => creative(group, ad, ctx.changeAdStatus)));
  const delivery = group.Status === 'ACTIVE' ? group.Delivery : group.Status;
  const summary = [
    group.Unknown ? 'Delivery unverified' : group.Live ? `${group.Live} live` : delivery === 'SERVING' ? 'No ads serving' : lower(delivery),
    ...group.Reasons.filter((reason) => reason !== group.Status).map(lower), lower(group.Objective), budgetText(group.Budget),
    group.Start && `From ${dateText(group.Start)}`, group.End && `Until ${dateText(group.End)}`,
  ].filter(Boolean);
  return h('section', { class: 'ad-campaign', tabindex: '-1', 'aria-label': group.Campaign },
    h('div', { class: 'ad-head' },
      h('div', { class: 'ad-name' },
        ctx.allGames ? h('a', { href: `#/ads?game=${encodeURIComponent(group.Game)}` }, gameLabel({ id: group.Game, name: group.GameName }, 20)) : null,
        h('h4', {}, group.Campaign)),
      statusButton(group, null, ctx.changeAdStatus)),
    h('div', { class: 'note' }, summary.join(' · ')),
    group.Impressions ? h('div', { class: 'ad-totals' },
      `${format(group.Impressions, 'int')} impressions · ${format(group.Clicks, 'int')} clicks · ${format(group.ClickRate, 'pct')} click rate · ${dollars(group.Spend)} spent`) : null,
    projection(group),
    live.length ? grid(live) : null,
    rest.length ? disclosure(group.Id, `Other ads (${rest.length})`, [grid(rest)]) : null);
}

function adImages(widget, ctx = {}) {
  const groups = widget.Groups || [];
  const live = groups.filter((group) => group.Live);
  const rest = groups.filter((group) => !group.Live);
  const count = live.reduce((sum, group) => sum + group.Live, 0);
  const uncertain = widget.Stale || groups.some((group) => group.Unknown);
  const title = widget.Stale ? 'Ad delivery unverified' : `Live ads (${count})`;
  const sections = live.map((group) => campaignGroup(group, ctx));
  const gameCounts = new Map();
  for (const group of live) gameCounts.set(group.Game, (gameCounts.get(group.Game) || 0) + 1);
  const jump = live.length > 1 ? h('div', { class: 'ad-jump' }, live.map((group, i) =>
    h('button', { type: 'button', class: 'chip', title: group.Campaign, onclick: () => {
      sections[i].focus({ preventScroll: true });
      sections[i].scrollIntoView({ block: 'start' });
    } }, ctx.allGames && gameCounts.get(group.Game) === 1 ? gameLabel({ id: group.Game, name: group.GameName }) : group.Campaign, ` (${group.Live})`))) : null;
  return card([title, widget.Checked ? h('span', { class: 'meta' }, `Checked ${dateText(widget.Checked)}`) : null],
    h('p', { class: 'card-sub' }, 'Stats cover the last 24 hours unless marked. We flag higher or lower click rates when the campaign average falls outside the ad’s 90% confidence interval.'),
    uncertain ? h('p', { class: 'note error' }, 'Some delivery statuses could not be verified. Check Ads Manager for the latest status.') : null,
    !count && !uncertain ? h('p', { class: 'note' }, 'No ads are serving right now.') : null,
    jump, h('div', { class: 'promo-groups' }, sections),
    rest.length ? disclosure('campaigns', `Paused, pending and recent campaigns (${rest.length})`, rest.map((group) => campaignGroup(group, ctx))) : null);
}

// Home thumbnails: each one's share of impressions and play-through over 7 days, against the game's
function homeThumbs(widget) {
  const items = widget.Items || [];
  const test = widget.Test;
  const sub = test
    ? `A thumbnail test with ${test.count} thumbnail${test.count === 1 ? '' : 's'} is on${test.since ? ` (since ${new Date(test.since * 1000).toISOString().slice(0, 10)}, ${timeAgo(test.since)})` : ''}: Roblox shows each kind of player the one that works best for them, so one that's lower overall can still win some players.`
    : 'No thumbnail test is on: Home shows the first thumbnail.';
  if (!items.length) return card(widget.Title, h('p', { class: 'card-sub' }, sub), h('p', { class: 'note' }, 'No thumbnail numbers yet.'));
  return card(widget.Title,
    h('p', { class: 'card-sub' }, `${sub} Play-through over Roblox's last 7 days of hours, against the game's ${format(widget.Rate7, 'pct')}; "clearly" means beyond a 90% interval.`),
    h('div', { class: 'promo-grid' }, items.map((item) => {
      const [tone, text] = VERDICT[item.Verdict] || [];
      return h('div', { class: `promo-item ${item.Verdict || ''}` },
        image(item.Image, `Thumbnail ${item.Asset}`),
        h('div', { class: 'promo-body' },
          h('div', { class: 'promo-flags' },
            text ? h('span', { class: `flag ${tone}` }, text) : null,
            item.InTest ? h('span', { class: 'flag' }, 'in the test') : null,
            item.Status === 'Removed' ? h('span', { class: 'flag' }, 'removed') : null,
            item.Moderation && item.Moderation !== 'Approved' ? h('span', { class: 'flag bad' }, lower(item.Moderation)) : null),
          h('div', { class: 'promo-stats' },
            fact('Play-through 7d', format(item.Rate7, 'pct')),
            fact('Share 24h', format(item.Share24, 'pct')),
            fact('Impressions 24h', format(item.Impressions24, 'int')),
            fact('Impressions 7d', format(item.Impressions7, 'int')),
            fact('Qualified plays 7d', format(item.Plays7, 'int'))),
          share(item.Share24)));
    })));
}

export const promoWidgets = { AdImages: adImages, HomeThumbs: homeThumbs };
