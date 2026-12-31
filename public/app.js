const root = document.querySelector('#app');
const notice = document.querySelector('#notice');
const leave = document.querySelector('#leave');
const joinParam = new URLSearchParams(location.search).get('join')?.toUpperCase();
let session;
try { session = JSON.parse(sessionStorage.getItem('memester')); } catch { session = null; }
if (joinParam && session?.code !== joinParam) session = null;

let state = null;
let clockOffset = 0;
let selection = null;
let chosenCount = 2;
let preview = null;
let joinCode = joinParam || '';
let pending = false;
let noticeTimer;
let qrUrl;
let qrCode;
let renderedView;
let renderedRound;
let renderedPerformer;
let renderedPrivate;
let renderedPhase;
let memeQrKey;
let memeQrUrl;
let memeQrRequest;
const modes = ['video', 'draw'];
const modeLabels = ['Meme bekijken', 'Tekenen'];

function safe(value) {
  return String(value).replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
}

function tell(message) {
  notice.textContent = message;
  notice.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { notice.hidden = true; }, 5500);
}

async function request(path, { body, token, timeout = 5000, raw = false } = {}) {
  const response = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: {
      ...(body && { 'Content-Type': 'application/json' }),
      ...(token && { Authorization: 'Bearer ' + token }),
    },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
  if (raw && response.ok) return response.blob();
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error), { status: response.status });
  return data;
}

function endpoint(name) {
  return '/api/rooms/' + encodeURIComponent(session.code) + '/' + name;
}

function accept(next) {
  if (state && next.version < state.version) return;
  clockOffset = next.now - Date.now();
  if (!state || state.round !== next.round || state.phase !== next.phase) selection = null;
  const redraw = !state || next.version !== state.version;
  state = next;
  if (redraw) render();
}

function setSession(value) {
  session = value;
  state = null;
  selection = null;
  sessionStorage.setItem('memester', JSON.stringify(value));
  render();
}

async function poll() {
  const current = session;
  if (current) {
    try {
      const next = await request(endpoint('state'), { token: current.token });
      if (current === session) {
        accept(next);
        if (notice.textContent === 'Verbinding verbroken. We proberen opnieuw te verbinden.') notice.hidden = true;
      }
    } catch (error) {
      if (current === session) {
        if (error.status === 401 || error.status === 404) {
          clearSession();
          tell(error.message);
        } else {
          tell('Verbinding verbroken. We proberen opnieuw te verbinden.');
        }
      }
    }
  }
  setTimeout(poll, 280);
}

function clearSession() {
  sessionStorage.removeItem('memester');
  session = null;
  state = null;
  preview = null;
  joinCode = '';
  history.replaceState(null, '', '/');
  render();
}

function teamName(id) {
  return 'Team ' + (id + 1);
}

function home() {
  return `<section class="home">
    <div class="hero">
      <div class="hero-art" aria-hidden="true">
        <span class="art-card art-one">2010</span>
        <span class="art-card art-two">?</span>
        <span class="art-card art-three">2015</span>
      </div>
      <h1>Memester<span>.</span></h1>
      <p>Hoe goed ken jij het internet?<br>Leg memes op de juiste plek in de tijd.</p>
    </div>
    <div class="entry-grid">
      <form class="panel entry" id="host-form">
        <h2>Spel hosten</h2>
        <p>Open de lobby op je laptop.</p>
        <fieldset><legend>Aantal teams</legend><div class="count-options">
        ${[2, 3, 4, 5, 6].map(count => `<label><input type="radio" name="count" value="${count}"
          ${count === chosenCount ? 'checked' : ''}><span>${count}</span></label>`).join('')}
        </div></fieldset>
        <button class="primary" type="submit">Maak lobby <span aria-hidden="true">↗</span></button>
      </form>
      <form class="panel entry" id="code-form">
        <h2>Meespelen</h2>
        <p>Scan de QR-code of vul de lobbycode in.</p>
        <label for="code">Lobbycode</label>
        <input id="code" name="code" value="${safe(joinCode)}" placeholder="ABC23" maxlength="5"
          minlength="5" pattern="[A-Za-z2-9]{5}" autocapitalize="characters" autocomplete="off" required>
        <button class="secondary" type="submit">Ga naar lobby <span aria-hidden="true">→</span></button>
      </form>
    </div>
  </section>`;
}

