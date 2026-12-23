// The picture beside the sign-in form: a wall of studded bricks in the games' colours, built up like a day of
// players. The bricks drop into place once when it opens (not with reduced motion).

const NS = 'http://www.w3.org/2000/svg';
const COLUMNS = 14, UNIT = 40, HEIGHT = 34, GAP = 2;
const HEIGHTS = [3, 3, 2, 3, 4, 6, 7, 9, 10, 13, 15, 14, 11, 8]; // bricks in each column
const COLORS = 9;

// The same wall every time
function random(seed) {
  let x = seed;
  return () => { x = (x * 48271) % 2147483647; return x / 2147483647; };
}

function shape(tag, attrs) {
  const node = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
}

export function buildBricks(host) {
  const next = random(20261);
  const rows = Math.max(...HEIGHTS);
  const width = COLUMNS * UNIT, height = (rows + 2) * HEIGHT;
  const svg = shape('svg', { viewBox: `0 0 ${width} ${height}`, preserveAspectRatio: 'xMidYMax meet' });
  let below = [];
  for (let row = 0; row < rows; row++) {
    const line = [];
    let left = null, start = 0;
    while (start < COLUMNS) {
      if (HEIGHTS[start] <= row) { start++; left = null; continue; }
      let room = 1;
      while (room < 4 && start + room < COLUMNS && HEIGHTS[start + room] > row) room++;
      let size = Math.min(room, 1 + Math.floor(next() * 3));
      // No joint right over the one below, where there's room to avoid it
      if (size > 1 && below.includes(start + size)) size--;
      let color = 1 + Math.floor(next() * COLORS);
      if (color === left) color = (color % COLORS) + 1;
      const x = start * UNIT, y = height - (row + 1) * HEIGHT;
      const brick = shape('g', { class: 'brick', style: `--drop:${(row * 38 + next() * 60).toFixed(0)}ms;fill:var(--game-${color})` });
      for (let stud = 0; stud < size; stud++) {
        if (HEIGHTS[start + stud] > row + 1) continue; // under another brick
        brick.append(shape('rect', { x: x + stud * UNIT + 9, y: y - 7, width: UNIT - 18, height: 9, rx: 1.5 }));
      }
      brick.append(shape('rect', { x: x + GAP / 2, y: y + GAP / 2, width: size * UNIT - GAP, height: HEIGHT - GAP, rx: 2 }));
      svg.append(brick);
      line.push(start + size);
      left = color;
      start += size;
    }
    below = line;
  }
  host.replaceChildren(svg);
}
