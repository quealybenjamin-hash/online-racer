import { io } from 'socket.io-client';
import { RaceGame } from './game.js';
import { TRACKS } from './tracks.js';
import { AUTOPILOT, CAR_COLORS, CLIENT_CONFIG, getServerUrl } from './config.js';
import './style.css';

const $ = (id) => document.getElementById(id);
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const screens = {
  home: $('screen-home'),
  track: $('screen-track'),
  online: $('screen-online'),
  lobby: $('screen-lobby'),
  results: $('screen-results'),
};

const app = {
  screen: 'home',
  mode: 'menu',
  serverUrl: getServerUrl(),
  connected: false,
  serverOnline: false,
  room: null,
  myId: null,
  playerName: readStore('neon-name') || 'Racer',
  selectedColor: clamp(Number(readStore('neon-color')) || 0, 0, 3),
  practiceTrack: 'neon-loop',
  resultsMode: 'practice',
};

let countdownState = null;

let socket = null;
let serverOffset = 0;
let lastOrderKey = '';
let toastTimer = null;
let healthToken = 0;
let creating = false;
const keys = new Set();
const touchState = { left: false, right: false, gas: false, brake: false };

function readStore(key) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStore(key, value) {
  try {
    window.localStorage.setItem(key, String(value));
  } catch {
    /* private browsing */
  }
}

function escapeHtml(text) {
  return String(text).replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]
  );
}

function formatTime(seconds) {
  if (seconds == null || !Number.isFinite(seconds)) return '–';
  const value = Math.max(0, seconds);
  const minutes = Math.floor(value / 60);
  const rest = value - minutes * 60;
  return `${minutes}:${rest.toFixed(1).padStart(4, '0')}`;
}

function hexColor(color) {
  return `#${Number(color).toString(16).padStart(6, '0')}`;
}

// ---------------------------------------------------------------- game

const game = new RaceGame($('scene'), {
  onHud: (info) => updateHud(info),
  onState: (state) => {
    if (app.mode === 'online' && socket?.connected) socket.emit('race:state', state);
  },
  onLap: ({ lap, lapTime }) => {
    showToast(`Lap ${lap} · ${formatTime(lapTime)}`);
  },
  onFinish: (info) => handleLocalFinish(info),
});

game.setClockOffset(serverOffset);

// ---------------------------------------------------------------- UI helpers

function showScreen(name) {
  for (const [key, element] of Object.entries(screens)) {
    element.classList.toggle('hidden', key !== name);
  }
  app.screen = name || 'race';
}

function setServerStatus(kind, text) {
  const status = $('server-status');
  status.classList.remove('checking', 'online', 'offline');
  status.classList.add(kind);
  $('server-status-text').textContent = text;
}

function showOnlineError(message) {
  const element = $('online-error');
  element.textContent = message || '';
  element.classList.toggle('hidden', !message);
}

function hideOnlineError() {
  showOnlineError('');
}

function showToast(message, duration = 2300) {
  const element = $('toast');
  element.textContent = message;
  element.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => element.classList.add('hidden'), duration);
}

function hideRaceUi() {
  $('hud').classList.add('hidden');
  $('touch').classList.add('hidden');
  clearCountdown();
}

function isTouchDevice() {
  return navigator.maxTouchPoints > 0 || window.matchMedia('(pointer: coarse)').matches;
}

function enterRaceUi() {
  for (const element of Object.values(screens)) element.classList.add('hidden');
  $('hud').classList.remove('hidden');
  $('touch').classList.toggle('hidden', !isTouchDevice());
  $('toast').classList.add('hidden');
  app.screen = 'race';
}

function clearCountdown() {
  if (countdownState?.raf) cancelAnimationFrame(countdownState.raf);
  countdownState = null;
  $('countdown').classList.add('hidden');
  $('countdown').classList.remove('go');
  $('countdown-text').textContent = '';
}

