const { createServer } = require('node:http');
const { randomInt, randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const QRCode = require('qrcode');
const { createCatalog } = require('./live-catalog');
const catalog = createCatalog();
const modes = ['video', 'draw'];
const targetCards = 10;
const drawingMs = 30_000;
const challengeMs = 7_000;

const port = Number(process.env.PORT || 3000);
const rooms = new Map();
const lifetime = 6 * 60 * 60 * 1000;
const teamColors = ['mint', 'purple', 'orange', 'pink', 'blue', 'yellow'];
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const assets = new Map([
  ['/', ['text/html', 'index.html']],
  ['/app.js', ['text/javascript', 'app.js']],
  ['/style.css', ['text/css', 'style.css']],
].map(([url, [type, file]]) => [
  url, [type, readFileSync(path.join(__dirname, 'public', file))],
]));

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function check(condition, status, message) {
  if (!condition) throw new RequestError(status, message);
}

function send(res, status, type, body) {
  res.writeHead(status, {
    'Content-Type': type + '; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function json(res, status, body) {
  send(res, status, 'application/json', JSON.stringify(body));
}

async function readJson(req) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    check(body.length <= 4096, 413, 'Dit verzoek is te groot.');
  }
  let data;
  try { data = JSON.parse(body); } catch { throw new RequestError(400, 'Ongeldige gegevens.'); }
  check(data && typeof data === 'object' && !Array.isArray(data), 400, 'Ongeldige gegevens.');
  return data;
}

function shuffle(cards) {
  const result = cards.slice();
  for (let i = result.length - 1; i > 0; i--) {
    const other = randomInt(i + 1);
    [result[i], result[other]] = [result[other], result[i]];
  }
  return result;
}

function createRoom(count) {
  check(Number.isInteger(count) && count >= 2 && count <= 6, 400, 'Kies 2 tot 6 teams.');
  check(rooms.size < 500, 503, 'Er zijn te veel actieve lobby’s. Probeer het later opnieuw.');
  let code;
  do {
    code = Array.from({ length: 5 }, () => alphabet[randomInt(alphabet.length)]).join('');
  } while (rooms.has(code));
  const room = {
    code, host: randomUUID(), touched: Date.now(), version: 0,
    teams: Array.from({ length: count }, (_, i) => ({
      id: i, color: teamColors[i], tokens: 1, cards: [{ year: 2010 }, { year: 2015 }],
    })),
    players: new Map(), phase: 'lobby', round: 0,
  };
  rooms.set(code, room);
  return room;
}

function publish(room) {
  room.version++;
  room.touched = Date.now();
}

function seat(room, data) {
  check(room.phase === 'lobby', 409, 'Dit spel is al begonnen.');
  check(Number.isInteger(data.team) && room.teams[data.team], 400, 'Kies een team.');
  const name = typeof data.name === 'string' ? data.name.trim() : '';
  check(name.length >= 1 && name.length <= 24, 400, 'Vul een naam van 1 tot 24 tekens in.');
  check(room.players.size < 48, 409, 'Deze lobby zit vol.');
  const token = randomUUID();
  room.players.set(token, { name, team: data.team });
  publish(room);
  return token;
}

function refillDeck(room) {
  // Recycle only unawarded memes if the entire shuffled deck has been used.
  const earned = new Set(room.teams.flatMap(team => team.cards.map(card => card.title).filter(Boolean)));
  room.cards = shuffle(room.catalog.filter(card => !earned.has(card.title)));
}

function startRound(room) {
  if (!room.cards.length) refillDeck(room);
  room.round++;
  room.mode = modes[Math.floor((room.round - 1) / room.teams.length) % modes.length];
  room.phase = room.mode === 'draw' ? 'choose' : 'place';
  room.card = room.cards.pop();
  room.performer = null;
  room.roundTimeline = room.teams[room.turn].cards.slice();
  room.placements = [];
  room.deadline = null;
  room.result = null;
}

function insertionSlot(timeline, year) {
  const slot = timeline.findIndex(card => card.year >= year);
  return slot === -1 ? timeline.length : slot;
}

// Every slot that preserves nondecreasing chronological order is correct,
// including all gaps before, between and after cards with the same year.
function validSlots(timeline, year) {
  const slots = [];
  for (let slot = 0; slot <= timeline.length; slot++) {
    if ((slot === 0 || timeline[slot - 1].year <= year)
      && (slot === timeline.length || year <= timeline[slot].year)) slots.push(slot);
  }
  return slots;
}

function advanceDrawing(room) {
  if (room.phase !== 'drawing' || Date.now() < room.deadline) return;
  room.phase = 'place';
  room.deadline = null;
  publish(room);
}

function memeUrl(card) {
  if (!card) return null;
  const url = card.video ? 'https://www.youtube.com/watch?v=' + encodeURIComponent(card.video) : card.image || card.source;
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return ['https:', 'http:'].includes(parsed.protocol) ? parsed.href : null;
  } catch { return null; }
}

