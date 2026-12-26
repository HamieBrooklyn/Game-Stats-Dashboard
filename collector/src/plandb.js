// What people make here themselves, in a file of its own (plan.db): planning boards, chats, who knows whom, uploaded
// files' names. Unlike the stats it can't be read again from anywhere, so it's small, apart, and backed up daily.

import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export function openPlan(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    CREATE TABLE IF NOT EXISTS boards (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, owner TEXT NOT NULL, games TEXT NOT NULL DEFAULT '[]', code TEXT UNIQUE, code_role TEXT NOT NULL DEFAULT 'edit',
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS board_people (board TEXT NOT NULL, person TEXT NOT NULL, role TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (board, person));
    CREATE TABLE IF NOT EXISTS items (board TEXT NOT NULL, id TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (board, id)) WITHOUT ROWID;
    -- The AI side chat of a board: what was asked and answered
    CREATE TABLE IF NOT EXISTS ai (id INTEGER PRIMARY KEY AUTOINCREMENT, board TEXT NOT NULL, person TEXT, provider TEXT NOT NULL, text TEXT NOT NULL, refs TEXT NOT NULL DEFAULT '[]', failed INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS ai_board ON ai (board, id);
    -- Rooms: d:<a>:<b> (two people), g:<id> (a group), b:<board> (everyone on a board; its people come from the board)
    CREATE TABLE IF NOT EXISTS rooms (id TEXT PRIMARY KEY, name TEXT, made_by TEXT, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS room_people (room TEXT NOT NULL, person TEXT NOT NULL, PRIMARY KEY (room, person)) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS room_people_person ON room_people (person);
    CREATE TABLE IF NOT EXISTS reads (room TEXT NOT NULL, person TEXT NOT NULL, message INTEGER NOT NULL, PRIMARY KEY (room, person)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY AUTOINCREMENT, room TEXT NOT NULL, person TEXT NOT NULL, text TEXT NOT NULL, files TEXT NOT NULL DEFAULT '[]', ref TEXT, at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS messages_room ON messages (room, id);
    -- Added on the website (a < b). state: asked (by: who asked), yes, or no (by: who took the other off their list)
    CREATE TABLE IF NOT EXISTS contacts (a TEXT NOT NULL, b TEXT NOT NULL, state TEXT NOT NULL, by TEXT NOT NULL, name TEXT, at INTEGER NOT NULL, PRIMARY KEY (a, b)) WITHOUT ROWID;
    -- Friends on Roblox, only between people who are both here (a < b)
    CREATE TABLE IF NOT EXISTS friends (a TEXT NOT NULL, b TEXT NOT NULL, PRIMARY KEY (a, b)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, person TEXT NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL, size INTEGER NOT NULL, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS file_scopes (file TEXT NOT NULL, scope TEXT NOT NULL, PRIMARY KEY (file, scope)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS followed (person TEXT NOT NULL, word TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (person, word)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS faces (person TEXT PRIMARY KEY, url TEXT, at INTEGER NOT NULL);
  `);
  const kept = new Map();
  const sql = (text) => { let made = kept.get(text); if (!made) kept.set(text, (made = db.prepare(text))); return made; };
  const all = (text, ...values) => sql(text).all(...values);
  const one = (text, ...values) => sql(text).get(...values);
  const run = (text, ...values) => sql(text).run(...values);
  return {
    all, one, run,
    transaction(task) {
      db.exec('BEGIN IMMEDIATE');
      try { const result = task(); db.exec('COMMIT'); return result; } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    backup(dir, keep = 14) {
      fs.mkdirSync(dir, { recursive: true });
      const target = path.join(dir, `plan-${new Date().toISOString().slice(0, 10)}.db`);
      if (fs.existsSync(target)) return;
      const making = `${target}.making`;
      fs.rmSync(making, { force: true });
      db.exec(`VACUUM INTO '${making.replace(/'/g, "''")}'`);
      fs.renameSync(making, target);
      const old = fs.readdirSync(dir).filter((name) => /^plan-\d{4}-\d{2}-\d{2}\.db$/.test(name)).sort();
      for (const name of old.slice(0, Math.max(old.length - keep, 0))) fs.rmSync(path.join(dir, name));
    },
    close: () => db.close(),
  };
}
