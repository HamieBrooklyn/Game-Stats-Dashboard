// For trying the phone app without the real thing: the demo collector, a stand-in for Roblox's sign-in (always Sam) and
// what's between them and the phone, as slow as the real way there. node phone/e2e/serve.mjs (Node 24), then build the app
// with home = http://127.0.0.1:8094. An Android phone or emulator needs: adb reverse tcp:8094 tcp:8094 (and 8098).
// curl -X POST 127.0.0.1:8094/cut (and /mend) takes the connection away and gives it back.
import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEMO = 8092, ROBLOX = 8098, FRONT = 8094, DELAY = Number(process.env.DELAY || 150); // ms
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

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

let cut = false;
const front = http.createServer((request, response) => setTimeout(() => {
  if (request.method === 'POST' && ['/cut', '/mend'].includes(request.url)) { cut = request.url === '/cut'; return response.end(`cut: ${cut}\n`); }
  if (process.env.LOUD) console.log(`${cut ? 'cut ' : ''}${request.method} ${request.url}`);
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

const demo = spawn(process.execPath, [path.join(ROOT, 'collector/scripts/demo.js')], { stdio: ['ignore', 'ignore', 'inherit'], env: {
  ...process.env, DEMO_API_PORT: String(DEMO), PUBLIC_URL: `http://127.0.0.1:${FRONT}`, TRENDS: 'off',
  ROBLOX_OAUTH_CLIENT_ID: 'c', ROBLOX_OAUTH_CLIENT_SECRET: 's', ROBLOX_APIS_BASE: `http://127.0.0.1:${ROBLOX}`,
} });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { demo.kill(); process.exit(0); });
demo.on('exit', (code) => process.exit(code ?? 1));
for (;;) {
  const ready = await fetch(`http://127.0.0.1:${DEMO}/health`).then((answer) => answer.json()).catch(() => null);
  if (ready?.viewsBuiltAt) break;
  await new Promise((resolve) => setTimeout(resolve, 200));
}
console.log(`ready: http://127.0.0.1:${FRONT}`);
