const spreadsheet = require('./spreadsheet-memes.json');

function titleKey(title) {
  return title.normalize('NFKD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function mediaKey(card) {
  return card.video ? 'video:' + card.video : card.image ? 'image:' + card.image : null;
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

module.exports = { cards: spreadsheet, playableCards };
