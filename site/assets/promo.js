// The Ads and Home pages' own widgets: each ad image (AdImages) and each Home thumbnail (HomeThumbs) as a card
// with its picture and numbers. Everything else on those pages is the usual Tiles, Line and Table.

import { format, h, timeAgo } from './format.js';

function card(title, ...children) {
  return h('section', { class: 'card' }, title ? h('h3', { class: 'card-title' }, title) : null, ...children);
}

const fact = (label, value) => h('div', { class: 'fact' }, h('div', { class: 'fact-label' }, label), h('div', { class: 'fact-value' }, value));
const lower = (text) => (text ? String(text).toLowerCase().replace(/_/g, ' ') : null);

function image(url, alt) {
  if (!url) return h('div', { class: 'promo-image missing' }, 'No picture yet');
  return h('img', { class: 'promo-image', src: url, alt, loading: 'lazy', referrerpolicy: 'no-referrer' });
}

const VERDICT = {
  better: ['good', 'Clearly better'],
  worse: ['bad', 'Clearly worse'],
};

function share(value) {
  return h('div', { class: 'promo-share', title: `${format(value, 'pct')} of impressions` }, h('div', { style: `width:${Math.round((value || 0) * 100)}%` }));
}

// Ad images, per campaign: click rate over the last 24 hours against the campaign's
function adImages(widget) {
  const groups = widget.Groups || [];
  if (!groups.length) return card(widget.Title, h('p', { class: 'note' }, 'No ad has run in the last 24 hours.'));
  return card(widget.Title,
    h('p', { class: 'card-sub' }, 'Each ad image\'s click rate over the last 24 hours, against its campaign\'s. "Clearly" means beyond a 90% interval, so a few lucky clicks don\'t count. Roblox gives more impressions to the images that do well, so the share moves too.'),
    h('div', { class: 'promo-groups' }, groups.map((group) => h('div', {},
      h('div', { class: 'promo-group-title' }, group.Campaign,
        h('span', { class: 'muted' }, `${format(group.ClickRate, 'pct')} click rate · ${format(group.Impressions, 'int')} impressions`)),
      h('div', { class: 'promo-grid' }, group.Ads.map((ad) => {
        const [tone, text] = VERDICT[ad.Verdict] || [];
        return h('div', { class: `promo-item ${ad.Verdict || ''}` },
          image(ad.Image, `Ad image ${ad.Asset || ''}`),
          h('div', { class: 'promo-body' },
            h('div', { class: 'promo-flags' },
              text ? h('span', { class: `flag ${tone}` }, text) : null,
              ad.Status && ad.Status !== 'ACTIVE' ? h('span', { class: 'flag' }, lower(ad.Status)) : null,
              ad.Review && ad.Review !== 'APPROVED' ? h('span', { class: 'flag bad' }, lower(ad.Review)) : null,
              ad.Delivery && ad.Delivery !== 'SERVING' && ad.Status === 'ACTIVE' ? h('span', { class: 'flag' }, lower(ad.Delivery)) : null),
            h('div', { class: 'promo-stats' },
              fact('Click rate', format(ad.ClickRate, 'pct')),
              fact('Last 6 h', format(ad.Last6, 'pct')),
              fact('Impressions', format(ad.Impressions, 'int')),
              fact('Clicks', format(ad.Clicks, 'int')),
              fact('Cost per click', format(ad.CostPerClick, 'usd')),
              fact('Share', format(ad.Share, 'pct'))),
            share(ad.Share)));
      }))))));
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
