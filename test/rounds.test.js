const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const path = require('node:path');
const QRCode = require('qrcode');

test('two rounds, private preparation, 30-second drawing and meme QR', async t => {
  // Run the real HTTP server with a controllable clock; no waiting 30 seconds in CI.
  const child = spawn(process.execPath, ['-e', `
    const realNow = Date.now;
    let offset = 0;
    Date.now = () => realNow() + offset;
    process.on('message', ms => { offset += ms; process.send('advanced'); });
    require('./server');
  `], { cwd: path.join(__dirname, '..'), env: { ...process.env, PORT: '0' },
    stdio: ['ignore', 'pipe', 'inherit', 'ipc'] });
  t.after(() => child.kill());
  const [line] = await once(child.stdout, 'data');
  const port = String(line).match(/poort (\d+)/)[1];
  const base = 'http://127.0.0.1:' + port;
  async function api(url, token, body) {
    const res = await fetch(base + url, {
      method: body ? 'POST' : 'GET',
      headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body && JSON.stringify(body),
    });
    const data = res.headers.get('content-type').includes('json') ? await res.json() : await res.text();
    return { status: res.status, data };
  }
  async function advance(ms) {
    const ack = once(child, 'message');
    child.send(ms);
    await ack;
  }
  const { data: host } = await api('/api/rooms', null, { count: 2 });
  const room = '/api/rooms/' + host.code;
  const players = [];
  for (let team = 0; team < 2; team++) {
    players[team] = [];
    for (let i = 0; i < 2; i++) {
      const joined = await api(room + '/join', null, { name: 'Player' + team + i, team });
      assert.equal(joined.status, 201);
      players[team].push(joined.data.token);
    }
  }
  const hostToken = host.token;
  const state = async token => (await api(room + '/state', token)).data;
  const action = (token, round, action, slot) => api(room + '/action', token, { round, action, slot });
  const qr = (token, round) => api(room + '/meme-qr?round=' + round, token);
  const started = await action(hostToken, 0, 'start');
  assert.equal(started.status, 200);
  assert.equal(started.data.total, 4);
  const titles = new Set();

  for (let round = 1; round <= 4; round++) {
    const team = (round - 1) % 2;
    const [drawer, guesser] = players[team];
    const other = players[1 - team][0];
    let current = await state(hostToken);
    assert.equal(current.round, round);
    assert.equal(current.turn, team);
    if (round <= 2) {
      assert.equal(current.mode, 'video');
      assert.equal(current.phase, 'place');
      assert.ok(current.card.video || current.card.image);
      assert.equal(current.card.year, undefined);
      assert.equal(current.canShowMemeQr, false);
      assert.equal((await qr(hostToken, round)).status, 403);
      assert.equal((await qr(guesser, round)).status, 403);
    } else {
      assert.equal(current.mode, 'draw');
      assert.equal(current.phase, 'choose');
      assert.deepEqual(current.card, {});
      assert.equal((await qr(hostToken, round)).status, 403);
      assert.equal((await action(other, round, 'perform')).status, 409);
      assert.equal((await action(drawer, round, 'perform')).status, 200);
      const privateState = await state(drawer);
      const publicState = await state(guesser);
      assert.equal(privateState.phase, 'prepare');
      assert.ok(privateState.card.title);
      assert.equal(privateState.card.year, undefined);
      assert.deepEqual(publicState.card, {});
      assert.equal(publicState.canShowMemeQr, false);
      assert.equal((await qr(guesser, round)).status, 403);
      assert.equal((await qr(hostToken, round)).status, 403);
      assert.deepEqual((await state(hostToken)).card, {});
      const drawerQr = await qr(drawer, round);
      const url = privateState.card.video ? 'https://www.youtube.com/watch?v=' + privateState.card.video : privateState.card.image || privateState.card.source;
      assert.equal(drawerQr.data, await QRCode.toString(new URL(url).href, { type: 'svg', margin: 4, errorCorrectionLevel: 'M' }));
      assert.equal((await action(guesser, round, 'lock', 0)).status, 409);
      assert.equal((await action(guesser, round, 'draw-start')).status, 409);
      const drawing = await action(drawer, round, 'draw-start');
      assert.equal(drawing.data.phase, 'drawing');
      const hostDrawing = await state(hostToken);
      assert.equal(hostDrawing.phase, 'drawing');
      assert.equal(hostDrawing.deadline, drawing.data.deadline);
      assert.deepEqual(hostDrawing.card, {});
      assert.ok(drawing.data.deadline - drawing.data.now > 29_900);
      assert.ok(drawing.data.deadline - drawing.data.now <= 30_000);
      assert.deepEqual(drawing.data.card, {});
      assert.equal((await qr(drawer, round)).status, 403);
      assert.equal((await action(guesser, round, 'lock', 0)).status, 409);
      await advance(29000);
      assert.equal((await state(guesser)).phase, 'drawing');
      await advance(1100);
      assert.equal((await state(guesser)).phase, 'place');
      assert.equal((await action(drawer, round, 'lock', 0)).status, 409);
    }
    const locked = await action(guesser, round, 'lock', 0);
    assert.equal(locked.status, 200);
    assert.equal(locked.data.phase, 'challenge');
    if (round === 1) {
      const moved = await action(other, round, 'move', 1);
      assert.equal(moved.status, 200);
      assert.equal(moved.data.placements.length, 2);
    }
    await advance(7100);
    current = await state(hostToken);
    assert.equal(current.phase, 'reveal');
    assert.ok(current.card.title && current.card.year);
    assert.ok(!titles.has(current.card.title));
    titles.add(current.card.title);
    assert.equal((await qr(other, round)).status, round <= 2 ? 403 : 200);
    assert.equal((await qr(hostToken, round)).status, round <= 2 ? 403 : 200);
    assert.equal((await action(hostToken, round, 'next')).status, 200);
  }
  assert.equal((await state(hostToken)).phase, 'finished');
});

