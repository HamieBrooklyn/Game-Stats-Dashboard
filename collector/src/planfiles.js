// Pictures and videos put on boards and in chats: kept as files in data/plan-files under a random name, with what they
// really are read from their first bytes (never from what the browser says). Only somebody who can see a board or a room
// the file is in gets it.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';

export const MOST = 95 * 1024 * 1024; // Cloudflare takes 100 MB at most
const EACH = 1024 * 1024 * 1024; // per person, the owner aside
const ROOM = 5 * 1024 * 1024 * 1024; // always left on the disk

export function typeOf(head) {
  const ascii = (from, to) => head.subarray(from, to).toString('latin1');
  if (head.length < 12) return null;
  if (head.readUInt32BE(0) === 0x89504e47) return 'image/png';
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg';
  if (ascii(0, 4) === 'GIF8') return 'image/gif';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  if (head.readUInt32BE(0) === 0x1a45dfa3) return 'video/webm';
  if (ascii(4, 8) === 'ftyp') {
    const brand = ascii(8, 12);
    if (/^avi[fs]$/.test(brand)) return 'image/avif';
    if (/^(hei|hev|mif)/.test(brand)) return null; // iPhone photos: browsers don't show them
    return brand === 'qt  ' ? 'video/quicktime' : 'video/mp4';
  }
  return null;
}

export function createFiles({ dir, store, now = () => Math.floor(Date.now() / 1000) }) {
  fs.mkdirSync(dir, { recursive: true });
  const place = (id) => path.join(dir, id);

  // Takes an upload's bytes; answers { id, kind, type, size, name } or throws what to say
  async function save(stream, { person, owner, name, scope }) {
    const disk = fs.statfsSync(dir);
    if (disk.bavail * disk.bsize < ROOM) throw new Error("The Mac's disk is nearly full, so nothing can be uploaded.");
    const used = store.one('SELECT COALESCE(SUM(size), 0) AS size FROM files WHERE person = ?', person).size;
    const most = owner ? MOST : Math.min(MOST, EACH - used);
    if (most <= 0) throw new Error("You've used your 1 GB of uploads. Delete some from your boards first.");
    const id = crypto.randomBytes(16).toString('base64url');
    const making = `${place(id)}.part`;
    let size = 0, head = Buffer.alloc(0);
    try {
      await pipeline(stream, new Transform({ transform(chunk, _, next) {
        size += chunk.length;
        if (head.length < 16) {
          head = Buffer.concat([head, chunk.subarray(0, 16)]);
          if (head.length >= 12 && !typeOf(head)) return next(Object.assign(new Error('Only pictures (PNG, JPEG, GIF, WebP) and videos (MP4, MOV, WebM) can be added.'), { plain: true }));
        }
        next(size > most ? Object.assign(new Error('That file is too big. 95 MB is the most.'), { plain: true }) : null, chunk);
      } }), fs.createWriteStream(making, { flags: 'wx', mode: 0o600 }));
      const type = typeOf(head);
      if (!type) throw Object.assign(new Error('Only pictures (PNG, JPEG, GIF, WebP) and videos (MP4, MOV, WebM) can be added.'), { plain: true });
      fs.renameSync(making, place(id));
      const title = String(name || '').replace(/[\u0000-\u001f]/g, '').slice(0, 150) || 'Untitled';
      store.run('INSERT INTO files (id, person, name, type, size, at) VALUES (?, ?, ?, ?, ?, ?)', id, person, title, type, size, now());
      store.run('INSERT INTO file_scopes (file, scope) VALUES (?, ?)', id, scope);
      return { id, kind: type.startsWith('video/') ? 'video' : 'image', type, size, name: title };
    } catch (error) {
      fs.rmSync(making, { force: true });
      throw error.plain ? error : new Error("The upload didn't finish. Try again.");
    }
  }

  const info = (id) => store.one('SELECT * FROM files WHERE id = ?', id);
  const scopes = (id) => store.all('SELECT scope FROM file_scopes WHERE file = ?', id).map((row) => row.scope);

  // Answers a request for a file, whole or the part asked for (videos are read in parts)
  function send(request, response, id) {
    const file = info(id);
    if (!file || !fs.existsSync(place(id))) return false;
    const headers = {
      'Content-Type': file.type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=604800, immutable', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox", 'Cross-Origin-Resource-Policy': 'same-site', 'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(file.name).replace(/['()*]/g, escape)}`,
    };
    const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range || '');
    let from = 0, to = file.size - 1;
    if (range && (range[1] || range[2])) {
      from = range[1] ? Number(range[1]) : Math.max(0, file.size - Number(range[2]));
      to = range[1] && range[2] ? Math.min(Number(range[2]), to) : to;
      if (from > to) { response.writeHead(416, { 'Content-Range': `bytes */${file.size}` }); response.end(); return true; }
      headers['Content-Range'] = `bytes ${from}-${to}/${file.size}`;
    }
    response.writeHead(range ? 206 : 200, { ...headers, 'Content-Length': to - from + 1 });
    if (request.method === 'HEAD') { response.end(); return true; }
    const reading = fs.createReadStream(place(id), { start: from, end: to });
    reading.on('error', () => response.destroy());
    response.on('close', () => reading.destroy());
    reading.pipe(response);
    return true;
  }

  // Files nothing shows any more, a week after they came (so an Undo still has them)
  function tidy(used) {
    for (const file of store.all('SELECT id FROM files WHERE at < ?', now() - 7 * 86400)) {
      if (used.has(file.id)) continue;
      fs.rmSync(place(file.id), { force: true });
      store.run('DELETE FROM files WHERE id = ?', file.id);
      store.run('DELETE FROM file_scopes WHERE file = ?', file.id);
    }
    for (const name of fs.readdirSync(dir)) if (name.endsWith('.part') && Date.now() - fs.statSync(path.join(dir, name)).mtimeMs > 86400000) fs.rmSync(path.join(dir, name), { force: true });
  }

  return { save, info, scopes, send, tidy, read: (id) => fs.readFileSync(place(id)), path: place, share: (id, scope) => store.run('INSERT OR IGNORE INTO file_scopes (file, scope) VALUES (?, ?)', id, scope) };
}
