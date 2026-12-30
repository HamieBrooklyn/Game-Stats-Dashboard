// Every change is a new version, so whoever has the dashboard or an app open gets an Update button for it (CLAUDE.md).
// This looks at what isn't on GitHub's main yet: run before a push, it fails when the number wasn't raised.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const VERSION = {
  site: ['site/assets/version.json', (text) => JSON.parse(text).version],
  app: ['app/Cargo.toml', (text) => /^version = "([\d.]+)"/m.exec(text)?.[1]],
  phone: ['phone/version.xcconfig', (text) => /^MARKETING_VERSION = ([\d.]+)/m.exec(text)?.[1]],
};
const PARTS = { // what a new version is needed for (tests, notes and the version itself aren't)
  site: /^(site\/|collector\/src\/)/,
  app: /^app\/(src\/|icons\/|build\.rs|Cargo\.|tauri\.conf)/,
  phone: /^phone\/(ios\/|android\/|page\.js|font\/)(?!Tests\/|app\/src\/(test|androidTest)\/)/,
};
export const needs = (files) => Object.keys(PARTS).filter((part) => files.some((file) => PARTS[part].test(file) && file !== VERSION.site[0] && !/_tests\.rs$|\.md$/.test(file)));
const higher = (a, b) => a.split('.').map(Number).reduce((so, part, index) => so || part - Number(b.split('.')[index]), 0) > 0;
const here = (part) => VERSION[part][1](fs.readFileSync(path.join(ROOT, VERSION[part][0]), 'utf8'));

test('one number for everything: the pages have the highest', () => {
  const { version, news } = JSON.parse(fs.readFileSync(path.join(ROOT, VERSION.site[0]), 'utf8'));
  for (const part of Object.keys(VERSION)) {
    assert.match(here(part) || '', /^\d+\.\d+\.\d+$/, part);
    assert.ok(!higher(here(part), version), `${part} is ${here(part)}, and ${VERSION.site[0]} only ${version}`);
  }
  assert.ok(news.length > 10 && news.length <= 140, 'news: one short sentence on what changed');
});

test('which changes need a new version', () => {
  assert.deepEqual(needs(['site/assets/app.js']), ['site']);
  assert.deepEqual(needs(['collector/src/earnings.js', 'app/src/update.rs']), ['site', 'app']);
  assert.deepEqual(needs(['phone/ios/Shared/Site.swift']), ['phone']);
  assert.deepEqual(needs(['README.md', 'app/README.md', 'app/e2e/run.mjs', 'app/src/server_tests.rs', 'collector/test/app.test.js', 'collector/games.json', 'site/assets/version.json', 'phone/ios/Tests/ServerTests.swift', 'phone/android/app/src/test/kotlin/A.kt']), []);
  assert.ok(higher('1.10.0', '1.9.9') && higher('2.0.0', '1.9.9') && !higher('1.2.0', '1.2.0') && !higher('1.2.9', '1.3.0'));
});

test('a change that is not on GitHub yet has its new version', (t) => {
  const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  let base, files;
  try {
    base = git('merge-base', 'origin/main', 'HEAD').trim();
    files = [...git('diff', '--name-only', base).split('\n'), ...git('ls-files', '--others', '--exclude-standard').split('\n')].filter(Boolean);
  } catch { return t.skip('no git here'); }
  const changed = needs(files);
  for (const part of changed) {
    let before;
    try { before = VERSION[part][1](git('show', `${base}:${VERSION[part][0]}`)); } catch { continue; } // (it's new)
    assert.ok(higher(here(part), before), `${part} changed: raise ${VERSION[part][0]} (still ${before}). See "Every change is a new version" in CLAUDE.md`);
    assert.equal(here(part), here('site'), `${VERSION[part][0]} has the same number as ${VERSION.site[0]}`);
  }
  if (changed.length) assert.ok(changed.includes('site') || here('site') !== JSON.parse(git('show', `${base}:${VERSION.site[0]}`)).version, `raise ${VERSION.site[0]} too`);
});