function startCountdown(ms) {
  clearCountdown();
  const wrap = $('countdown');
  const text = $('countdown-text');
  wrap.classList.remove('hidden');
  wrap.classList.remove('go');
  const startAt = performance.now() + ms;
  text.textContent = String(Math.max(1, Math.ceil(ms / 1000)));
  const state = { startAt, raf: 0 };
  countdownState = state;
  const setText = (value) => {
    if (text.textContent !== value) text.textContent = value;
  };

  // Use the render loop, not setInterval: background tabs throttle timers and
  // could skip straight from "3" to an empty screen.
  const tick = () => {
    if (countdownState !== state) return;
    const left = state.startAt - performance.now();
    if (left > 0) {
      setText(String(Math.ceil(left / 1000)));
      wrap.classList.remove('go');
      state.raf = requestAnimationFrame(tick);
    } else if (left > -850) {
      setText('GO!');
      wrap.classList.add('go');
      state.raf = requestAnimationFrame(tick);
    } else {
      clearCountdown();
    }
  };
  state.raf = requestAnimationFrame(tick);
}

function updateHud(info) {
  if (!info || app.screen !== 'race') return;
  $('hud-lap').textContent = `${Math.min(info.lap + 1, info.laps)}/${info.laps}`;
  $('hud-pos').textContent = info.place ? `P${info.place}/${info.totalPlayers}` : '–';
  $('hud-time').textContent = formatTime(info.time);
  $('hud-best').textContent = info.bestLap != null ? formatTime(info.bestLap) : '–';
  $('hud-speed').textContent = String(Math.round(info.speedKmh));
  renderOrder(info.standings);
}

function renderOrder(standings) {
  if (!standings) return;
  const key = standings.map((entry) => `${entry.id}:${entry.place}:${entry.finished}`).join('|');
  if (key === lastOrderKey) return;
  lastOrderKey = key;
  $('race-order').innerHTML = standings
    .map(
      (entry) =>
        `<div class="${entry.isLocal ? 'local' : ''}">${entry.place}. ${escapeHtml(entry.name)}${
          entry.finished ? ' ✓' : ''
        }</div>`
    )
    .join('');
}

// ---------------------------------------------------------------- menus

function buildTrackGrid() {
  const grid = $('track-grid');
  grid.innerHTML = '';
  for (const def of TRACKS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'track-card';
    button.dataset.track = def.id;
    button.style.setProperty('--c1', hexColor(def.palette[0]));
    button.style.setProperty('--c2', hexColor(def.palette[1]));
    button.innerHTML = `
      <span class="track-art">${trackSvg(def)}</span>
      <strong>${escapeHtml(def.name)}</strong>
      <span class="track-meta">${escapeHtml(def.blurb)}</span>
      <span class="track-len">${def.length} M</span>
    `;
    button.addEventListener('click', () => startPractice(def.id));
    grid.appendChild(button);
  }
}

function trackSvg(def) {
  const xs = def.points.map((point) => point[0]);
  const zs = def.points.map((point) => point[1]);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minZ = Math.min(...zs);
  const maxZ = Math.max(...zs);
  const span = Math.max(maxX - minX, maxZ - minZ) || 1;
  const pad = 10;
  const scale = (72 - pad * 2) / span;
  const points = def.points
    .map(([x, z]) => {
      const px = pad + (x - minX) * scale + (72 - pad * 2 - (maxX - minX) * scale) / 2;
      const py = pad + (z - minZ) * scale + (72 - pad * 2 - (maxZ - minZ) * scale) / 2;
      return `${px.toFixed(1)},${py.toFixed(1)}`;
    })
    .join(' ');
  const color = hexColor(def.palette[1]);
  return `<svg viewBox="0 0 72 72" aria-hidden="true">
    <polygon points="${points}" fill="none" stroke="${color}" stroke-opacity="0.22" stroke-width="9" stroke-linejoin="round"/>
    <polygon points="${points}" fill="none" stroke="${color}" stroke-width="2.6" stroke-linejoin="round"/>
  </svg>`;
}

function buildColorSwatches() {
  const row = $('color-row');
  row.innerHTML = '';
  CAR_COLORS.forEach((color, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `swatch${index === app.selectedColor ? ' selected' : ''}`;
    button.style.setProperty('--sw', color.css);
    button.setAttribute('aria-label', color.name);
    button.addEventListener('click', () => {
      app.selectedColor = index;
      writeStore('neon-color', index);
      buildColorSwatches();
    });
    row.appendChild(button);
  });
}

function goHome() {
  app.mode = 'menu';
  app.room = null;
  game.endToMenu();
  hideRaceUi();
  showScreen('home');
  lastOrderKey = '';
  $('race-order').innerHTML = '';
}

function openTrackSelect() {
  showScreen('track');
}

