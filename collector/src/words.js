// Game titles taken apart: the words in them, the themes those belong to and the formulas titles follow ("Steal a …"),
// and how a group of games with one in common is doing. Pure functions; trendcore.js feeds them.

// Words that say nothing about a game
const STOP = new Set(`a an the of to in on at by and or with for from into over under your you my me we us our is it its be are as up out off so no not
  vs new get got can do does will all any more most very only just this that these those them they he she his her who what when how why
  roblox game games official beta alpha test testing demo update upd updated release released early access read desc soon free vip
  de la el los las le les du des un una en y e o para con por do da em na no os se und der die das mit`.split(/\s+/));

// Themes: what games are about, by the words (stems) their titles use. A game can be in several.
export const THEMES = {
  Animals: 'animal pet dog puppy cat kitty bear horse duck penguin capybara monkey bee bird chicken cow pig wolf lion tiger bunny rabbit frog goose hamster raccoon zoo dinosaur dino',
  'Eggs and hatching': 'egg hatch hatching nest',
  Brainrot: 'brainrot skibidi sigma tralalero tung sahur italian meme',
  'Farms and gardens': 'garden farm farmer farming plant seed fruit crop flower harvest tree vegetable',
  'Fishing and the sea': 'fish fishing fisherman ocean shark whale sea boat ship dive diving underwater submarine pirate island',
  'Digging and mining': 'dig digging digger mine miner mining ore drill crystal gem hole',
  'Food and cooking': 'cook cooking bakery bake restaurant pizza burger food cake chocolate candy cafe kitchen sushi cheese snack bread dumpling waiter chef eat',
  'Cars and driving': 'car drive driving driver race racing truck bike vehicle drift road garage motorcycle taxi',
  'Planes, trains and rockets': 'plane train flight flying fly airport rocket railway helicopter',
  Horror: 'horror scary haunted nightmare monster backroom backrooms ghost killer creepy fear door mimic bleak evil dark',
  Survival: 'survive survival survivor night forest apocalypse disaster zombie flood tsunami wave stranded bunker',
  'Anime and powers': 'anime jujutsu piece ninja demon slayer hero saiyan soul titan shinobi cursed manga power ability',
  'Guns and shooting': 'gun shooter shoot shooting sniper snipe fps arsenal aim war army tank military bullet',
  'Swords and fighting': 'sword blade battle battleground battlegrounds fight fighting fighter arena combat knight warrior boxing',
  'Stealing and heists': 'steal rob robber robbery thief heist prison jail bank crime gang',
  'Obbies and towers': 'obby tower parkour jump climb climbing escape run runner stair wall',
  'Life and roleplay': 'life roleplay rp family baby school teacher city town house home neighborhood hospital job work',
  'Fashion and looks': 'dress fashion outfit avatar makeup salon hair style model runway beauty nail',
  'Tycoons and shops': 'tycoon shop store money cash factory business mall market company sell rich millionaire',
  'Luck and rolling': 'rng luck lucky roll rolling spin gamble dice loot',
  'Growing and evolving': 'grow growing evolution evolve giant size big bigger huge tiny merge',
  'Speed and training': 'speed fast training train strength strong muscle gym punch lift lifting pull',
  'Winter and holidays': 'ice snow winter frozen freeze christmas santa holiday halloween easter igloo',
  Space: 'space planet moon alien galaxy mars star astronaut',
  Sports: 'football soccer basketball ball volleyball baseball goal striker tennis bowling golf skate',
  'Building and crafting': 'build building builder craft crafting lego block construct',
  'Breaking and physics': 'ragdoll destroy destruction smash break crush crash physics explode explosion bomb realistic',
  'Magic and fantasy': 'magic wizard elemental dragon fairy mermaid princess witch spell kingdom dungeon quest rpg',
  'Collecting and trading': 'card pack collect collection collector trade trading blind box unbox figure',
  'Music and dance': 'music dance dancing song rhythm beat concert sing band',
};
const THEME_OF = new Map();
for (const [theme, list] of Object.entries(THEMES)) for (const word of list.split(' ')) THEME_OF.set(word, [...(THEME_OF.get(word) || []), theme]);

