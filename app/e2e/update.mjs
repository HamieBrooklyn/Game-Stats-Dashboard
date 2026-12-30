// The app updating itself, for real, on a Mac and on Windows: builds an old and a new version (signed with a key made for
// this), installs the old one, presses its Update button and looks at what's there after. Needs cargo-tauri.
//   node e2e/update.mjs
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP = path.dirname(path.dirname(fileURLToPath(import.meta.url))), WINDOWS = process.platform === 'win32';
const OLD = '1.0.1', NEW = '99.0.0', PORT = 8095;
// (its real place: an app isn't updated through a link, which a Mac's temporary folder is)
const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'game-stats-update-')));
const say = (ok, what) => { console.log(`${ok ? '✔' : '✖'} ${what}`); if (!ok) finish(1); };
let program = null;
function finish(code) {
  // (only ever the one this installed)
  if (program && WINDOWS) spawnSync('taskkill', ['/F', '/IM', 'game-stats.exe'], { stdio: 'ignore' });
  else if (program) spawnSync('pkill', ['-f', program], { stdio: 'ignore' });
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  process.exit(code);
}

const key = path.join(dir, 'key');
execFileSync('cargo', ['tauri', 'signer', 'generate', '--ci', '-p', 'test', '-w', key], { cwd: APP, stdio: 'ignore' });
const bundles = path.join(APP, 'target', 'debug', 'bundle', WINDOWS ? 'nsis' : 'macos');
function build(version, updater) {
  const config = path.join(dir, `${version}.json`);
  fs.writeFileSync(config, JSON.stringify({ version, bundle: { createUpdaterArtifacts: updater, windows: { nsis: { compression: 'none' } } }, plugins: { updater: { pubkey: fs.readFileSync(`${key}.pub`, 'utf8').trim() } } }));
  execFileSync('cargo', ['tauri', 'build', '--debug', '--bundles', WINDOWS ? 'nsis' : 'app', '--config', config, '--', '--locked'],
    { cwd: APP, stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, TAURI_SIGNING_PRIVATE_KEY: fs.readFileSync(key, 'utf8'), TAURI_SIGNING_PRIVATE_KEY_PASSWORD: 'test' } });
  const name = WINDOWS ? fs.readdirSync(bundles).find((file) => file.includes(`_${version}_`) && file.endsWith('-setup.exe')) : 'Game Stats.app';
  return path.join(bundles, name);
}
const made = build(NEW, true), file = WINDOWS ? made : `${made}.tar.gz`;
const update = fs.readFileSync(file), signature = fs.readFileSync(`${file}.sig`, 'utf8');
const old = build(OLD, false);

// Installed as a person has it
let version;
if (WINDOWS) {
  const home = path.join(process.env.LOCALAPPDATA, 'Game Stats');
  if (fs.existsSync(home)) { console.log(`✖ there's a real one in ${home}: this would replace it`); process.exit(1); }
  execFileSync(old, ['/S']);
  program = path.join(home, 'game-stats.exe');
  version = () => execFileSync('powershell', ['-NoProfile', '-Command', `(Get-Item '${program}').VersionInfo.ProductVersion`]).toString().trim();
} else {
  const home = path.join(dir, 'Game Stats.app');
  execFileSync('ditto', [old, home]);
  program = path.join(home, 'Contents/MacOS/game-stats');
  version = () => execFileSync('plutil', ['-extract', 'CFBundleShortVersionString', 'raw', path.join(home, 'Contents/Info.plist')]).toString().trim();
}
say(version().startsWith(OLD), `installed: ${version()}`);

http.createServer((request, response) => {
  if (request.url === '/file') return response.end(update);
  if (request.url !== '/latest.json') { response.writeHead(404); return response.end('{}'); }
  const got = { url: `http://127.0.0.1:${PORT}/file`, signature };
  response.end(JSON.stringify({ version: NEW, platforms: { 'darwin-aarch64': got, 'darwin-x86_64': got, 'windows-x86_64': got } }));
}).listen(PORT, '127.0.0.1');

const script = path.join(dir, 'press.js');
fs.writeFileSync(script, `(async () => {
  const app = window.STATS_APP;
  await app.call('log', 'running ' + app.version);
  if (app.version !== '${OLD}') return;
  for (let last = ''; ; await new Promise((resolve) => setTimeout(resolve, 20))) {
    const button = document.querySelector('.app-update:not([hidden])');
    if (!button || button.textContent === last) continue;
    if (!last) button.click();
    last = button.textContent;
    await app.call('log', last);
  }
})();`);
const log = path.join(dir, 'log');
const app = spawn(program, [], { env: { ...process.env, GAME_STATS_URL: `http://127.0.0.1:${PORT}`, GAME_STATS_DATA: path.join(dir, 'data'), GAME_STATS_UPDATES: `http://127.0.0.1:${PORT}/latest.json`, GAME_STATS_SCRIPT: script, GAME_STATS_LOG: log }, stdio: ['ignore', 'inherit', 'pipe'] });
let failed = false;
app.stderr.on('data', (chunk) => { process.stderr.write(chunk); failed ||= /new version:|update failed/.test(chunk); });
// (what the pages say, in a file: the new one isn't started by this)
const text = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '');

// The new one is in the old one's place, and running, without anybody starting it
const running = () => (WINDOWS ? execFileSync('tasklist', ['/FI', 'IMAGENAME eq game-stats.exe', '/FO', 'CSV', '/NH']).toString() : spawnSync('pgrep', ['-f', program]).stdout.toString())
  .match(WINDOWS ? /"game-stats\.exe","(\d+)"/gi : /\d+/g)?.map((line) => Number(/\d+(?="?$)/.exec(line)[0])) || [];
const until = async (test) => { for (let tries = 0; tries < 120 && !failed; tries++) { try { if (test()) return true; } catch {} await new Promise((resolve) => setTimeout(resolve, 500)); } return false; };
say(await until(() => version().startsWith(NEW)), `one press later it's ${NEW}`);
say(await until(() => running().some((id) => id !== app.pid) && !running().includes(app.pid)), 'the old one stopped and the new one started by itself');
// (Windows' installer starts it as the desktop does, without this test's settings: no log of it there)
const title = () => execFileSync('powershell', ['-NoProfile', '-Command', '(Get-Process game-stats).MainWindowTitle']).toString().trim();
say(await until(() => (WINDOWS ? title() === 'Game Stats' : text().includes(`running ${NEW}`))), 'and its window is up');
say(text().includes('Restarting'), `the button said: ${text().match(/(?<=page: ").*(?=")/g).join(', ')}`);
await new Promise((resolve) => setTimeout(resolve, 3000));
say(running().length === 1, 'and stays');
finish(0);