function mayShowMemeQr(room, token) {
  return room.mode === 'draw' && (room.phase === 'reveal'
    || (room.phase === 'prepare' && token === room.performer));
}

function resolveRound(room) {
  if (room.phase !== 'challenge' || Date.now() < room.deadline) return;
  const { year, title } = room.card;
  const correctSlots = validSlots(room.roundTimeline, year);
  const correctPlacements = room.placements.filter(placement => correctSlots.includes(placement.slot));
  // The original placement is first, followed by challenges in arrival order.
  // Award just one card, but refund every correct challenge.
  const winningPlacement = correctPlacements[0];
  const winner = winningPlacement?.team ?? null;
  room.result = { correctSlots, winner };
  for (const placement of correctPlacements) {
    if (placement.team !== room.turn) room.teams[placement.team].tokens++;
  }
  if (winner !== null) {
    const team = room.teams[winner];
    const awardedSlot = winner === room.turn ? winningPlacement.slot : insertionSlot(team.cards, year);
    team.cards.splice(awardedSlot, 0, { year, title });
    room.result.awardedSlot = awardedSlot;
    if (team.cards.length >= targetCards) room.winningTeam = winner;
  }
  room.phase = 'reveal';
  publish(room);
}

function view(room, token) {
  const you = room.players.get(token);
  const reveal = room.phase === 'reveal';
  const privateRound = room.mode === 'draw';
  const performer = room.players.get(room.performer);
  const isPerformer = Boolean(privateRound && performer && token === room.performer);
  const maySeePrompt = isPerformer && room.phase === 'prepare';
  const publicPrompt = room.mode === 'video' && ['place', 'challenge'].includes(room.phase);
  return {
    version: room.version, code: room.code, host: room.host === token,
    you, teams: room.teams.map(team => ({
      ...team, players: [...room.players.values()].filter(player => player.team === team.id)
        .map(player => player.name),
    })),
    phase: room.phase, turn: room.turn, round: room.round, mode: room.mode,
    targetCards, gameOver: room.winningTeam != null, winningTeam: room.winningTeam,
    performer: performer?.name, isPerformer,
    canShowMemeQr: Boolean(mayShowMemeQr(room, token) && memeUrl(room.card)),
    roundTimeline: room.roundTimeline, placements: room.placements,
    deadline: room.deadline, now: Date.now(),
    result: room.result,
    card: room.card && {
      video: reveal || publicPrompt || maySeePrompt ? room.card.video : undefined,
      image: reveal || publicPrompt || maySeePrompt ? room.card.image : undefined,
      source: reveal || publicPrompt || maySeePrompt ? room.card.source : undefined,
      title: reveal || publicPrompt || maySeePrompt ? room.card.title : undefined,
      year: reveal ? room.card.year : undefined,
    },
  };
}

async function action(room, token, data) {
  const host = room.host === token;
  const you = room.players.get(token);
  if (data.action === 'start') {
    check(host && room.phase === 'lobby', 409, 'Je kunt het spel nu niet starten.');
    check(room.teams.every(team => [...room.players.values()].filter(player => player.team === team.id).length >= 2),
      409, 'Elk team heeft minstens twee spelers nodig voor de tekenronde.');
    const cards = await catalog.load();
    // The host may have closed the lobby or another start may have finished during the fetch.
    check(rooms.get(room.code) === room && room.phase === 'lobby', 409, 'Je kunt het spel nu niet starten.');
    check(room.teams.every(team => [...room.players.values()].filter(player => player.team === team.id).length >= 2),
      409, 'Elk team heeft minstens twee spelers nodig voor de tekenronde.');
    check(cards.length > room.teams.length * (targetCards - 3), 409, 'Er zijn te weinig speelbare memes.');
    room.catalog = cards;
    refillDeck(room);
    room.turn = 0;
    startRound(room);
  } else {
    check(data.round === room.round, 409, 'Deze ronde is voorbij.');
    if (data.action === 'perform') {
      check(you?.team === room.turn && room.phase === 'choose' && !room.performer
        && room.mode === 'draw', 409, 'Je kunt de meme nu niet bekijken.');
      room.performer = token;
      room.phase = 'prepare';
    } else if (data.action === 'draw-start') {
      check(room.mode === 'draw' && room.phase === 'prepare' && token === room.performer,
        409, 'Alleen de tekenaar kan de tekentijd starten.');
      room.phase = 'drawing';
      room.deadline = Date.now() + drawingMs;
      const timer = setTimeout(() => advanceDrawing(room), drawingMs);
      timer.unref();
    } else if (data.action === 'next') {
      check(host && room.phase === 'reveal', 409, 'De volgende ronde is nog niet beschikbaar.');
      if (room.winningTeam == null) {
        room.turn = (room.turn + 1) % room.teams.length;
        startRound(room);
      } else {
        room.phase = 'finished';
      }
    } else {
      const timeline = room.roundTimeline;
      check(Number.isInteger(data.slot) && data.slot >= 0 && data.slot <= timeline?.length,
        400, 'Kies een vakje op de tijdlijn.');
      if (data.action === 'lock') {
        check(you && you.team === room.turn && room.phase === 'place', 409, 'Je team kan nu niet vastzetten.');
        if (room.mode === 'draw') {
          check(room.performer && token !== room.performer, 409, 'Laat een radende teamgenoot de kaart plaatsen.');
        }
        room.placements.push({ team: you.team, slot: data.slot });
        room.phase = 'challenge';
        room.deadline = Date.now() + challengeMs;
        const timer = setTimeout(() => resolveRound(room), challengeMs);
        timer.unref();
      } else if (data.action === 'move') {
        check(you && you.team !== room.turn && room.phase === 'challenge' && Date.now() < room.deadline,
          409, 'De herplaatstijd is voorbij of je team is aan de beurt.');
        check(!room.placements.some(placement => placement.team === you.team), 409, 'Je team heeft al herlegd.');
        const team = room.teams[you.team];
        check(team.tokens > 0, 409, 'Je team heeft geen herlegtokens meer.');
        check(!room.placements.some(placement => placement.slot === data.slot), 409, 'Dit vakje is al bezet.');
        team.tokens--;
        room.placements.push({ team: you.team, slot: data.slot });
      } else {
        throw new RequestError(400, 'Onbekende actie.');
      }
    }
  }
  publish(room);
}

