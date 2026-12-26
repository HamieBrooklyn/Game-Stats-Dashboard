// A small WebSocket server (RFC 6455) on the collector's own http server, for what has to arrive at once: chat, and
// everyone's cursors and changes on a planning board. Text messages only, one JSON object each. No packages: the Mac
// updates itself with git pull alone.
//
// A page on another site could open a socket here with the visitor's cookie (CORS doesn't cover sockets), so only the
// dashboard's own origins get in.

import crypto from 'node:crypto';

const MAGIC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MOST = 1024 * 1024; // bytes in one message
const BACKLOG = 8 * 1024 * 1024; // unsent bytes before a stuck connection is dropped
const BEAT = 25 * 1000; // a ping (Cloudflare closes a connection that's quiet for 100 s)

export function frame(opcode, payload) {
  const size = payload.length;
  const head = size < 126 ? Buffer.from([0x80 | opcode, size]) : size < 65536 ? Buffer.alloc(4) : Buffer.alloc(10);
  if (size >= 126) {
    head[0] = 0x80 | opcode;
    if (size < 65536) { head[1] = 126; head.writeUInt16BE(size, 2); }
    else { head[1] = 127; head.writeBigUInt64BE(BigInt(size), 2); }
  }
  return Buffer.concat([head, payload]);
}

// Bytes in, whole messages out: push(chunk) calls onFrame(opcode, payload) for each finished message or control frame.
// Throws a close code when the other side breaks the rules.
export function createReader(onFrame, most = MOST) {
  let buffer = Buffer.alloc(0), parts = [], held = 0, kind = 0;
  return (chunk) => {
    buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
    for (;;) {
      if (buffer.length < 2) return;
      const final = (buffer[0] & 0x80) !== 0, opcode = buffer[0] & 0x0f;
      if (buffer[0] & 0x70 || !(buffer[1] & 0x80)) throw 1002; // no extensions, and browsers always mask
      let size = buffer[1] & 0x7f, at = 2;
      if (size === 126) { if (buffer.length < 4) return; size = buffer.readUInt16BE(2); at = 4; }
      else if (size === 127) { if (buffer.length < 10) return; const big = buffer.readBigUInt64BE(2); if (big > BigInt(most)) throw 1009; size = Number(big); at = 10; }
      if (held + size > most) throw 1009;
      if (buffer.length < at + 4 + size) return;
      const mask = buffer.subarray(at, at + 4), payload = Buffer.from(buffer.subarray(at + 4, at + 4 + size));
      for (let index = 0; index < size; index++) payload[index] ^= mask[index & 3];
      buffer = buffer.subarray(at + 4 + size);
      if (opcode >= 8) { // control: close, ping, pong; never split up
        if (!final || size > 125) throw 1002;
        onFrame(opcode, payload);
        continue;
      }
      if (opcode === 0 ? !kind : kind) throw 1002;
      if (opcode) kind = opcode;
      parts.push(payload);
      held += size;
      if (!final) continue;
      const whole = Buffer.concat(parts), type = kind;
      parts = []; held = 0; kind = 0;
      onFrame(type, whole);
    }
  };
}

// onOpen(socket, request): socket.onMessage(object), socket.onClose() are the caller's to set; socket.send(object | JSON
// text), socket.close(code, reason)
export function attachSockets(server, { path, allowedOrigins, onOpen, log = () => {} }) {
  const open = new Set();
  server.on('upgrade', (request, stream, head) => {
    const refuse = (status) => stream.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    stream.on('error', () => stream.destroy());
    const key = request.headers['sec-websocket-key'];
    if (new URL(request.url, 'http://localhost').pathname !== path) return refuse('404 Not Found');
    if (!allowedOrigins.includes(request.headers.origin)) return refuse('403 Forbidden');
    if (request.method !== 'GET' || !/websocket/i.test(request.headers.upgrade || '') || !/^[A-Za-z0-9+/]{22}==$/.test(key || '') || request.headers['sec-websocket-version'] !== '13') return refuse('400 Bad Request');
    stream.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${crypto.createHash('sha1').update(key + MAGIC).digest('base64')}\r\n\r\n`);
    stream.setNoDelay(true);
    stream.setTimeout(0);

    let alive = true, closed = false;
    const socket = {
      onMessage: () => {}, onClose: () => {},
      send(message) {
        if (closed) return;
        if (stream.writableLength > BACKLOG) return end();
        stream.write(frame(1, Buffer.from(typeof message === 'string' ? message : JSON.stringify(message))));
      },
      close(code = 1000, reason = '') {
        if (closed) return;
        const body = Buffer.alloc(2 + Buffer.byteLength(reason));
        body.writeUInt16BE(code);
        body.write(reason, 2);
        stream.end(frame(8, body));
        end(false);
      },
    };
    function end(destroy = true) {
      if (closed) return;
      closed = true;
      clearInterval(beat);
      open.delete(socket);
      if (destroy) stream.destroy();
      else setTimeout(() => stream.destroy(), 2000).unref();
      socket.onClose();
    }
    const beat = setInterval(() => {
      if (!alive) return end();
      alive = false;
      stream.write(frame(9, Buffer.alloc(0)));
    }, BEAT);
    beat.unref();
    const read = createReader((opcode, payload) => {
      alive = true;
      if (closed) return;
      if (opcode === 8) return socket.close(1000);
      if (opcode === 9) return stream.write(frame(10, payload));
      if (opcode === 10) return;
      if (opcode !== 1) return socket.close(1003);
      let message;
      try {
        message = JSON.parse(payload.toString('utf8'));
      } catch {
        return socket.close(1007);
      }
      try {
        if (message && typeof message === 'object') socket.onMessage(message);
      } catch (error) {
        log(`a socket message failed: ${error.stack || error}`);
      }
    });
    const take = (chunk) => { try { read(chunk); } catch (code) { if (typeof code !== 'number') log(`a socket failed: ${code?.stack || code}`); socket.close(typeof code === 'number' ? code : 1011); } };
    stream.on('data', take);
    stream.on('close', () => end());
    stream.on('end', () => end());
    open.add(socket);
    onOpen(socket, request);
    if (head?.length) take(head);
  });
  return { count: () => open.size, closeAll() { for (const socket of [...open]) socket.close(1001, 'restarting'); } };
}