// "[🎄UPD] Grow a Garden 🌶️ (BETA)" -> "Grow a Garden": what's in brackets is news about the game, not what it is
export function plainTitle(title) {
  const text = String(title || '').normalize('NFKC');
  const bare = text.replace(/\[[^\]]*\]|\([^)]*\)|【[^】]*】|\{[^}]*\}/g, ' ').replace(/\s+/g, ' ').trim();
  return /\p{L}/u.test(bare) ? bare : text;
}

// One word for its singular and plural: animals, animal
export function stem(word) {
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 4 && /(?:ss|x|ch|sh)es$/.test(word)) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith('s') && !/(?:ss|us|is)$/.test(word)) return word.slice(0, -1);
  return word;
}

const split = (text) => (String(text || '').normalize('NFKC').toLowerCase().replace(/['’`]/g, '').match(/[\p{L}\p{N}]+/gu) || []);

// A title's words: Map of stem -> the word as written (lower case)
export function wordsOf(title) {
  const words = new Map();
  for (const word of split(plainTitle(title))) {
    if (STOP.has(word) || /^\d/.test(word)) continue;
    if (word.length < 2 && /^[a-z]$/.test(word)) continue;
    const root = stem(word);
    if (!STOP.has(root)) words.set(root, word);
  }
  return words;
}

// What someone searched for, as stems (stop words kept when there's nothing else)
export function queryStems(text) {
  const all = split(text);
  const kept = all.filter((word) => !STOP.has(word));
  return (kept.length ? kept : all).map(stem);
}
export const hasAll = (title, stems) => {
  if (!stems.length) return false;
  const words = new Set(split(title).map(stem));
  return stems.every((word) => words.has(word));
};

export function themesOf(title) {
  const themes = new Set();
  for (const word of wordsOf(title).keys()) for (const theme of THEME_OF.get(word) || []) themes.add(theme);
  return [...themes];
}

// How titles are built: "Steal a …", "… for Animals", "+1 …"
const capital = (word) => word.charAt(0).toUpperCase() + word.slice(1);
export function formulasOf(title) {
  const text = plainTitle(title).replace(/^[^\p{L}\p{N}+]+/u, '');
  const found = [];
  const verb = /^(\p{L}{3,}) (?:a|an)\s/iu.exec(text);
  if (verb && !STOP.has(verb[1].toLowerCase())) found.push(`${capital(verb[1].toLowerCase())} a …`);
  const goal = /\sfor\s+(?:the\s+|a\s+|an\s+)?(\p{L}{3,})/iu.exec(text);
  if (goal && !STOP.has(goal[1].toLowerCase())) found.push(`… for ${capital(goal[1].toLowerCase())}`);
  if (/^\+\s?\d/.test(text)) found.push('+1 …');
  const or = /\sor\s+(\p{L}{3,})/iu.exec(text);
  if (or) found.push(`… or ${capital(or[1].toLowerCase())}`);
  const kind = /\s(simulator|tycoon|evolution|obby|rng|battlegrounds?|incremental|clicker|roleplay)$/iu.exec(text.replace(/[^\p{L}\p{N}]+$/u, ''));
  if (kind) found.push(`… ${kind[1].length <= 3 ? kind[1].toUpperCase() : capital(kind[1].toLowerCase())}`);
  return found;
}

export const DAYS = 30; // how far back growth is measured

// A game: { name, created (day it was made, days before now; null = unknown), now (players right now), avg: [average
// players over the last 24 hours, over the 24 hours a day before that, ...] (null = not measured) }

// What a game had k days ago: 0 before it existed, null when nobody was counting
const past = (game, k) => (game.avg[k] ?? (game.created !== null && game.created <= k ? 0 : null));

// A group's growth over k days: only games measured at both ends count (a game nobody was counting back then would look
// like growth). { pct, fresh: true when there was nothing before }, or null when too little is known.
export function growth(games, k) {
  let now = 0, then = 0, all = 0;
  for (const game of games) {
    const current = game.avg[0];
    all += current ?? game.now ?? 0;
    const before = past(game, k);
    if (current === null || current === undefined || before === null) continue;
    now += current;
    then += before;
  }
  if (!all || now < all * 0.5) return null;
  if (then < 1) return now >= 1 ? { pct: null, fresh: true } : null;
  return { pct: now / then - 1, fresh: false };
}

// The group's players on each of the last `DAYS` days (oldest first), scaled to today's from the games measured then
// and now, so a game that was only found lately doesn't bend the line. null where too little is known.
export function series(games, total) {
  const line = [];
  for (let k = DAYS; k >= 0; k--) {
    let now = 0, then = 0, all = 0;
    for (const game of games) {
      const current = game.avg[0];
      all += current ?? game.now ?? 0;
      const before = past(game, k);
      if (current === null || current === undefined || before === null) continue;
      now += current;
      then += before;
    }
    line.push(all && now >= all * 0.5 && now > 0 ? Math.round((then / now) * total) : null);
  }
  return line;
}

const players = (game) => game.avg[0] ?? game.now ?? 0;

// One row of the page: how many play it, in how many games, how it's changing, and whether it's really just one hit
export function summary(games) {
  const total = games.reduce((sum, game) => sum + players(game), 0);
  const top = games.reduce((best, game) => (players(game) > players(best) ? game : best), games[0]);
  return {
    players: Math.round(total), games: games.length,
    now: Math.round(games.reduce((sum, game) => sum + (game.now ?? game.avg[0] ?? 0), 0)),
    day: growth(games, 1), week: growth(games, 7), month: growth(games, DAYS),
    line: series(games, total),
    top: top ? { universe: top.universe, name: top.name, share: total ? players(top) / total : 1 } : null,
  };
}

// Every word, theme and formula over a set of games
export function groupGames(games) {
  const words = new Map(), themes = new Map(), formulas = new Map();
  const add = (map, key, game) => { if (!map.has(key)) map.set(key, []); map.get(key).push(game); };
  const written = new Map(); // stem -> Map of the word as written -> players
  for (const game of games) {
    for (const [root, word] of wordsOf(game.name)) {
      add(words, root, game);
      if (!written.has(root)) written.set(root, new Map());
      written.get(root).set(word, (written.get(root).get(word) || 0) + players(game) + 1);
    }
    for (const theme of themesOf(game.name)) add(themes, theme, game);
    for (const formula of new Set(formulasOf(game.name))) add(formulas, formula, game);
  }
  const label = (root) => [...written.get(root)].sort((a, b) => b[1] - a[1])[0][0];
  return { words, themes, formulas, label };
}

// Growth between the last `days` values of a daily line and the same number before them. values: oldest first.
export function lineGrowth(values, days) {
  const clean = values.filter((value) => typeof value === 'number');
  if (clean.length < days * 2) return null;
  const mean = (list) => list.reduce((sum, value) => sum + value, 0) / list.length;
  const now = mean(clean.slice(-days)), before = mean(clean.slice(-days * 2, -days));
  if (before < 0.5) return now >= 1 ? { pct: null, fresh: true } : null;
  return { pct: now / before - 1, fresh: false };
}

// Several sources' growth as one (their geometric mean, so +100% and -50% cancel out)
export function together(list) {
  const known = list.filter((entry) => entry && entry.pct !== null);
  if (!known.length) return list.some((entry) => entry?.fresh) ? { pct: null, fresh: true } : null;
  return { pct: Math.exp(known.reduce((sum, entry) => sum + Math.log(Math.max(0.01, 1 + entry.pct)), 0) / known.length) - 1, fresh: false };
}