function openOnline() {
  showScreen('online');
  $('input-name').value = app.playerName;
  buildColorSwatches();
  hideOnlineError();
  ensureSocket();
  checkServerHealth();
}

// ---------------------------------------------------------------- server health

async function checkServerHealth() {
  const token = ++healthToken;
  const started = Date.now();
  setServerStatus('checking', 'Waking server…');
  while (token === healthToken && Date.now() - started < CLIENT_CONFIG.healthTimeoutMs) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const response = await fetch(`${app.serverUrl}/health`, {
        cache: 'no-store',
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (response.ok) {
        const data = await response.json().catch(() => null);
        if (data?.ok && token === healthToken) {
          app.serverOnline = true;
          setServerStatus('online', 'Server online');
          return;
        }
      }
    } catch {
      /* server is waking up */
    }
    if (token !== healthToken) return;
    const seconds = Math.round((Date.now() - started) / 1000);
    setServerStatus('checking', `Waking server… ${seconds}s`);
    await sleep(2500);
  }
  if (token === healthToken) {
    app.serverOnline = false;
    setServerStatus('offline', 'Server is asleep. Try again.');
  }
}

// ---------------------------------------------------------------- socket

function serverNow() {
  return Date.now() + serverOffset;
}

function ensureSocket() {
  if (socket) return socket;
  if (!app.connected) setServerStatus('checking', 'Waking server…');
  socket = io(app.serverUrl || undefined, {
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionAttempts: 10,
    timeout: 8000,
  });

  socket.on('connect', async () => {
    app.connected = true;
    app.myId = socket.id;
    if (app.screen === 'online') setServerStatus('online', 'Server online');
    hideOnlineError();
    await syncClock();
  });

  socket.on('connect_error', () => {
    app.connected = false;
    if (app.screen === 'online') setServerStatus('checking', 'Waking server…');
  });

  socket.on('disconnect', () => {
    app.connected = false;
    if (app.mode === 'online') {
      showToast('Connection lost');
      setTimeout(() => {
        if (!socket?.connected && app.mode === 'online') {
          app.mode = 'menu';
          app.room = null;
          game.endToMenu();
          hideRaceUi();
          showScreen('home');
        }
      }, 2000);
    }
  });

  socket.on('room:state', onRoomState);
  socket.on('race:start', onRaceStart);
  socket.on('race:snapshot', (message) => {
    if (app.mode !== 'online') return;
    game.applySnapshot(message.states, message.serverTime);
  });
  socket.on('race:playerFinished', (message) => {
    game.setFinishPlace(message.id, message.place);
    if (message.id === app.myId) showToast(`You finished P${message.place}`);
    else showToast(`${message.name} finished P${message.place}`);
  });
  socket.on('race:playerLeft', (message) => {
    game.removeCar(message.id);
    showToast(`${message.name} left the race`);
    lastOrderKey = '';
  });
  socket.on('race:results', (message) => {
    if (app.mode === 'online') showOnlineResults(message.results || []);
  });
  socket.on('you:host', () => {
    if (app.screen === 'lobby' && app.room) {
      renderLobby();
      showToast('You are the host now');
    }
  });
  socket.on('room:closed', () => {
    if (app.mode === 'online') {
      showToast('Room closed');
      leaveRoomToMenu();
    }
  });

  return socket;
}

async function syncClock() {
  if (!socket) return;
  const samples = [];
  for (let i = 0; i < 3; i++) {
    const t0 = Date.now();
    const reply = await new Promise((resolve) => {
      let done = false;
      const timer = setTimeout(() => {
        if (!done) {
          done = true;
          resolve(null);
        }
      }, 2500);
      socket.emit('time:sync', t0, (response) => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          resolve(response || null);
        }
      });
    });
    const t1 = Date.now();
    if (reply && typeof reply.serverTime === 'number') {
      samples.push({ offset: reply.serverTime - (t0 + (t1 - t0) / 2), rtt: t1 - t0 });
    }
  }
  samples.sort((a, b) => a.rtt - b.rtt);
  if (samples.length) {
    serverOffset = samples[0].offset;
    game.setClockOffset(serverOffset);
  }
}

function saveIdentity() {
  const name = $('input-name').value.trim().slice(0, 14) || 'Racer';
  app.playerName = name;
  writeStore('neon-name', name);
}

