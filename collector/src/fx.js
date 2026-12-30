// Exchange rates for the Money page: the European Central Bank's reference rates, one a working day (around 16:00 in
// Frankfurt), free and with no key. Looked up every 6 hours and kept in the settings table, so a restart, or the bank
// being away, shows the last ones with their date.

const URL = process.env.FX_URL || 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml';
const EVERY = 6 * 3600 * 1000;
const AGAIN = 10 * 60 * 1000; // after a failure
const FIRST_DELAY = 2000;

// The bank's XML -> { date, perEuro: { EUR: 1, USD: 1.06, ... } }, or throws
export function parseRates(xml) {
  const date = /<Cube\s+time=['"](\d{4}-\d{2}-\d{2})['"]/.exec(xml)?.[1];
  const perEuro = { EUR: 1 };
  for (const [, currency, rate] of xml.matchAll(/<Cube\s+currency=['"]([A-Z]{3})['"]\s+rate=['"]([\d.]+)['"]/g)) if (Number(rate) > 0) perEuro[currency] = Number(rate);
  if (!date || !perEuro.USD) throw new Error("the central bank's answer has no rates in it");
  return { date, perEuro };
}

async function readRates() {
  const response = await fetch(URL, { signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error(`the central bank answered ${response.status}`);
  return parseRates(await response.text());
}

export function createFx({ db, log, onChange, read = readRates }) {
  let timer = null, stopped = false;
  async function refresh() {
    let wait = EVERY;
    try {
      const json = JSON.stringify(await read());
      if (json !== db.setting('fx')) {
        db.putSetting('fx', json);
        onChange?.();
      }
    } catch (error) {
      log(`exchange rates: ${error.message}`);
      wait = AGAIN;
    }
    if (!stopped) timer = setTimeout(refresh, wait);
  }
  return {
    start() { timer = setTimeout(refresh, FIRST_DELAY); },
    stop() { stopped = true; clearTimeout(timer); },
    _internal: { refresh },
  };
}
