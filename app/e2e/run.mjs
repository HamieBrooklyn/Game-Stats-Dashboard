// The whole thing, for real: the demo collector, a stand-in for Roblox's sign-in, and the app itself in a window, driven
// by e2e/page.js. Needs a debug build (cargo build). Runs on a Mac and on Windows: node e2e/run.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url)), APP = path.dirname(HERE);
const DEMO = 8092, ROBLOX = 8098, FRONT = 8094;
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'game-stats-e2e-'));
const program = path.join(APP, 'target', 'debug', process.platform === 'win32' ? 'game-stats.exe' : 'game-stats');
const children = [];
const stop = (code) => {
  for (const child of children) child.kill();
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  process.exit(code);
};
setTimeout(() => { console.error('✖ it took too long'); stop(1); }, 90_000).unref();

// Roblox says yes at once, and it's always Sam (the demo knows them)
http.createServer((request, response) => {
  const url = new URL(request.url, 'http://x');
  if (url.pathname.endsWith('/authorize')) {
    const back = new URL(url.searchParams.get('redirect_uri'));
    back.search = new URLSearchParams({ code: 'c', state: url.searchParams.get('state') });
    response.writeHead(302, { Location: String(back) });
    return response.end();
  }
  response.writeHead(200, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(url.pathname.endsWith('/userinfo') ? { sub: '7', name: 'Sam', preferred_username: 'sam' } : { access_token: 'a', refresh_token: 'r' }));
}).listen(ROBLOX, '127.0.0.1');

// What's between the app and the collector: as slow as the real way there, and it can be cut
let cut = false;
const DELAY = 150; // ms
// A new version signed with somebody else's key. (A real one is update.mjs.)
const FORGED = 'dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVROVoxdmk1R3lZVFhBbjZpL0pCaWorUUJERzd5WStxamwxbjh6NGl5UHliWFBPS25ycXdoRnBSMzlJc1htV25RVG5DZnZQaGh4b0VUWGRGRml2QjZValRxMGR4dmRWZ1FBPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk4NjUyMTg5CWZpbGU6Zm9yZ2VkLmJpbgppcnZEME5JUUNHckgvWVhaUjhvZFQ0dW9sczg3UTRmYnFIWW5EMjh2Qk9yZWhzWWlYSE9sZyt2NXdxQkx2dXNrQ1VmdkZITDY4Ym9YK1RBbVhaL0pDdz09Cg==';
const forged = { version: '99.0.0', platforms: Object.fromEntries(['darwin-aarch64', 'darwin-x86_64', 'windows-x86_64'].map((name) => [name, { url: `http://127.0.0.1:${FRONT}/updates/file`, signature: FORGED }])) };
const front = http.createServer((request, response) => setTimeout(() => {
  if (request.url === '/updates/latest.json') return response.end(JSON.stringify(forged));
  if (request.url === '/updates/file') return response.end('not the app');
  if (cut) { response.writeHead(530, { 'Content-Type': 'text/html' }); return response.end('<html>tunnel error</html>'); }
  const ask = http.request({ host: '127.0.0.1', port: DEMO, path: request.url, method: request.method, headers: request.headers }, (answer) => { response.writeHead(answer.statusCode, answer.headers); answer.pipe(response); });
  ask.on('error', () => { response.writeHead(502); response.end(); });
  request.pipe(ask);
}, DELAY));
front.on('upgrade', (request, socket, head) => {
  const ask = http.request({ host: '127.0.0.1', port: DEMO, path: request.url, headers: request.headers });
  ask.on('upgrade', (answer, other) => {
    socket.write(`HTTP/1.1 101 Switching Protocols\r\n${Object.entries(answer.headers).map(([name, value]) => `${name}: ${value}`).join('\r\n')}\r\n\r\n`);
    socket.pipe(other).pipe(socket);
    for (const side of [socket, other]) side.on('error', () => { socket.destroy(); other.destroy(); });
  });
  ask.on('response', (answer) => { socket.end(`HTTP/1.1 ${answer.statusCode} no\r\n\r\n`); });
  ask.on('error', () => socket.destroy());
  ask.end(head);
});
front.listen(FRONT, '127.0.0.1');