function joinScreen() {
  return `<section class="panel join-screen">
    <p class="eyebrow">Lobby ${safe(joinCode)}</p>
    <h1>Kies je team.</h1>
    <form id="join-form">
      <label for="player-name">Jouw naam</label>
      <input id="player-name" name="name" maxlength="24" placeholder="Bijv. Sven" autocomplete="nickname" required>
      <fieldset><legend>Team</legend><div class="team-options">
        ${preview.teams.map(({ id, color }) => `<label class="team-${color}">
          <input type="radio" name="team" value="${id}" required><span><i></i>${teamName(id)}</span>
        </label>`).join('')}
      </div></fieldset>
      <button class="primary" type="submit">Doe mee <span aria-hidden="true">→</span></button>
      <button type="button" class="text-button" data-command="back">Andere lobbycode</button>
    </form>
  </section>`;
}

function inviteLink() {
  const url = new URL('/', location.origin);
  url.searchParams.set('join', session.code);
  return url.href;
}

function teamTiles(teams, showScore = false) {
  return `<div class="team-tiles">${teams.map(team => `<article class="team-tile team-${team.color}">
    <h3><i></i>${teamName(team.id)}${showScore ? `<span>${team.cards.length} / ${state.targetCards}</span>` : ''}</h3>
    <p>${team.players.length ? team.players.map(safe).join(', ') : 'Wacht op spelers'}</p>
  </article>`).join('')}</div>`;
}

function lobby() {
  const ready = state.teams.every(team => team.players.length >= 2);
  return `<section class="stage lobby">
    <div class="stage-title"><p class="eyebrow">Lobby ${state.code}</p>
      <h1>${state.host ? 'Verzamel je teams.' : 'Je zit in de lobby.'}</h1>
      <p>${state.host ? 'Laat spelers de QR-code scannen of de lobbycode invoeren.'
        : 'Je speelt in ' + teamName(state.you.team) + '. De host start zodra iedereen klaar is.'}</p>
    </div>
    <div class="lobby-grid ${state.host ? '' : 'solo'}">
      ${state.host ? `<section class="panel invite">
        <div class="qr">${qrCode === state.code && qrUrl ? `<img src="${qrUrl}" alt="QR-code om mee te doen">` : ''}</div>
        <div><p class="eyebrow">Lobbycode</p><p class="room-code">${state.code}</p>
        <button class="text-button" data-command="copy">Kopieer uitnodigingslink</button></div>
      </section>` : ''}
      <section class="panel roster"><h2>Teams</h2>${teamTiles(state.teams)}
        ${state.host ? `<button class="primary" data-command="start" ${ready ? '' : 'disabled'}>Start spel <span aria-hidden="true">→</span></button>
        ${ready ? '' : '<p class="hint">Elk team heeft minstens twee spelers nodig voor de tekenronde.</p>'}` : ''}
      </section>
    </div>
  </section>`;
}

function endScreen() {
  const highest = Math.max(...state.teams.map(team => team.cards.length));
  const winners = state.teams.filter(team => team.cards.length === highest).map(team => teamName(team.id));
  return `<section class="panel join-screen end-screen">
    <p class="eyebrow">Eindstand</p>
    <h1>${winners.length > 1 ? 'Gelijkspel!' : winners[0] + ' wint!'}</h1>
    <p>${winners.length > 1 ? winners.join(' en ') + ' eindigen bovenaan.' : 'Met ' + highest + ' kaarten op de tijdlijn.'}</p>
    ${teamTiles([...state.teams].sort((a, b) => b.cards.length - a.cards.length), true)}
    <button class="primary" data-command="back">Terug naar start</button>
  </section>`;
}

