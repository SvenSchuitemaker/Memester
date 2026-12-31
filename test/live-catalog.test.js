const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { cardsFromCsv, playableCards } = require('../catalog');
const { createCatalog } = require('../live-catalog');

const header = 'Nr.,Meme,Oorspronkelijk jaar,Directe medialink,Categorie,Opmerkingen\r\n';
const first = '1,"Hallo, ""wereld""",2024,https://youtube.com/shorts/AIhVlry8eI4,,\"twee\nregels\"\r\n';
const second = '2,Andere,2025,https://youtu.be/9KNV4UXTd3k,,\r\n';
const logger = { info() {}, warn() {} };

test('CSV supports quoted text, newlines, Shorts and deduplicated media', () => {
  const csv = '\uFEFF' + header + first + second
    + '3,Dubbel,2024,https://www.youtube.com/watch?v=AIhVlry8eI4\r\n'
    + '4,Onspeelbaar,2020,javascript:alert(1)\r\n'
    + '5,Foto,2017,https://example.com/image.jpg?size=small\r\n'
    + '6,Geen jaar,,https://youtu.be/9KNV4UXTd3k\r\n';
  const cards = playableCards(cardsFromCsv(csv));
  assert.deepEqual(cards, [
    { title: 'Hallo, "wereld"', year: 2024, video: 'AIhVlry8eI4' },
    { title: 'Andere', year: 2025, video: '9KNV4UXTd3k' },
    { title: 'Foto', year: 2017, image: 'https://example.com/image.jpg?size=small' },
  ]);
  assert.throws(() => cardsFromCsv('<html>Google sign-in</html>'));
  assert.throws(() => cardsFromCsv(header + '1,"broken'));
});

test('every new game refreshes, deletions are respected and cache survives failure/restart', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'memester-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const cacheFile = path.join(dir, 'cache.json');
  let csv = header + first;
  let calls = 0;
  let failing = false;
  const fetcher = async () => {
    calls++;
    if (failing) throw new Error('offline');
    return new Response(csv);
  };
  const opts = { url: 'https://example.com/sheet.csv', cacheFile, fetcher, fallback: [], logger };
  const catalog = createCatalog(opts);
  const [a, b] = await Promise.all([catalog.load(), catalog.load()]);
  assert.equal(calls, 1);
  assert.deepEqual(a, b);
  assert.equal(a[0].video, 'AIhVlry8eI4');

  csv = header + second;
  const updated = await catalog.load();
  assert.equal(calls, 2);
  assert.deepEqual(updated.map(c => c.title), ['Andere']);
  assert.equal(a[0].video, 'AIhVlry8eI4'); // Existing game retains its own snapshot.

  failing = true;
  assert.deepEqual(await catalog.load(), updated);
  assert.deepEqual(await createCatalog(opts).load(), updated);
  failing = false;
  csv = '<html>Sign in</html>';
  assert.deepEqual(await catalog.load(), updated);

  csv = header; // An intentional empty sheet is a successful refresh, not an outage.
  assert.deepEqual(await catalog.load(), []);
  failing = true;
  assert.deepEqual(await createCatalog(opts).load(), []);
});
