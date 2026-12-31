const fs = require('node:fs/promises');
const path = require('node:path');
const { cards: bundled, cardsFromCsv, playableCards } = require('./catalog');

const cachePath = path.join(__dirname, '.memester-catalog-cache.json');

function createCatalog({
  url = process.env.MEMESTER_SHEET_URL,
  cacheFile = cachePath,
  fetcher = globalThis.fetch,
  logger = console,
  fallback = bundled,
} = {}) {
  let lastGood = null;
  let inFlight = null;

  async function cached() {
    if (lastGood !== null) return lastGood;
    try {
      const parsed = JSON.parse(await fs.readFile(cacheFile, 'utf8'));
      if (Array.isArray(parsed)) return playableCards(parsed);
    } catch { /* No valid disk cache yet. */ }
    return playableCards(fallback);
  }

  async function refresh() {
    if (!url) {
      logger.warn('MEMESTER_SHEET_URL ontbreekt; lokale spreadsheetkopie wordt gebruikt.');
      return cached();
    }
    try {
      const response = await fetcher(url, {
        signal: AbortSignal.timeout(6000),
        cache: 'no-store',
        headers: { Accept: 'text/csv' },
      });
      if (!response.ok) throw new Error('Google Sheets niet beschikbaar');
      const reader = response.body.getReader();
      const parts = [];
      let size = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 2_000_000) {
          await reader.cancel();
          throw new Error('Spreadsheet te groot');
        }
        parts.push(Buffer.from(value));
      }
      const cards = playableCards(cardsFromCsv(Buffer.concat(parts).toString('utf8')));
      lastGood = cards;
      try {
        await fs.writeFile(cacheFile + '.tmp', JSON.stringify(cards), { mode: 0o600 });
        await fs.rename(cacheFile + '.tmp', cacheFile);
      } catch {
        logger.warn('Memester kon de spreadsheetcache niet opslaan; de actuele lijst blijft in het geheugen beschikbaar.');
      }
      logger.info('Memester: ' + cards.length + ' speelbare memes uit Google Sheets geladen.');
      return cards;
    } catch {
      logger.warn('Google Sheets niet bereikbaar of ongeldig; laatst beschikbare spreadsheetkopie wordt gebruikt.');
      return cached();
    }
  }

  // Concurrent new games share a request, but every later start fetches anew.
  function load() {
    if (!inFlight) inFlight = refresh().finally(() => { inFlight = null; });
    return inFlight;
  }

  return { load };
}

module.exports = { createCatalog };
