const original = require('./deck');
const spreadsheet = require('./spreadsheet-memes.json');

// Prefer the user's spreadsheet titles, years and media when a meme already exists.
function titleKey(title) {
  return title.normalize('NFKD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function mediaKey(card) {
  return card.video ? 'video:' + card.video : card.image ? 'image:' + card.image : null;
}

function mergeCatalog(primary, additional) {
  const merged = [...primary];
  const titles = new Set(primary.map(card => titleKey(card.title)));
  const media = new Set(primary.map(mediaKey).filter(Boolean));
  for (const card of additional) {
    const title = titleKey(card.title);
    const key = mediaKey(card);
    if (titles.has(title) || (key && media.has(key))) continue;
    merged.push(card);
    titles.add(title);
    if (key) media.add(key);
  }
  return merged;
}

// Keep incomplete spreadsheet rows in the catalog, but never deal a meme with
// no direct visual media or repeat the same clip under a second title.
function playableCards(cards) {
  const titles = new Set();
  const media = new Set();
  return cards.filter(card => {
    const key = mediaKey(card);
    const title = titleKey(card.title);
    if (!key || !title || !Number.isInteger(card.year) || titles.has(title) || media.has(key)) return false;
    titles.add(title);
    media.add(key);
    return true;
  });
}

module.exports = { cards: mergeCatalog(spreadsheet, original), mergeCatalog, playableCards };
