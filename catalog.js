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

// Sheets exports RFC 4180-style CSV (including quoted commas, quotes and line breaks).
function parseCsv(input) {
  const csv = input.replace(/^\uFEFF/, '');
  const rows = [];
  let row = [], field = '', quoted = false, closed = false;
  function endField() {
    row.push(field);
    field = '';
    closed = false;
  }
  function endRow() {
    endField();
    rows.push(row);
    row = [];
  }
  for (let i = 0; i < csv.length; i++) {
    const ch = csv[i];
    if (quoted) {
      if (ch === '"' && csv[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') { quoted = false; closed = true; }
      else field += ch;
    } else if (ch === ',') endField();
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && csv[i + 1] === '\n') i++;
      endRow();
    } else if (ch === '"' && !field && !closed) quoted = true;
    else if (ch === '"' || closed) throw new Error('Ongeldige CSV');
    else field += ch;
  }
  if (quoted) throw new Error('Onvolledige CSV');
  if (field || row.length || closed) endRow();
  return rows;
}

function mediaFromLink(value) {
  let link;
  try { link = new URL(value); } catch { return {}; }
  if (!['https:', 'http:'].includes(link.protocol) || link.username || link.password) return {};
  const host = link.hostname.toLowerCase();
  const segments = link.pathname.split('/').filter(Boolean);
  if (host === 'youtu.be' || host === 'youtube.com' || host.endsWith('.youtube.com')
      || host === 'youtube-nocookie.com' || host.endsWith('.youtube-nocookie.com')) {
    const id = host === 'youtu.be' ? segments[0]
      : segments[0] === 'watch' ? link.searchParams.get('v')
      : ['shorts', 'embed', 'live', 'v'].includes(segments[0]) ? segments[1] : '';
    return /^[\w-]{11}$/.test(id || '') ? { video: id } : {};
  }
  // Existing sheet includes direct image CDN URLs without a filename extension.
  if (/\.(?:png|jpe?g|gif|webp|avif|bmp)$/i.test(link.pathname)
      || ['i.insider.com', 'imgix.ranker.com', 'encrypted-tbn0.gstatic.com'].includes(host)) {
    return { image: link.href };
  }
  return { source: link.href };
}

function cardsFromCsv(csv) {
  const [header = [], ...rows] = parseCsv(csv);
  const names = header.map(value => value.trim().toLowerCase());
  const titleIndex = names.indexOf('meme');
  const yearIndex = names.indexOf('oorspronkelijk jaar');
  const linkIndex = names.indexOf('directe medialink');
  if ([titleIndex, yearIndex, linkIndex].includes(-1)) throw new Error('Memester-kolommen ontbreken');
  return rows.flatMap(row => {
    const title = row[titleIndex]?.trim();
    const rawYear = row[yearIndex]?.trim();
    const year = Number(rawYear);
    if (!title || !/^\d{4}$/.test(rawYear || '') || year < 1000 || year > 9999) return [];
    return [{ title, year, ...mediaFromLink(row[linkIndex]?.trim()) }];
  });
}

module.exports.parseCsv = parseCsv;
module.exports.cardsFromCsv = cardsFromCsv;