function createRoom() {
  if (creating) return;
  saveIdentity();
  hideOnlineError();
  const active = ensureSocket();
  if (!active.connected) {
    showOnlineError('Still connecting. The server may be waking up — try again in a moment.');
    checkServerHealth();
    return;
  }
  creating = true;
  $('btn-create').disabled = true;
  active.timeout(9000).emit(
    'room:create',
    { name: app.playerName, color: app.selectedColor },
    (error, response) => {
      creating = false;
      $('btn-create').disabled = false;
      if (error) {
        showOnlineError('No answer from the server. It may be asleep. Try again.');
        return;
      }
      if (!response?.ok) {
        showOnlineError(response?.error || 'Could not create the room.');
        return;
      }
      enterLobby(response.room);
    }
  );
}

function joinRoom() {
  saveIdentity();
  hideOnlineError();
  const code = $('input-code').value.trim().toUpperCase();
  if (code.length < 4) {
    showOnlineError('Enter the 4-letter room code.');
    return;
  }
  const active = ensureSocket();
  if (!active.connected) {
    showOnlineError('Still connecting. The server may be waking up — try again in a moment.');
    checkServerHealth();
    return;
  }
  $('btn-join').disabled = true;
  active.timeout(9000).emit(
    'room:join',
    { code, name: app.playerName, color: app.selectedColor },
    (error, response) => {
      $('btn-join').disabled = false;
      if (error) {
        showOnlineError('No answer from the server. Try again.');
        return;
      }
      if (!response?.ok) {
        showOnlineError(response?.error || 'Could not join the room.');
        return;
      }
      enterLobby(response.room);
    }
  );
}

// ---------------------------------------------------------------- lobby

function enterLobby(room) {
  app.room = room;
  app.myId = socket?.id || app.myId;
  app.mode = 'online';
  lastOrderKey = '';
  hideRaceUi();
  if (!game.track || game.track.def.id !== room.trackId || game.cars.size) {
    game.loadTrack(room.trackId);
  }
  renderLobby();
  showScreen('lobby');
}

function onRoomState(room) {
  const previous = app.room;
  app.room = room;
  if (socket?.id) app.myId = socket.id;

  if (room.phase === 'lobby' && (app.screen === 'lobby' || app.screen === 'results')) {
    if (app.screen === 'results') {
      enterLobby(room);
      return;
    }
    if (game.track && game.track.def.id !== room.trackId && game.cars.size === 0) {
      game.loadTrack(room.trackId);
      if (previous && previous.hostId !== room.hostId && room.hostId === app.myId) {
        showToast('You are the host now');
      }
    }
    renderLobby();
  }
}

function renderLobby() {
  const room = app.room;
  if (!room) return;
  $('lobby-code').textContent = room.code;
  $('lobby-count').textContent = `${room.players.length}/4`;
  const isHost = room.hostId === app.myId;

  const list = $('lobby-players');
  list.innerHTML = room.players
    .map((player) => {
      const isYou = player.id === app.myId;
      return `<li style="--pc:${hexColor(CAR_COLORS[player.color % CAR_COLORS.length].hex)}">
        <span class="tick"></span>
        <span>${escapeHtml(player.name)}</span>
        ${isYou ? '<span class="you">you</span>' : ''}
        ${player.id === room.hostId ? '<span class="host">host</span>' : ''}
      </li>`;
    })
    .join('');

  const tracks = $('lobby-tracks');
  tracks.innerHTML = '';
  for (const def of TRACKS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = def.id === room.trackId ? 'selected' : '';
    button.style.setProperty('--c1', hexColor(def.palette[0]));
    button.textContent = def.name;
    button.disabled = !isHost;
    button.addEventListener('click', () => {
      if (!isHost || !socket) return;
      socket.emit('lobby:track', { trackId: def.id });
    });
    tracks.appendChild(button);
  }

  $('btn-start').classList.toggle('hidden', !isHost);
  $('lobby-wait').classList.toggle('hidden', isHost);
  $('btn-start').disabled = room.players.length < 1;
}

function leaveRoomToMenu() {
  healthToken++;
  if (socket) {
    try {
      socket.emit('room:leave');
      socket.disconnect();
    } catch {
      /* already closed */
    }
    socket = null;
  }
  app.connected = false;
  app.room = null;
  app.myId = null;
  app.mode = 'menu';
  game.endToMenu();
  hideRaceUi();
  showScreen('home');
  lastOrderKey = '';
  $('race-order').innerHTML = '';
}