test('host embeds the video directly in round one; drawer controls a large host timer in round two', () => {
  const { readFileSync } = require('node:fs');
  const vm = require('node:vm');
  const app = readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
  // Evaluate the actual view functions, without connecting to YouTube or a browser.
  const helpers = app.slice(app.indexOf('function videoControl('), app.indexOf('function game()'));
  const box = { state: null, safe: String };
  vm.createContext(box);
  vm.runInContext(helpers, box);
  const card = { title: 'Testmeme', video: 'example1234' };
  const hostVideo = { host: true, phase: 'place', mode: 'video', card, canShowMemeQr: false };
  box.state = hostVideo;
  const hostView = box.memePrompt();
  assert.match(hostView, /<iframe[^>]+youtube-nocookie\.com\/embed\/example1234/);
  assert.match(hostView, /autoplay=1/);
  assert.doesNotMatch(hostView, /meme-qr-image/);
  box.state = { ...hostVideo, host: false };
  assert.doesNotMatch(box.memePrompt(), /<iframe/);
  box.state = { host: false, mode: 'draw', phase: 'choose', turn: 0, you: { team: 0 } };
  assert.match(box.memePrompt(), /Ik ga tekenen/);
  box.state = { mode: 'draw', phase: 'prepare', isPerformer: true, card, canShowMemeQr: true };
  const drawer = box.memePrompt();
  assert.match(drawer, /<iframe/);
  assert.match(drawer, /data-command="draw-start">Begin tekenen/);
  box.state = { host: true, mode: 'draw', phase: 'prepare', performer: 'Player', card: {} };
  assert.doesNotMatch(box.memePrompt(), /<iframe|meme-qr-image|draw-start/);
  box.state = { ...box.state, phase: 'drawing' };
  const hostTimer = box.memePrompt();
  assert.match(hostTimer, /id="timer" class="timer host-drawing-timer"/);
  assert.doesNotMatch(hostTimer, /<iframe/);
});

test('spreadsheet catalog contains all rows and deals unique direct media', () => {
  const source = require('../spreadsheet-memes.json');
  const { cards, playableCards, mergeCatalog } = require('../catalog');
  assert.equal(source.length, 245);
  assert.equal(source.filter(card => card.image).length, 29);
  assert.equal(source.filter(card => card.video).length, 203);
  const playable = playableCards(cards);
  assert.ok(playable.length >= 231);
  const keys = playable.map(card => card.video || card.image);
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(playable.find(card => card.title === 'Mand!').year, 2019);
  assert.equal(playable.find(card => card.title === 'Rickroll – Never Gonna Give You Up').year, 1987);
  assert.ok(!playable.some(card => card.title === 'New Kids – Bounty in de frituur'));
  assert.ok(cards.some(card => card.title === 'New Kids – Bounty in de frituur'));
  assert.equal(mergeCatalog([{title:'Meme!',year:2000,video:'abcdefghijk'}],
    [{title:'Meme',year:1999,video:'different00'}]).length, 1);
});

test('direct images are rendered on the host and for the private drawer', () => {
  const { readFileSync } = require('node:fs');
  const vm = require('node:vm');
  const app = readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
  const helpers = app.slice(app.indexOf('function videoControl('), app.indexOf('function game()'));
  const box = { state: null, safe: String };
  vm.createContext(box);
  vm.runInContext(helpers, box);
  const card = { title: 'Image meme', image: 'https://example.com/image.jpg' };
  box.state = { host:true, phase:'place', mode:'video', card, canShowMemeQr:false };
  assert.match(box.memePrompt(), /<img class="meme-image"/);
  assert.doesNotMatch(box.memePrompt(), /meme-qr-image/);
  box.state = { mode:'draw', phase:'prepare', isPerformer:true, card, canShowMemeQr:true };
  assert.match(box.memePrompt(), /<img class="meme-image"/);
  assert.match(box.memePrompt(), /Begin tekenen/);
  box.state = { mode:'draw', phase:'prepare', host:true, performer:'Player', card:{} };
  assert.doesNotMatch(box.memePrompt(), /<img/);
});