function yearCard(card, earned = false) {
  return `<div class="year-card ${earned ? 'earned' : ''}">
    <strong>${card.year}</strong><span>${safe(card.title || 'Startkaart')}</span></div>`;
}

function timeline() {
  const team = state.teams[state.turn];
  const you = state.you && state.teams[state.you.team];
  const cards = state.roundTimeline;
  const reveal = state.phase === 'reveal';
  const challenge = state.phase === 'challenge';
  const privateRound = state.mode === 'draw';
  const activeTeam = you?.id === team.id;
  const canPlace = state.phase === 'place' && activeTeam && !state.isPerformer && (!privateRound || state.performer);
  const hasPlaced = state.placements.some(placement => placement.team === you?.id);
  const canMove = challenge && you && you.id !== team.id && you.tokens > 0 && !hasPlaced;
  const slot = index => {
    const label = index === 0 ? 'Vóór ' + cards[0].year : index === cards.length
      ? 'Na ' + cards[index - 1].year
      : 'Tussen ' + cards[index - 1].year + ' en ' + cards[index].year;
    const placement = state.placements.find(attempt => attempt.slot === index);
    if (placement) {
      const owner = state.teams[placement.team];
      if (reveal && state.result.winner === owner.id && owner.id === team.id) return yearCard(state.card, true);
      const mark = reveal ? (state.result.correctSlots.includes(index) ? '✓' : '×') : '?';
      const kind = owner.id === team.id ? 'Oorspronkelijke kaart' : 'Herlegging';
      const description = `${kind} van ${teamName(owner.id)} — ${label}${reveal ? (mark === '✓' ? ', goed' : ', fout') : ''}`;
      return `<span class="slot placed-card team-${owner.color}" role="img"
        title="${description}" aria-label="${description}">${mark}</span>`;
    }
    if (canPlace || canMove) {
      const selected = canPlace && selection === index;
      return `<button class="slot ${selected ? 'active-slot' : ''}" data-slot="${index}" aria-label="${label}"
        aria-pressed="${selected}">${selected ? '?' : '+'}</button>`;
    }
    const correct = reveal && state.result.correctSlots.includes(index);
    return `<span class="slot ${correct ? 'right-slot' : ''}" title="${label}"
      aria-label="${label}${correct ? ', juiste plek' : ''}">${correct ? '✓' : '·'}</span>`;
  };
  let hint = 'Wacht tot ' + teamName(team.id) + ' de kaart vastzet.';
  if (canPlace) hint = 'Kies een vakje. Bij een gelijk jaartal mag je de kaart links of rechts naast dat jaar leggen.';
  if (state.phase === 'choose') hint = 'Kies eerst wie de meme tekent.';
  if (state.phase === 'prepare') hint = 'De tekenaar bekijkt de meme privé. De tijdlijn wordt na het tekenen actief.';
  if (state.phase === 'drawing') hint = 'De tekenaar heeft 30 seconden. Daarna mag het team de kaart plaatsen.';
  if (state.phase === 'place' && privateRound && activeTeam) {
    hint = state.isPerformer ? 'Je teamgenoten raden de meme en plaatsen de kaart.'
      : 'Raad hardop welke meme het is en kies de juiste plek. Bij hetzelfde jaartal mag links of rechts.';
  }
  if (challenge) {
    hint = 'Andere teams kunnen een vrij vakje kiezen.';
    if (canMove) hint = 'Tik op een vrij vakje om één herlegtoken in te zetten.';
    else if (you && you.id !== team.id) {
      hint = hasPlaced ? 'Je team heeft een kaart herlegd.' : 'Je team heeft geen herlegtokens meer.';
    }
  }
  if (reveal) {
    const { winner } = state.result;
    hint = winner === null ? 'Geen team heeft de kaart goed geplaatst.'
      : winner === team.id ? teamName(winner) + ' krijgt de kaart.'
      : teamName(winner) + ' krijgt de kaart en het herlegtoken terug.';
    if (you && hasPlaced && you.id !== team.id && winner !== you.id) {
      const attempt = state.placements.find(placement => placement.team === you.id);
      hint += state.result.correctSlots.includes(attempt.slot)
        ? ' Je team lag ook goed en krijgt het herlegtoken terug.'
        : ' Je team is het herlegtoken kwijt.';
    }
  }
  return `<section class="panel timeline-panel team-${team.color}">
    <div class="timeline-heading"><div><p class="eyebrow">Tijdlijn · ${team.cards.length} / ${state.targetCards} kaarten</p><h2><i></i>${teamName(team.id)}</h2></div>
      ${challenge || (state.phase === 'drawing' && !state.host) ? `<strong id="timer" class="timer" aria-label="${challenge ? 'Herlegtijd' : 'Tekentijd'} in seconden">${challenge ? 7 : 30}</strong>` : ''}
    </div>
    <p class="hint">${hint}</p>
    ${you ? `<p class="token-count team-${you.color}"><i></i>Herlegtokens van jouw team<strong>${you.tokens}</strong></p>` : ''}
    <div class="timeline" tabindex="0" aria-label="Kaarten en plaatsingsvakjes">
      ${cards.map((card, index) => slot(index) + yearCard(card)).join('')}
      ${slot(cards.length)}
    </div>
    ${canPlace ? `<button class="primary" data-command="lock" ${selection === null ? 'disabled' : ''}>Lock kaart <span aria-hidden="true">→</span></button>` : ''}
    ${reveal && state.host ? `<button class="primary" data-command="next">${state.gameOver ? 'Bekijk eindstand' : 'Volgende meme'} <span aria-hidden="true">→</span></button>` : ''}
  </section>`;
}