// ---------------------------------------------------------------- races

function startPractice(trackId) {
  app.mode = 'practice';
  app.practiceTrack = trackId;
  game.loadTrack(trackId);
  game.setAutopilot(AUTOPILOT);
  game.addCar('local', {
    name: app.playerName || 'You',
    color: CAR_COLORS[app.selectedColor % CAR_COLORS.length].hex,
    local: true,
    spawnIndex: 0,
    spawnCount: 1,
  });
  game.startRace({ laps: CLIENT_CONFIG.practiceLaps, startInMs: 3000, mode: 'practice' });
  enterRaceUi();
  startCountdown(3000);
}

function onRaceStart(message) {
  if (!socket) return;
  const players = Array.isArray(message.players) ? message.players : [];
  app.mode = 'online';
  app.myId = socket.id;
  lastOrderKey = '';
  $('race-order').innerHTML = '';
  game.loadTrack(message.trackId);
  game.setAutopilot(AUTOPILOT);

  players.forEach((player, index) => {
    game.addCar(player.id, {
      name: player.name,
      color: CAR_COLORS[player.color % CAR_COLORS.length].hex,
      local: player.id === app.myId,
      spawnIndex: index,
      spawnCount: players.length,
    });
  });

  const delay = clamp(message.startAt - serverNow(), 0, 12000);
  game.startRace({ laps: message.laps, startInMs: delay, mode: 'online' });
  enterRaceUi();
  startCountdown(delay);
}

function handleLocalFinish(info) {
  if (app.mode === 'online') {
    if (socket?.connected) {
      socket.emit('race:finish', { time: info.time, bestLap: info.bestLap });
    }
    showToast('Finished! Waiting for the results…', 4000);
  } else {
    showPracticeResults(info);
  }
}

function showPracticeResults(info) {
  app.resultsMode = 'practice';
  const results = [
    {
      id: 'local',
      name: app.playerName || 'You',
      color: CAR_COLORS[app.selectedColor % CAR_COLORS.length].hex,
      place: 1,
      time: info.time,
      bestLap: info.bestLap,
    },
  ];
  renderResults(results, {
    title: 'Race complete',
    note: info.bestLap != null ? `Best lap ${formatTime(info.bestLap)}.` : '',
    online: false,
  });
}

function showOnlineResults(results) {
  app.resultsMode = 'online';
  const isHost = app.room?.hostId === app.myId;
  const mine = results.find((entry) => entry.id === app.myId);
  let note = '';
  if (mine) {
    note = mine.finished
      ? `You finished P${mine.place} in ${formatTime(mine.time)}.`
      : 'You did not finish this race.';
  }
  if (!isHost) note += ' Waiting for the host to start another race.';
  renderResults(results, { title: 'Race results', note: note.trim(), online: true });
}

function renderResults(results, { title, note, online }) {
  app.resultsMode = online ? 'online' : 'practice';
  const isHost = app.room?.hostId === app.myId;

  $('results-title').textContent = title;
  $('results-note').textContent = note || '';
  $('results-list').innerHTML = results
    .map((entry, index) => {
      const color = CAR_COLORS[(entry.color ?? 0) % CAR_COLORS.length].hex;
      const place = entry.place ?? index + 1;
      return `<li class="${entry.id === app.myId || entry.id === 'local' ? 'local' : ''}" style="--pc:${hexColor(color)}">
        <span class="place">${place}</span>
        <span class="dot"></span>
        <span class="name">${escapeHtml(entry.name)}</span>
        <span class="time">${entry.time != null ? formatTime(entry.time) : 'DNF'}</span>
      </li>`;
    })
    .join('');

  const again = $('btn-again');
  const canAgain = !online || isHost;
  again.classList.toggle('hidden', !canAgain);
  again.textContent = online ? 'Return to lobby' : 'Race again';
  again.disabled = false;
  $('btn-results-main').textContent = online ? 'Leave room' : 'Back to menu';

  hideRaceUi();
  showScreen('results');
}

// ---------------------------------------------------------------- input