setInterval(() => {
  const cutoff = Date.now() - lifetime;
  for (const [code, room] of rooms) if (room.touched < cutoff) rooms.delete(code);
}, 60_000).unref();

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const asset = assets.get(url.pathname);
    if (req.method === 'GET' && asset) return send(res, 200, ...asset);
    if (req.method === 'POST' && url.pathname === '/api/rooms') {
      const room = createRoom((await readJson(req)).count);
      return json(res, 201, { code: room.code, token: room.host });
    }

    const route = /^\/api\/rooms\/([A-Z2-9]{5})\/(join|state|action|qr|meme-qr|leave)$/.exec(url.pathname);
    check(route, 404, 'Deze pagina bestaat niet.');
    const [, code, endpoint] = route;
    const room = rooms.get(code);
    check(room, 404, 'Deze lobby bestaat niet meer.');
    if (req.method === 'POST' && endpoint === 'join') {
      return json(res, 201, { code, token: seat(room, await readJson(req)) });
    }
    if (req.method === 'GET' && endpoint === 'state' && url.searchParams.get('preview') === '1') {
      return json(res, 200, { phase: room.phase, teams: room.teams.map(({ id, color }) => ({ id, color })) });
    }
    const token = req.headers.authorization?.replace(/^Bearer /, '');
    check(token === room.host || room.players.has(token), 401, 'Je sessie is verlopen.');
    if (req.method === 'POST' && endpoint === 'leave') {
      if (room.phase === 'lobby') {
        if (token === room.host) rooms.delete(code);
        else {
          room.players.delete(token);
          publish(room);
        }
      }
      return json(res, 200, { ok: true });
    }
    if (req.method === 'GET' && endpoint === 'qr' && token === room.host) {
      const joinUrl = new URL(url.searchParams.get('url') || '', 'http://localhost');
      check(['http:', 'https:'].includes(joinUrl.protocol) && joinUrl.searchParams.get('join') === code
        && joinUrl.href.length <= 512, 400, 'Ongeldige uitnodigingslink.');
      const svg = await QRCode.toString(joinUrl.href, { type: 'svg', margin: 4, errorCorrectionLevel: 'M' });
      return send(res, 200, 'image/svg+xml', svg);
    }
    if (req.method === 'GET' && endpoint === 'meme-qr') {
      advanceDrawing(room);
      resolveRound(room);
      const link = memeUrl(room.card);
      check(Number(url.searchParams.get('round')) === room.round && link && mayShowMemeQr(room, token),
        403, 'Deze meme is nu niet beschikbaar.');
      const svg = await QRCode.toString(link, { type: 'svg', margin: 4, errorCorrectionLevel: 'M' });
      return send(res, 200, 'image/svg+xml', svg);
    }
    if (req.method === 'POST' && endpoint === 'action') {
      const data = await readJson(req);
      advanceDrawing(room);
      resolveRound(room);
      await action(room, token, data);
      return json(res, 200, view(room, token));
    }
    if (req.method === 'GET' && endpoint === 'state') {
      advanceDrawing(room);
      resolveRound(room);
      room.touched = Date.now();
      return json(res, 200, view(room, token));
    }
    throw new RequestError(404, 'Deze pagina bestaat niet.');
  } catch (error) {
    if (!error.status) console.error(error);
    if (!res.headersSent && !res.destroyed) {
      json(res, error.status || 500, { error: error.status ? error.message : 'Er ging iets mis.' });
    }
  }
});

server.listen(port, '0.0.0.0', () => console.log('Memester luistert op poort ' + server.address().port));