function awardedTimeline() {
  const winner = state.result?.winner;
  if (winner == null || winner === state.turn) return '';
  const team = state.teams[winner];
  return `<section class="panel awarded-timeline team-${team.color}">
    <h2><i></i> Tijdlijn ${teamName(winner)}</h2>
    <div class="timeline" tabindex="0" aria-label="Kaarten van ${teamName(winner)}">
      ${team.cards.map((card, index) => yearCard(card, index === state.result.awardedSlot)).join('')}
    </div>
  </section>`;
}

function videoControl({ embedded = false, autoplay = false } = {}) {
  if (state.card.image) {
    return `<div id="media">
      <img class="meme-image" src="${safe(state.card.image)}" alt="${safe(state.card.title)}"
        referrerpolicy="no-referrer">
      <a class="text-button media-link" href="${safe(state.card.image)}" target="_blank" rel="noopener noreferrer">Open afbeelding</a>
    </div>`;
  }
  if (!state.card.video) {
    return state.card.source ? `<a class="text-button media-link" href="${safe(state.card.source)}"
      target="_blank" rel="noopener noreferrer">Bekijk de meme</a>` : '';
  }
  const id = encodeURIComponent(state.card.video);
  const player = embedded
    ? `<iframe src="https://www.youtube-nocookie.com/embed/${id}?${autoplay ? 'autoplay=1&amp;mute=1&amp;' : ''}playsinline=1"
        title="Memeclip" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen></iframe>`
    : '<button class="secondary" data-command="video">▶ Speel clip af</button>';
  return `<div id="media">${player}
    <a class="text-button media-link" href="https://www.youtube.com/watch?v=${id}"
      target="_blank" rel="noopener noreferrer">Open op YouTube</a></div>`;
}

function memeQr() {
  if (!state.canShowMemeQr) return '';
  const onlyDrawer = state.mode === 'draw' && state.phase === 'prepare';
  return `<div class="meme-qr">
    <div class="qr"><img id="meme-qr-image" alt="QR-code naar deze meme" hidden></div>
    <p class="hint">${onlyDrawer ? 'Alleen de tekenaar mag deze QR-code scannen.' : 'Scan om de meme te bekijken.'}</p>
  </div>`;
}