const env = {
  ...process.env, DEMO_API_PORT: String(DEMO), PUBLIC_URL: `http://127.0.0.1:${FRONT}`, TRENDS: 'off',
  ROBLOX_OAUTH_CLIENT_ID: 'c', ROBLOX_OAUTH_CLIENT_SECRET: 's', ROBLOX_APIS_BASE: `http://127.0.0.1:${ROBLOX}`,
};
const demo = spawn(process.execPath, [path.join(APP, '../collector/scripts/demo.js')], { env, stdio: ['ignore', 'ignore', 'inherit'] });
children.push(demo);
for (;;) {
  const ready = await fetch(`http://127.0.0.1:${DEMO}/health`).then((answer) => answer.json()).catch(() => null);
  if (ready?.viewsBuiltAt) break;
  await new Promise((resolve) => setTimeout(resolve, 200));
}

// What's on the screen, for a person to look at (SHOTS: the folder)
const picture = () => {
  if (!process.env.SHOTS) return;
  fs.mkdirSync(process.env.SHOTS, { recursive: true });
  const file = path.join(process.env.SHOTS, `${process.platform}.png`);
  const windows = `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[Windows.Forms.Screen]::PrimaryScreen.Bounds; $p=New-Object Drawing.Bitmap $b.Width,$b.Height; [Drawing.Graphics]::FromImage($p).CopyFromScreen($b.Location,[Drawing.Point]::Empty,$b.Size); $p.Save('${file}')`;
  if (process.platform === 'win32') spawn('powershell', ['-NoProfile', '-Command', windows], { stdio: 'inherit' });
  else spawn('screencapture', ['-x', file], { stdio: 'inherit' });
};

// Starts the app and hands what its page says to `on`; done when it quits
let failed = false;
const counts = []; // what the menu bar or tray said
const run = (part, on = {}) => new Promise((resolve) => {
  const script = path.join(data, `${part}.js`);
  fs.writeFileSync(script, `window.PART = ${JSON.stringify(part)}; window.CI = ${Boolean(process.env.CI)};\n${fs.readFileSync(path.join(HERE, 'page.js'), 'utf8')}`);
  const app = spawn(program, [], { env: { ...env, GAME_STATS_URL: `http://127.0.0.1:${FRONT}`, GAME_STATS_DATA: path.join(data, 'app'), GAME_STATS_SCRIPT: script, ...(part === 'again' ? { GAME_STATS_UPDATES: `http://127.0.0.1:${FRONT}/updates/latest.json` } : {}), GAME_STATS_BROWSER: `${process.execPath}|${path.join(HERE, 'browser.mjs')}` }, stdio: ['ignore', 'pipe', 'inherit'] });
  children.push(app);
  let text = '';
  app.stdout.on('data', (chunk) => {
    text += chunk;
    const lines = text.split('\n');
    text = lines.pop();
    for (const line of lines) {
      if (line.startsWith('count: ')) counts.push(line.trim());
      if (!line.startsWith('page: ')) { console.log(`  ${part}: ${line}`); continue; }
      const { ok, what, more } = JSON.parse(line.slice(6));
      if (ok === false) failed = true;
      console.log(`${ok === false ? '✖' : ok ? '✔' : ' '} ${part}: ${what}${more === undefined ? '' : ` (${typeof more === 'string' ? more : JSON.stringify(more)})`}`);
      on[what]?.();
    }
  });
  app.on('exit', (code) => { if (code) failed = true; resolve(); });
});

await run('first');
await run('again', { picture });
cut = true;
await run('offline', { 'back online': () => { cut = false; } });
await run('out');
const left = fs.readdirSync(path.join(data, 'app')).filter((name) => name === 'session.json' || name === 'saved');
if (left.length) { failed = true; console.log(`✖ signed out, but still there: ${left}`); } else console.log('✔ signed out: nothing of theirs is left on disk');
const counted = counts.some((line) => /^count: [\d,]+ playing now, [1-9]\d* games$/.test(line)) && counts.some((line) => line.startsWith('count: Sign in'));
if (!counted) failed = true;
console.log(`${counted ? '✔' : '✖'} the menu bar or tray says who's playing, and to sign in`);
console.log(failed ? '✖ something is wrong' : '✔ all of it works');
stop(failed ? 1 : 0);