function applyInput() {
  const keySteer = (keys.has('arrowright') || keys.has('d') ? 1 : 0) - (keys.has('arrowleft') || keys.has('a') ? 1 : 0);
  const touchSteer = (touchState.right ? 1 : 0) - (touchState.left ? 1 : 0);
  const keyGas = keys.has('arrowup') || keys.has('w') ? 1 : 0;
  const keyBrake = keys.has('arrowdown') || keys.has('s') || keys.has(' ') ? 1 : 0;
  game.setInput({
    steer: clamp(keySteer + touchSteer, -1, 1),
    throttle: keyGas || touchState.gas ? 1 : 0,
    brake: keyBrake || touchState.brake ? 1 : 0,
  });
}

function bindInput() {
  window.addEventListener('keydown', (event) => {
    if (event.target instanceof HTMLInputElement) return;
    const key = event.key.toLowerCase();
    if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(key)) event.preventDefault();
    if (key === 'r' && app.mode !== 'menu') {
      game.resetLocal();
      showToast('Car reset');
      return;
    }
    keys.add(key);
    applyInput();
  });
  window.addEventListener('keyup', (event) => {
    keys.delete(event.key.toLowerCase());
    applyInput();
  });
  window.addEventListener('blur', () => {
    keys.clear();
    applyInput();
  });

  document.querySelectorAll('[data-control]').forEach((button) => {
    const control = button.dataset.control;
    const set = (on) => {
      touchState[control] = on;
      button.classList.toggle('pressed', on);
      applyInput();
    };
    button.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      try {
        button.setPointerCapture(event.pointerId);
      } catch {
        /* synthetic pointer */
      }
      set(true);
    });
    button.addEventListener('pointerup', (event) => {
      event.preventDefault();
      set(false);
    });
    button.addEventListener('pointercancel', () => set(false));
    button.addEventListener('lostpointercapture', () => set(false));
    button.addEventListener('contextmenu', (event) => event.preventDefault());
  });
}

function bindUi() {
  $('btn-practice').addEventListener('click', openTrackSelect);
  $('btn-online').addEventListener('click', openOnline);
  document.querySelectorAll('[data-back]').forEach((button) => {
    button.addEventListener('click', goHome);
  });
  $('btn-create').addEventListener('click', createRoom);
  $('btn-join').addEventListener('click', joinRoom);
  $('input-code').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') joinRoom();
  });
  $('btn-start').addEventListener('click', () => {
    if (!socket) return;
    $('btn-start').disabled = true;
    socket.timeout(5000).emit('lobby:start', {}, (error, response) => {
      if (error || !response?.ok) {
        $('btn-start').disabled = false;
        showToast(response?.error || 'Could not start the race');
      }
    });
  });
  $('btn-leave').addEventListener('click', leaveRoomToMenu);
  $('btn-copy').addEventListener('click', async () => {
    const code = app.room?.code;
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      showToast('Room code copied');
    } catch {
      showToast(`Room code: ${code}`);
    }
  });
  $('btn-reset').addEventListener('click', () => {
    game.resetLocal();
    showToast('Car reset');
  });
  $('btn-exit').addEventListener('click', () => {
    if (app.mode === 'online') leaveRoomToMenu();
    else goHome();
  });
  $('btn-results-main').addEventListener('click', () => {
    if (app.resultsMode === 'online') leaveRoomToMenu();
    else goHome();
  });
  $('btn-again').addEventListener('click', () => {
    if (app.resultsMode === 'online') {
      if (!socket || app.room?.hostId !== app.myId) return;
      $('btn-again').disabled = true;
      socket.timeout(5000).emit('room:return', {}, (error, response) => {
        if (error || !response?.ok) {
          $('btn-again').disabled = false;
          showToast(response?.error || 'Could not return to the lobby');
        }
      });
    } else {
      startPractice(app.practiceTrack);
    }
  });
  $('input-name').addEventListener('change', saveIdentity);
}

// ---------------------------------------------------------------- test hook

window.__neon = {
  game,
  app,
  get state() {
    return {
      screen: app.screen,
      mode: app.mode,
      roomCode: app.room?.code ?? null,
      phase: app.room?.phase ?? null,
      connected: app.connected,
      serverTime: serverNow(),
      local: game.getLocalInfo(),
      remotes: game.getRemoteStates(),
      standings: game.getStandings(),
    };
  },
  setInput: (input) => game.setInput(input),
  setAutopilot: (on) => game.setAutopilot(on),
};

// ---------------------------------------------------------------- boot

$('input-name').value = app.playerName;
buildTrackGrid();
buildColorSwatches();
bindUi();
bindInput();
showScreen('home');