function memePrompt() {
  if (state.phase === 'reveal') {
    const showPlayer = state.mode === 'video' && state.host;
    return `<h2>${safe(state.card.title)}</h2><p class="meme-year">${state.card.year}</p>${videoControl({ embedded: showPlayer })}${memeQr()}`;
  }
  if (state.mode === 'video') {
    return state.host
      ? `<h2>${safe(state.card.title)}</h2>${videoControl({ embedded: true, autoplay: true })}`
      : `<h2>${safe(state.card.title)}</h2><p class="hint">Bekijk de meme op het hoofdscherm en plaats hem in de tijdlijn.</p>`;
  }
  if (state.phase === 'choose') {
    if (state.you?.team === state.turn) {
      return `<p>Kies één tekenaar. Alleen diegene mag de meme bekijken.</p>
        <button class="secondary" data-command="perform">Ik ga tekenen</button>`;
    }
    return '<p>Het team dat aan de beurt is kiest een tekenaar.</p>';
  }
  if (state.phase === 'prepare') {
    if (state.isPerformer) {
      return `<h2>${safe(state.card.title)}</h2>${videoControl({ embedded: true, autoplay: true })}
        <p>Bekijk de meme privé, pak papier en start zodra je klaar bent.</p>
        <button class="primary" data-command="draw-start">Begin tekenen</button>${memeQr()}`;
    }
    return `<p>${safe(state.performer)} bekijkt de meme privé.</p><p>De timer start zodra de tekenaar op ‘Begin tekenen’ drukt.</p>`;
  }
  if (state.phase === 'drawing') {
    if (state.host) {
      return `<h2>${safe(state.performer)} tekent!</h2>
        <div class="drawing-countdown"><strong id="timer" class="timer host-drawing-timer" aria-label="Tekentijd in seconden">30</strong><p>Seconden over</p></div>
        <p>Na de tekentijd mag het team de meme raden en plaatsen.</p>`;
    }
    return state.isPerformer
      ? '<h2>Teken nu!</h2><p>Je hebt 30 seconden om de meme op papier te tekenen.</p>'
      : `<h2>${safe(state.performer)} tekent!</h2><p>Bekijk de tekening en probeer de meme te raden.</p>`;
  }
  return state.isPerformer
    ? '<h2>Tijd is om!</h2><p>Laat je teamgenoten raden en de kaart plaatsen.</p>'
    : '<h2>Tijd is om!</h2><p>Welke meme is het? Raad hardop en plaats de kaart in de tijdlijn.</p>';
}

function game() {
  const reveal = state.phase === 'reveal';
  const mode = modes.indexOf(state.mode);
  const turnInMode = (state.round - 1) % state.teams.length + 1;
  return `<section class="stage game">
    <div class="stage-title"><p class="eyebrow">Ronde ${Math.floor((state.round - 1) / state.teams.length) + 1} · ${modeLabels[mode]}</p>
      <h1>${state.you?.team === state.turn ? 'Jouw team is aan de beurt.' : teamName(state.turn) + ' is aan de beurt.'}</h1>
      <p>Beurt ${turnInMode} / ${state.teams.length} · Eerste team met ${state.targetCards} kaarten wint</p>
    </div>
    <div class="game-grid ${state.host ? 'host-game-grid' : ''}">
      <section class="panel meme-panel ${reveal ? 'revealed' : ''}">
        <p class="eyebrow">${reveal ? (state.result.winner === null ? 'Verkeerd geplaatst' : 'Goed geplaatst') : state.isPerformer && state.phase === 'prepare' ? 'Privé voor jou' : 'De meme'}</p>
        ${memePrompt()}
      </section>
      <div>${timeline()}${reveal ? awardedTimeline() : ''}</div>
    </div>
  </section>`;
}

