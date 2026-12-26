// A board's items in the page (site/assets/boardsync.js): what's sent, what wins, being offline, and undo.
import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.window ??= { addEventListener() {} };
globalThis.document ??= { addEventListener() {} };
const { live } = await import('../../site/assets/live.js');
const { createSync } = await import('../../site/assets/boardsync.js');

const note = (id, more = {}) => ({ id, kind: 'note', x: 0, y: 0, w: 200, h: 160, text: '', ...more });
const turn = () => new Promise((resolve) => setTimeout(resolve, 0));
function start(items = []) {
  const sent = [];
  live.up = true;
  live.ask = (what, body) => new Promise((resolve, reject) => sent.push({ ...body, yes: resolve, no: () => reject(Object.assign(new Error('gone'), { offline: true })) }));
  const troubles = [], sync = createSync({ board: 'b', draw() {}, trouble: (text) => troubles.push(text) });
  sync.load(items);
  return { sync, sent, troubles };
}

test('changes in between go out as one, and theirs to the same field waits for ours', async () => {
  const { sync, sent } = start([note('aaaaaa'), note('bbbbbb')]);
  for (let x = 1; x <= 20; x++) sync.change([{ id: 'aaaaaa', x }]);
  sync.done();
  sync.send();
  assert.deepEqual(sent.map((entry) => entry.set), [[{ id: 'aaaaaa', x: 20 }]]);
  sync.remote({ set: [{ id: 'aaaaaa', x: 5, text: 'theirs' }], del: [] }); // sent before ours got there
  assert.equal(sync.items.get('aaaaaa').x, 20);
  assert.equal(sync.items.get('aaaaaa').text, 'theirs');
  sent[0].yes({});
  await turn();
  sync.remote({ set: [{ id: 'aaaaaa', x: 7 }], del: [] });
  assert.equal(sync.items.get('aaaaaa').x, 7);
});

test('offline: kept, and sent on top of the board as it is once back', async () => {
  const { sync, sent } = start([note('aaaaaa'), note('bbbbbb')]);
  sync.change([{ id: 'aaaaaa', text: 'on its way' }]);
  sync.send();
  live.up = false;
  sent[0].no();
  sync.away();
  await turn();
  sync.change([{ id: 'aaaaaa', x: 50 }]);
  sync.change([note('cccccc')], ['bbbbbb']);
  sync.done();
  live.up = true;
  sync.load([note('aaaaaa', { y: 9 }), note('bbbbbb'), note('dddddd')]); // somebody else was busy meanwhile
  assert.deepEqual([...sync.items.keys()].sort(), ['aaaaaa', 'cccccc', 'dddddd']);
  const { text, x, y } = sync.items.get('aaaaaa');
  assert.deepEqual([text, x, y], ['on its way', 50, 9]);
  const last = sent.at(-1);
  assert.deepEqual(last.set.find((entry) => entry.id === 'aaaaaa'), { id: 'aaaaaa', text: 'on its way', x: 50 });
  assert.deepEqual(last.del, ['bbbbbb']);
});

test('undo takes back your own change and nobody else’s; deleting takes the arrows and undo brings them back', () => {
  const { sync } = start([note('aaaaaa'), note('bbbbbb'), { id: 'arrow1', kind: 'link', from: 'aaaaaa', to: 'bbbbbb', text: '' }]);
  sync.change([{ id: 'aaaaaa', x: 100 }]);
  sync.done();
  sync.remote({ set: [{ id: 'aaaaaa', text: 'theirs' }], del: [] });
  sync.undo();
  assert.deepEqual([sync.items.get('aaaaaa').x, sync.items.get('aaaaaa').text], [0, 'theirs']);
  sync.redo();
  assert.equal(sync.items.get('aaaaaa').x, 100);
  sync.change([], ['bbbbbb']);
  sync.done();
  assert.deepEqual([...sync.items.keys()], ['aaaaaa']);
  sync.undo();
  assert.equal(sync.items.size, 3);
  assert.equal(sync.arrowsOn('aaaaaa').size, 1);
  // what somebody else deleted since doesn't come back half
  sync.change([{ id: 'bbbbbb', x: 5 }]);
  sync.done();
  sync.remote({ set: [], del: ['arrow1', 'bbbbbb'] });
  sync.undo();
  assert.equal(sync.items.has('bbbbbb'), false);
});

test('Escape while dragging puts it back', () => {
  const { sync } = start([note('aaaaaa')]);
  sync.change([{ id: 'aaaaaa', x: 300 }]);
  sync.cancel();
  assert.equal(sync.items.get('aaaaaa').x, 0);
  assert.equal(sync.canUndo, false);
});
