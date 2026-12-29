// Ready-made pictures on one hidden canvas (a sheet), for something drawn many times a second. Each is painted once and
// then only copied from the sheet, which costs next to nothing: a clip, a scaled photo and an outline every time cost
// far more, and copies from one and the same canvas go to the graphics card together.
// Pictures come in steps of size: one is painted at its step's size and copied a little smaller, so it only has to be
// painted again when it goes over to another step.

const STEP = 1.2; // from one size to the next
const WIDTH = 2048, FIRST_HEIGHT = 512, MAX_HEIGHT = 8192;
const GAP = 2; // clear pixels around each, so neighbours don't show at its edges

export const levelOf = (pixels) => Math.ceil(Math.log(Math.max(8, pixels)) / Math.log(STEP) - 1e-9);
export const sideOf = (level) => Math.ceil(STEP ** level);

// Where each picture goes: rows as high as the pictures in them, a freed place is used again by the next of its size
export function createShelves(width, maxHeight) {
  const rows = new Map(), free = new Map();
  let bottom = 0;
  return {
    get height() { return bottom; },
    take(level) {
      const again = free.get(level)?.pop();
      if (again) return again;
      const side = sideOf(level), cell = side + GAP * 2;
      let row = rows.get(level);
      if (!row || row.x + cell > width) {
        if (cell > width || bottom + cell > maxHeight) return null;
        row = { x: 0, y: bottom };
        rows.set(level, row);
        bottom += cell;
      }
      const spot = { level, side, x: row.x + GAP, y: row.y + GAP };
      row.x += cell;
      return spot;
    },
    give(spot) {
      if (!free.has(spot.level)) free.set(spot.level, []);
      free.get(spot.level).push(spot);
    },
  };
}

export function createSheet() {
  const make = (height) => {
    const canvas = document.createElement('canvas');
    canvas.width = WIDTH;
    canvas.height = height;
    return canvas;
  };
  let canvas = make(FIRST_HEIGHT), pen = canvas.getContext('2d');
  const shelves = createShelves(WIDTH, MAX_HEIGHT);
  return {
    get canvas() { return canvas; },
    // Paints a picture of `level`: paint(pen, side) draws it around 0, 0. `old` (may be null) is the one it replaces.
    // null when the sheet is full.
    paint(old, level, paint) {
      if (old && old.level !== level) { shelves.give(old); old = null; }
      const spot = old || shelves.take(level);
      if (!spot) return null;
      if (shelves.height > canvas.height) {
        const before = canvas;
        let height = before.height;
        while (height < shelves.height) height *= 2;
        canvas = make(height);
        pen = canvas.getContext('2d');
        pen.drawImage(before, 0, 0);
      }
      const { x, y, side } = spot;
      pen.clearRect(x - GAP, y - GAP, side + GAP * 2, side + GAP * 2);
      pen.save();
      pen.imageSmoothingQuality = 'high';
      pen.translate(x + side / 2, y + side / 2);
      paint(pen, side);
      pen.restore();
      return spot;
    },
    free: shelves.give,
  };
}