function render() {
  leave.hidden = !session;
  const activeGame = state && ['choose', 'prepare', 'drawing', 'place', 'challenge', 'reveal'].includes(state.phase);
  const sameRound = activeGame && renderedView === 'game' && renderedRound === state.round;
  const scroll = sameRound ? root.querySelector('.timeline').scrollLeft : 0;
  const preserveMedia = state?.mode === 'video' && renderedPhase === 'place' && state.phase === 'challenge';
  if (sameRound && state.phase !== 'reveal' && (renderedPhase === state.phase || preserveMedia)
    && renderedPerformer === state.performer && renderedPrivate === state.isPerformer) {
    const panel = root.querySelector('.timeline-panel');
    const next = document.createElement('template');
    next.innerHTML = timeline();
    const nextPanel = next.content.firstElementChild;
    const currentRow = panel.querySelector('.timeline');
    const nextRow = nextPanel.querySelector('.timeline');
    // Keep the scroll container and unchanged cards mounted during the countdown.
    for (const [index, item] of [...currentRow.children].entries()) {
      const replacement = nextRow.children[index];
      if (!item.isEqualNode(replacement)) {
        const focused = item === document.activeElement;
        const updated = replacement.cloneNode(true);
        item.replaceWith(updated);
        if (focused) (updated.matches('button') ? updated : currentRow).focus({ preventScroll: true });
      }
    }
    // Update the controls around the live row without detaching it.
    while (currentRow.previousElementSibling) currentRow.previousElementSibling.remove();
    while (currentRow.nextElementSibling) currentRow.nextElementSibling.remove();
    while (nextPanel.firstElementChild !== nextRow) currentRow.before(nextPanel.firstElementChild);
    currentRow.after(...[...nextPanel.children].slice(1));
  } else {
    root.innerHTML = session ? (!state ? '<p class="loading">Lobby laden…</p>'
      : activeGame ? game() : state.phase === 'finished' ? endScreen() : lobby())
      : preview ? joinScreen() : home();
  }
  if (sameRound) root.querySelector('.timeline').scrollLeft = scroll;
  renderedView = activeGame ? 'game' : state?.phase;
  renderedRound = state?.round;
  renderedPerformer = state?.performer;
  renderedPrivate = state?.isPerformer;
  renderedPhase = state?.phase;
  syncMemeQr();
  if (state?.host && state.phase === 'lobby' && qrCode !== state.code) loadQr();
  updateTimer();
}

async function loadQr() {
  const current = session;
  qrCode = current.code;
  if (qrUrl) URL.revokeObjectURL(qrUrl);
  qrUrl = null;
  try {
    const image = await request(endpoint('qr') + '?url=' + encodeURIComponent(inviteLink()), {
      token: current.token, raw: true,
    });
    if (current !== session) return;
    qrUrl = URL.createObjectURL(image);
    render();
  } catch {
    if (current === session) tell('De QR-code kon niet laden. Gebruik de lobbycode.');
  }
}

function syncMemeQr() {
  const img = document.querySelector('#meme-qr-image');
  const key = img && session && state?.canShowMemeQr ? session.token + ':' + state.round : null;
  if (key !== memeQrKey) {
    if (memeQrUrl) URL.revokeObjectURL(memeQrUrl);
    memeQrKey = key;
    memeQrUrl = null;
    memeQrRequest = null;
  }
  if (!key) return;
  if (memeQrUrl) {
    if (img.src !== memeQrUrl) img.src = memeQrUrl;
    img.hidden = false;
    return;
  }
  if (memeQrRequest) return;
  const marker = {};
  memeQrRequest = marker;
  request(endpoint('meme-qr') + '?round=' + state.round, { token: session.token, raw: true })
    .then(image => {
      if (memeQrRequest !== marker || memeQrKey !== key) return;
      memeQrUrl = URL.createObjectURL(image);
      syncMemeQr();
    })
    .catch(() => {
      if (memeQrRequest !== marker) return;
      const current = document.querySelector('#meme-qr-image');
      if (current) current.parentElement.textContent = 'QR-code niet beschikbaar';
    })
    .finally(() => { if (memeQrRequest === marker) memeQrRequest = null; });
}

