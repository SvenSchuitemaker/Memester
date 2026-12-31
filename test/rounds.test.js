const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const path = require('node:path');
const QRCode = require('qrcode');

test('alternating turns until ten timeline cards, private drawing and meme QR', async t => {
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
  assert.equal(started.data.targetCards, 10);
  assert.equal(started.data.gameOver, false);
  const source = new Map(require('../spreadsheet-memes.json').map(card => [card.title, card.year]));
  const titles = new Set();

  for (let round = 1; round <= 40; round++) {
    const team = (round - 1) % 2;
    const [drawer, guesser] = players[team];
    const other = players[1 - team][0];
    let current = await state(hostToken);
    assert.equal(current.round, round);
    assert.equal(current.turn, team);
    const video = Math.floor((round - 1) / 2) % 2 === 0;
    let title = current.card.title;
    if (video) {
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
      title = privateState.card.title;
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
    const year = source.get(title);
    assert.ok(Number.isInteger(year), 'Every dealt meme comes from spreadsheet');
    // Prefer the rightmost valid slot, including right of equal-year cards.
    const index = current.roundTimeline.findIndex(card => card.year > year);
    const correctSlot = index < 0 ? current.roundTimeline.length : index;
    const locked = await action(guesser, round, 'lock', round <= 4 ? 0 : correctSlot);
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
    if (round > 4) {
      assert.ok(current.result.correctSlots.includes(correctSlot));
      assert.equal(current.result.winner, team);
      assert.equal(current.result.awardedSlot, correctSlot);
    }
    assert.ok(current.card.title && current.card.year);
    assert.ok(!titles.has(current.card.title));
    titles.add(current.card.title);
    assert.equal((await qr(other, round)).status, video ? 403 : 200);
    assert.equal((await qr(hostToken, round)).status, video ? 403 : 200);
    if (round === 4) assert.equal(current.gameOver, false, 'Game continues past the old limit');
    const next = await action(hostToken, round, 'next');
    assert.equal(next.status, 200);
    if (current.gameOver) {
      assert.equal(current.teams[current.winningTeam].cards.length, 10);
      assert.equal(current.result.winner, current.winningTeam);
      assert.equal(next.data.phase, 'finished');
      assert.equal((await action(hostToken, round, 'next')).status, 409);
      break;
    }
    assert.notEqual(next.data.phase, 'finished');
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
  const { cards, playableCards } = require('../catalog');
  assert.deepEqual(cards, source);
  assert.ok(!cards.some(card => /baby shark/i.test(card.title)));
  assert.equal(source.length, 245);
  assert.equal(source.filter(card => card.image).length, 29);
  assert.equal(source.filter(card => card.video).length, 203);
  const playable = playableCards(cards);
  assert.equal(playable.length, 231);
  const keys = playable.map(card => card.video || card.image);
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(playable.find(card => card.title === 'Mand!').year, 2019);
  assert.equal(playable.find(card => card.title === 'Rickroll – Never Gonna Give You Up').year, 1987);
  assert.ok(!playable.some(card => card.title === 'New Kids – Bounty in de frituur'));
  assert.ok(cards.some(card => card.title === 'New Kids – Bounty in de frituur'));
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

test('equal-year slots all count; active team keeps chosen position and correct challengers get tokens back', () => {
  const vm = require('node:vm');
  const source = require('node:fs').readFileSync(path.join(__dirname, '../server.js'), 'utf8');
  const box = { targetCards: 10, Date, publish: () => {} };
  vm.createContext(box);
  vm.runInContext(source.slice(source.indexOf('function insertionSlot('), source.indexOf('function advanceDrawing('))
    + source.slice(source.indexOf('function resolveRound('), source.indexOf('function view(')), box);
  const timeline = [{year: 2010}, {year: 2015, title: 'A'}, {year: 2015, title: 'B'}, {year: 2020}];
  const slots = year => Array.from(box.validSlots(timeline, year));
  assert.deepEqual(slots(2015), [1, 2, 3]);
  assert.deepEqual(slots(2010), [0, 1]);
  assert.deepEqual(slots(2020), [3, 4]);
  assert.deepEqual(slots(2014), [1]);
  assert.deepEqual(slots(2000), [0]);
  assert.deepEqual(slots(2030), [4]);
  function room(original, challenge) {
    return { phase: 'challenge', deadline: 0, turn: 0, card: {year:2015,title:'Nieuw'},
      roundTimeline: timeline, teams: [{cards:timeline.slice(), tokens:1}, {cards:[{year:2010},{year:2015}],tokens:0}],
      placements: [{team:0,slot:original},{team:1,slot:challenge}] };
  }
  for(const [active,other] of [[1,3],[2,1],[3,2]]) {
    const data=room(active,other);
    box.resolveRound(data);
    assert.equal(data.result.winner,0);
    assert.equal(data.result.awardedSlot,active);
    assert.equal(data.teams[0].cards[active].title,'Nieuw');
    assert.equal(data.teams[1].cards.length,2);
    assert.equal(data.teams[1].tokens,1);
  }
  const stolen=room(0,3);
  box.resolveRound(stolen);
  assert.equal(stolen.result.winner,1);
  assert.equal(stolen.teams[1].cards.length,3);
  assert.equal(stolen.teams[1].tokens,1);
  const wrong=room(3,4);
  box.resolveRound(wrong);
  assert.equal(wrong.teams[1].tokens,0);
});

test('host and players show all correct slots and do not mark a valid challenge as wrong', () => {
  const vm = require('node:vm');
  const src = require('node:fs').readFileSync(path.join(__dirname, '../public/app.js'),'utf8');
  const box = { state:null, safe:String, teamName:id=>'Team '+(id+1) };
  vm.createContext(box);
  vm.runInContext(src.slice(src.indexOf('function yearCard('),src.indexOf('function awardedTimeline(')),box);
  const cards=[{year:2010},{year:2015},{year:2015}];
  box.state={phase:'reveal',mode:'video',turn:0,host:false,you:{team:1},targetCards:10,
    teams:[{id:0,color:'mint',cards},{id:1,color:'purple',cards,tokens:1}],
    roundTimeline:cards,card:{year:2015,title:'Nieuw'},placements:[{team:0,slot:1},{team:1,slot:3}],
    result:{winner:0,correctSlots:[1,2,3]}};
  const html=box.timeline();
  assert.match(html,/Herlegging van Team 2 — Na 2015, goed/);
  assert.match(html,/Je team lag ook goed en krijgt het herlegtoken terug/);
  assert.match(html,/right-slot[^>]*"[^>]*title="Tussen 2015 en 2015"/);
  assert.doesNotMatch(html,/herlegtoken kwijt/);
});
