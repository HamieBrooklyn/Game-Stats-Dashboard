// A board's items in this page, kept the same as everyone else's. Changes show here at once and go out a few times a
// second; what others change comes in as it happens. The last change to a field wins, so while one of ours is still on
// its way, theirs to that same field is left out (ours is the later one). Undo only takes back your own.

import { live } from './live.js';

const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);

// draw(ids, removed): these look different now. trouble(text): something couldn't be saved.
export function createSync({ board, draw, trouble }) {
  let items = new Map();
  const ends = new Map(); // item id -> Set of the arrows on it
  let waitingSet = new Map(), waitingDel = new Set(); // not sent yet
  const flying = new Map(); // 'id field' -> how many of our changes to it are on their way
  let timer = null, open = false, step = null;
  const past = [], future = [];

  const hang = (item, on) => { for (const end of [item.from, item.to]) { if (!ends.has(end)) ends.set(end, new Set()); if (on) ends.get(end).add(item.id); else ends.get(end).delete(item.id); } };
  const withArrows = (ids) => { const all = new Set(ids); for (const id of ids) for (const link of ends.get(id) || []) all.add(link); return all; };
  function apply(set, del) {
    const touched = new Set(), removed = [];
    for (const change of set) {
      const before = items.get(change.id);
      if (!before && !change.kind) continue; // gone in the meantime
      const item = { ...before, ...change };
      if (before) item.kind = before.kind;
      if (item.kind === 'link') { if (before) hang(before, false); hang(item, true); }
      items.set(item.id, item);
      touched.add(item.id);
    }
    for (const id of del) {
      const item = items.get(id);
      if (!item) continue;
      if (item.kind === 'link') hang(item, false);
      items.delete(id);
      ends.delete(id);
      touched.delete(id);
      removed.push(id);
    }
    if (touched.size || removed.length) draw(withArrows(touched), removed);
  }

  const track = (set, by) => { for (const change of set) for (const field of Object.keys(change)) if (field !== 'id') { const key = `${change.id} ${field}`, count = (flying.get(key) || 0) + by; if (count > 0) flying.set(key, count); else flying.delete(key); } };
  function queue(set, del, wait = 45) {
    for (const change of set) { waitingDel.delete(change.id); waitingSet.set(change.id, { ...waitingSet.get(change.id), ...change }); }
    for (const id of del) { waitingSet.delete(id); waitingDel.add(id); }
    timer ||= setTimeout(send, wait);
  }
  function send() {
    clearTimeout(timer);
    timer = null;
    if (!open || !live.up || (!waitingSet.size && !waitingDel.size)) return;
    const all = [...waitingSet.values()], del = [...waitingDel];
    waitingSet = new Map();
    waitingDel = new Set();
    // (in parts: a big paste is a lot for one message)
    const parts = [];
    let part = [], size = 0;
    for (const change of all) { const length = JSON.stringify(change).length; if (part.length && (part.length >= 150 || size + length > 120000)) { parts.push([part, []]); part = []; size = 0; } part.push(change); size += length; }
    parts.push([part, del]);
    for (const [set, gone] of parts) {
      track(set, 1);
      live.ask('ops', { board, set, del: gone }).then(() => track(set, -1), (error) => {
        track(set, -1);
        if (error.offline) { // sent again once we're back, under what was changed since
          for (const change of set) if (!waitingDel.has(change.id)) waitingSet.set(change.id, { ...change, ...waitingSet.get(change.id) });
          for (const id of gone) if (!waitingSet.has(id)) waitingDel.add(id);
        } else { trouble(error.message); }
      });
    }
  }

  const sync = {
    get items() { return items; },
    get waiting() { return waitingSet.size + waitingDel.size > 0; },
    arrowsOn: (id) => ends.get(id) || new Set(),
    // The whole board, on opening it and after being away: theirs, with what we still have to send on top
    load(list) {
      const had = [...items.keys()];
      items = new Map();
      ends.clear();
      for (const item of list) { items.set(item.id, item); if (item.kind === 'link') hang(item, true); }
      for (const change of waitingSet.values()) { const before = items.get(change.id); if (before || change.kind) { const item = { ...before, ...change }; items.set(item.id, item); if (item.kind === 'link') hang(item, true); } }
      for (const id of waitingDel) { const item = items.get(id); if (item?.kind === 'link') hang(item, false); items.delete(id); }
      open = true;
      draw(new Set(items.keys()), had.filter((id) => !items.has(id)));
      send();
    },
    away() { open = false; },
    // From somebody else
    remote({ set, del }) {
      apply(set.map((change) => { const clean = { id: change.id }; for (const [field, value] of Object.entries(change)) if (field !== 'id' && !flying.has(`${change.id} ${field}`) && waitingSet.get(change.id)?.[field] === undefined) clean[field] = value; return clean; }).filter((change) => !waitingDel.has(change.id)), del);
      for (const id of del) waitingSet.delete(id);
    },
    // Ours. Everything until done() is one step to undo. wait: how long it may be kept back (typing).
    change(set, del = [], wait) {
      step ||= new Map();
      const gone = withArrows(del.filter((id) => items.has(id)));
      for (const id of [...set.map((entry) => entry.id), ...gone]) if (!step.has(id)) step.set(id, items.get(id) || null);
      apply(set, gone);
      queue(set, [...gone], wait);
    },
    done() {
      if (!step) return;
      const back = { set: [], del: [] }, forth = { set: [], del: [] };
      for (const [id, before] of step) {
        const after = items.get(id) || null;
        if (!before && !after) continue;
        if (!before) { back.del.push(id); forth.set.push(after); continue; }
        if (!after) { back.set.push(before); forth.del.push(id); continue; }
        const was = { id }, is = { id };
        for (const field of Object.keys(after)) if (!same(before[field], after[field])) { was[field] = before[field] ?? ''; is[field] = after[field]; }
        if (Object.keys(is).length > 1) { back.set.push(was); forth.set.push(is); }
      }
      step = null;
      if (!back.set.length && !back.del.length) return;
      past.push({ back, forth });
      if (past.length > 200) past.shift();
      future.length = 0;
    },
    // Puts everything back as it was before this step (Escape while dragging)
    cancel() {
      if (!step) return;
      const set = [], del = [];
      for (const [id, before] of step) { if (before) set.push(before); else if (items.has(id)) del.push(id); }
      step = null;
      apply(set, del);
      queue(set, del);
    },
    undo: () => travel(past, future, 'back'),
    redo: () => travel(future, past, 'forth'),
    get canUndo() { return past.length > 0; },
    get canRedo() { return future.length > 0; },
    send,
    stop() { send(); clearTimeout(timer); },
  };
  // Returns the ids it touched
  function travel(from, to, way) {
    sync.done();
    const move = from.pop();
    if (!move) return [];
    to.push(move);
    const { set, del } = move[way];
    const things = set.filter((change) => change.kind !== 'link' && (items.has(change.id) || change.kind)), coming = new Set(things.map((change) => change.id));
    const links = set.filter((change) => change.kind === 'link' && [change.from, change.to].every((end) => items.has(end) || coming.has(end)));
    const gone = [...withArrows(del.filter((id) => items.has(id)))];
    apply([...things, ...links], gone);
    queue([...things, ...links], gone);
    return [...coming];
  }
  return sync;
}
