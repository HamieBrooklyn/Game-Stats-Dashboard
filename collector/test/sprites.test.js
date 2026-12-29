// The sheet of ready-made bubble pictures (site/assets/sprites.js): where each one goes

import test from 'node:test';
import assert from 'node:assert/strict';
import { createShelves, levelOf, sideOf } from '../../site/assets/sprites.js';

test('a picture is never painted smaller than it is shown, nor much bigger', () => {
  for (let pixels = 8; pixels < 520; pixels += 3.7) {
    const side = sideOf(levelOf(pixels));
    assert.ok(side >= pixels - 1e-6 && side <= pixels * 1.2 + 1, `${pixels} -> ${side}`);
  }
});

test('pictures never overlap or leave the sheet, and a freed place is used again', () => {
  const shelves = createShelves(512, 4096), spots = [];
  for (let index = 0; index < 200; index++) spots.push(shelves.take(levelOf(20 + (index * 37) % 90)));
  for (const [index, a] of spots.entries()) {
    assert.ok(a.x >= 0 && a.x + a.side <= 512 && a.y + a.side <= shelves.height);
    for (const b of spots.slice(index + 1)) {
      assert.ok(a.x + a.side < b.x || b.x + b.side < a.x || a.y + a.side < b.y || b.y + b.side < a.y);
    }
  }
  const before = shelves.height;
  shelves.give(spots[5]);
  assert.equal(shelves.take(spots[5].level), spots[5]);
  assert.equal(shelves.height, before);
});

test('a full sheet says so', () => {
  const shelves = createShelves(100, 100);
  assert.ok(shelves.take(levelOf(80)));
  assert.equal(shelves.take(levelOf(80)), null);
});