function updateTimer() {
  const timer = document.querySelector('#timer');
  if (!timer) return;
  const seconds = Math.max(0, Math.ceil((state.deadline - Date.now() - clockOffset) / 1000));
  timer.textContent = seconds;
  timer.style.setProperty('--progress', (seconds / (state.phase === 'drawing' ? 30 : 7)) * 100 + '%');
}

async function openJoin(code) {
  joinCode = code.toUpperCase();
  preview = await request('/api/rooms/' + encodeURIComponent(joinCode) + '/state?preview=1');
  if (preview.phase !== 'lobby') {
    preview = null;
    throw new Error('Dit spel is al begonnen.');
  }
  render();
  document.querySelector('#player-name')?.focus();
}

async function guarded(callback, button) {
  if (pending) return;
  pending = true;
  if (button) button.disabled = true;
  try { await callback(); } catch (error) { tell(error.message); }
  finally {
    pending = false;
    if (button?.isConnected) button.disabled = false;
  }
}

root.addEventListener('submit', event => {
  event.preventDefault();
  const form = event.target;
  const data = new FormData(form);
  guarded(async () => {
    if (form.id === 'code-form') return openJoin(String(data.get('code')).trim());
    if (form.id === 'host-form') {
      chosenCount = Number(data.get('count'));
      return setSession(await request('/api/rooms', { body: { count: chosenCount } }));
    }
    setSession(await request('/api/rooms/' + encodeURIComponent(joinCode) + '/join', {
      body: { name: data.get('name'), team: Number(data.get('team')) },
    }));
  }, event.submitter);
});

function playVideo() {
  const media = document.querySelector('#media');
  const iframe = document.createElement('iframe');
  iframe.src = 'https://www.youtube-nocookie.com/embed/' + encodeURIComponent(state.card.video) + '?autoplay=1';
  iframe.title = 'Memeclip';
  iframe.allow = 'autoplay; encrypted-media; picture-in-picture';
  iframe.allowFullscreen = true;
  media.querySelector('button').replaceWith(iframe);
}

function sendAction(action, slot, button) {
  const current = session;
  return guarded(async () => {
    const next = await request(endpoint('action'), {
      token: current.token, body: { action, round: state.round, slot },
    });
    if (current === session) accept(next);
  }, button);
}

root.addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button) return;
  if (button.dataset.slot !== undefined) {
    const slot = Number(button.dataset.slot);
    if (state.phase === 'place') {
      selection = slot;
      render();
    } else if (state.phase === 'challenge') {
      sendAction('move', slot, button);
    }
    return;
  }
  const command = button.dataset.command;
  if (command === 'back') clearSession();
  else if (command === 'video') playVideo();
  else if (command === 'copy') {
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(inviteLink()).then(() => tell('Uitnodigingslink gekopieerd.'))
        .catch(() => window.prompt('Kopieer de uitnodigingslink', inviteLink()));
    } else window.prompt('Kopieer de uitnodigingslink', inviteLink());
  } else if (['start', 'next', 'lock', 'perform', 'draw-start'].includes(command)) {
    sendAction(command, command === 'lock' ? selection : undefined, button);
  }
});

leave.addEventListener('click', () => {
  if (!confirm('Wil je deze lobby verlaten?')) return;
  guarded(async () => {
    if (state?.phase === 'lobby') {
      await request(endpoint('leave'), { body: {}, token: session.token });
    }
    clearSession();
  }, leave);
});

render();
if (joinParam && !session) openJoin(joinParam).catch(error => tell(error.message));
setInterval(updateTimer, 120);
poll();
