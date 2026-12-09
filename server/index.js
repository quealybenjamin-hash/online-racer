import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server } from 'socket.io';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 4000;
const MAX_PLAYERS = 4;
const COUNTDOWN_MS = 3000;
const SNAPSHOT_MS = 50; // 20 updates per second
const ROOM_IDLE_MS = 45 * 60 * 1000;
const LAPS = clampInt(process.env.RACE_LAPS, 1, 9, 2);
const TRACK_IDS = new Set(['neon-loop', 'midnight-ridge']);

/** @type {Map<string, any>} */
const rooms = new Map();

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  next();
});

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*', methods: ['GET', 'POST'] },
  pingInterval: 10000,
  pingTimeout: 15000,
});

app.get('/health', (req, res) => {
  let players = 0;
  for (const room of rooms.values()) players += room.players.size;
  res.json({
    ok: true,
    status: 'ok',
    uptime: Math.round(process.uptime()),
    rooms: rooms.size,
    players,
    sockets: io.engine.clientsCount,
    laps: LAPS,
    time: Date.now(),
  });
});

// Serve the built client when it exists (single-service Render deploy).
const distDir = path.resolve(__dirname, '..', 'dist');
if (fs.existsSync(path.join(distDir, 'index.html'))) {
  app.use(express.static(distDir, { index: false, maxAge: '1h' }));
  app.get('*', (req, res, next) => {
    if (req.path === '/health' || req.path.startsWith('/socket.io')) return next();
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

// ---------------------------------------------------------------- helpers

function clampInt(value, min, max, fallback) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function num(value, min, max, fallback = 0) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function cleanName(raw) {
  const name = String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 14);
  return name || 'Racer';
}

function makeCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let attempt = 0; attempt < 100; attempt++) {
    let code = '';
    for (let i = 0; i < 4; i++) {
      code += alphabet[Math.floor(Math.random() * alphabet.length)];
    }
    if (!rooms.has(code)) return code;
  }
  return Math.random().toString(36).slice(2, 6).toUpperCase();
}

function safeAck(ack, payload) {
  if (typeof ack === 'function') {
    try {
      ack(payload);
    } catch {
      /* client went away */
    }
  }
}

function trackId(value) {
  return TRACK_IDS.has(value) ? value : 'neon-loop';
}

function pickColor(room, requested) {
  const used = new Set([...room.players.values()].map((p) => p.color));
  const want = clampInt(requested, 0, 3, 0);
  if (!used.has(want)) return want;
  for (let i = 0; i < 4; i++) {
    if (!used.has(i)) return i;
  }
  return want;
}

function nextSlot(room) {
  const used = new Set([...room.players.values()].map((p) => p.slot));
  for (let i = 0; i < MAX_PLAYERS; i++) {
    if (!used.has(i)) return i;
  }
  return 0;
}

function publicRoom(room) {
  return {
    code: room.code,
    hostId: room.hostId,
    phase: room.phase,
    trackId: room.trackId,
    laps: room.laps,
    players: [...room.players.values()].map((p) => ({
      id: p.id,
      name: p.name,
      color: p.color,
      slot: p.slot,
    })),
  };
}

function broadcastRoom(room) {
  io.to(room.code).emit('room:state', publicRoom(room));
}

function deleteRoom(room) {
  if (room.snapshotTimer) clearInterval(room.snapshotTimer);
  if (room.raceTimer) clearTimeout(room.raceTimer);
  room.snapshotTimer = null;
  room.raceTimer = null;
  rooms.delete(room.code);
}

function contextFor(socket) {
  const code = socket.data.roomCode;
  if (!code) return null;
  const room = rooms.get(code);
  if (!room) return null;
  const player = room.players.get(socket.id);
  if (!player) return null;
  return { room, player };
}

// ---------------------------------------------------------------- race

function startRace(room) {
  room.phase = 'racing';
  room.startAt = Date.now() + COUNTDOWN_MS;
  room.finishCount = 0;
  room.lastActivity = Date.now();

  for (const player of room.players.values()) {
    player.state = null;
    player.lastStateAt = 0;
    player.finished = false;
    player.place = null;
    player.finishTime = null;
    player.bestLap = null;
  }

  const players = [...room.players.values()].map((p) => ({
    id: p.id,
    name: p.name,
    color: p.color,
    slot: p.slot,
  }));

  io.to(room.code).emit('race:start', {
    code: room.code,
    trackId: room.trackId,
    laps: room.laps,
    startAt: room.startAt,
    serverTime: Date.now(),
    countdownMs: COUNTDOWN_MS,
    players,
  });

  if (room.snapshotTimer) clearInterval(room.snapshotTimer);
  room.snapshotTimer = setInterval(() => {
    if (room.phase !== 'racing') return;
    const states = {};
    let count = 0;
    for (const player of room.players.values()) {
      if (player.state) {
        states[player.id] = {
          ...player.state,
          finished: player.finished,
          place: player.place,
        };
        count++;
      }
    }
    if (count > 0) {
      io.to(room.code).emit('race:snapshot', { states, serverTime: Date.now() });
    }
  }, SNAPSHOT_MS);

  if (room.raceTimer) clearTimeout(room.raceTimer);
  room.raceTimer = setTimeout(() => endRace(room), COUNTDOWN_MS + 240000);
}

function endRace(room) {
  if (room.phase !== 'racing') return;
  room.phase = 'finished';
  room.lastActivity = Date.now();
  if (room.snapshotTimer) clearInterval(room.snapshotTimer);
  if (room.raceTimer) clearTimeout(room.raceTimer);
  room.snapshotTimer = null;
  room.raceTimer = null;

  const players = [...room.players.values()];
  players.sort((a, b) => {
    if (a.place && b.place) return a.place - b.place;
    if (a.place) return -1;
    if (b.place) return 1;
    const pa = (a.state?.lap || 0) + (a.state?.progress || 0);
    const pb = (b.state?.lap || 0) + (b.state?.progress || 0);
    return pb - pa;
  });

  const results = players.map((p, index) => ({
    id: p.id,
    name: p.name,
    color: p.color,
    place: p.place || index + 1,
    time: p.finished ? p.finishTime : null,
    bestLap: p.bestLap,
    finished: !!p.finished,
  }));

  io.to(room.code).emit('race:results', {
    code: room.code,
    laps: room.laps,
    results,
    serverTime: Date.now(),
  });
}

// ---------------------------------------------------------------- socket

io.on('connection', (socket) => {
  socket.on('time:sync', (clientTime, ack) => {
    safeAck(ack, { serverTime: Date.now(), clientTime });
  });

  socket.on('room:create', (payload, ack) => {
    try {
      leaveCurrent(socket);
      const room = {
        code: makeCode(),
        hostId: socket.id,
        phase: 'lobby',
        trackId: trackId(payload?.trackId),
        laps: LAPS,
        players: new Map(),
        createdAt: Date.now(),
        lastActivity: Date.now(),
        startAt: 0,
        finishCount: 0,
        snapshotTimer: null,
        raceTimer: null,
      };
      const player = {
        id: socket.id,
        name: cleanName(payload?.name),
        color: pickColor(room, payload?.color),
        slot: 0,
        state: null,
        lastStateAt: 0,
        finished: false,
        place: null,
        finishTime: null,
        bestLap: null,
      };
      room.players.set(player.id, player);
      rooms.set(room.code, room);
      socket.data.roomCode = room.code;
      socket.join(room.code);

      safeAck(ack, { ok: true, room: publicRoom(room), youId: socket.id });
      broadcastRoom(room);
      console.log(`[room] ${room.code} created by ${player.name}`);
    } catch (error) {
      console.error('create room failed', error);
      safeAck(ack, { ok: false, error: 'Could not create the room. Try again.' });
    }
  });

  socket.on('room:join', (payload, ack) => {
    const code = String(payload?.code ?? '')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 4);
    const room = rooms.get(code);
    if (!room) return safeAck(ack, { ok: false, error: 'Room not found. Check the code.' });
    if (room.players.size >= MAX_PLAYERS) {
      return safeAck(ack, { ok: false, error: 'This room is full (4 players).' });
    }
    if (room.phase !== 'lobby') {
      return safeAck(ack, { ok: false, error: 'A race is in progress. Try again after it ends.' });
    }

    leaveCurrent(socket);

    const player = {
      id: socket.id,
      name: cleanName(payload?.name),
      color: pickColor(room, payload?.color),
      slot: nextSlot(room),
      state: null,
      lastStateAt: 0,
      finished: false,
      place: null,
      finishTime: null,
      bestLap: null,
    };
    room.players.set(player.id, player);
    room.lastActivity = Date.now();
    socket.data.roomCode = room.code;
    socket.join(room.code);

    safeAck(ack, { ok: true, room: publicRoom(room), youId: socket.id });
    io.to(room.code).emit('race:playerJoined', { id: player.id, name: player.name });
    broadcastRoom(room);
    console.log(`[room] ${room.code} joined by ${player.name}`);
  });

  socket.on('room:leave', () => {
    leaveCurrent(socket);
  });

  socket.on('lobby:track', (payload, ack) => {
    const ctx = contextFor(socket);
    if (!ctx) return safeAck(ack, { ok: false, error: 'You are not in a room.' });
    const { room } = ctx;
    if (room.hostId !== socket.id) return safeAck(ack, { ok: false, error: 'Only the host can change this.' });
    if (room.phase !== 'lobby') return safeAck(ack, { ok: false, error: 'The race already started.' });
    room.trackId = trackId(payload?.trackId);
    room.lastActivity = Date.now();
    broadcastRoom(room);
    safeAck(ack, { ok: true });
  });

  socket.on('lobby:start', (payload, ack) => {
    const ctx = contextFor(socket);
    if (!ctx) return safeAck(ack, { ok: false, error: 'You are not in a room.' });
    const { room } = ctx;
    if (room.hostId !== socket.id) return safeAck(ack, { ok: false, error: 'Only the host can start the race.' });
    if (room.phase !== 'lobby') return safeAck(ack, { ok: false, error: 'The race already started.' });
    startRace(room);
    safeAck(ack, { ok: true });
  });

  socket.on('race:state', (data) => {
    const ctx = contextFor(socket);
    if (!ctx) return;
    const { room, player } = ctx;
    if (room.phase !== 'racing' || player.finished) return;
    const now = Date.now();
    if (now - player.lastStateAt < 15) return; // rate limit
    const x = num(data?.x, -5000, 5000, null);
    const z = num(data?.z, -5000, 5000, null);
    if (x === null || z === null) return;
    player.lastStateAt = now;
    player.state = {
      x,
      z,
      yaw: num(data?.yaw, -100, 100, 0),
      speed: num(data?.speed, -100, 120, 0),
      lap: clampInt(data?.lap, 0, 50, 0),
      progress: num(data?.progress, 0, 1, 0),
    };
  });

  socket.on('race:finish', (data) => {
    const ctx = contextFor(socket);
    if (!ctx) return;
    const { room, player } = ctx;
    if (room.phase !== 'racing' || player.finished) return;
    player.finished = true;
    player.place = ++room.finishCount;
    // Use the server clock so the displayed times always follow the places.
    player.finishTime = Math.max(0, (Date.now() - room.startAt) / 1000);
    player.bestLap = data?.bestLap == null ? null : num(data.bestLap, 0, 3600, 0);
    io.to(room.code).emit('race:playerFinished', {
      id: player.id,
      name: player.name,
      place: player.place,
      time: player.finishTime,
      bestLap: player.bestLap,
    });
    const everyoneDone = [...room.players.values()].every((p) => p.finished);
    if (everyoneDone) endRace(room);
  });

  socket.on('room:return', (payload, ack) => {
    const ctx = contextFor(socket);
    if (!ctx) return safeAck(ack, { ok: false, error: 'You are not in a room.' });
    const { room } = ctx;
    if (room.hostId !== socket.id) return safeAck(ack, { ok: false, error: 'Only the host can do this.' });
    if (room.phase !== 'finished') return safeAck(ack, { ok: false, error: 'The race is not finished.' });
    room.phase = 'lobby';
    room.finishCount = 0;
    room.lastActivity = Date.now();
    for (const player of room.players.values()) {
      player.state = null;
      player.finished = false;
      player.place = null;
      player.finishTime = null;
      player.bestLap = null;
    }
    broadcastRoom(room);
    safeAck(ack, { ok: true });
  });

  socket.on('disconnect', () => {
    leaveCurrent(socket);
  });
});

function leaveCurrent(socket) {
  const ctx = contextFor(socket);
  socket.data.roomCode = null;
  if (!ctx) return;
  const { room, player } = ctx;
  const wasRacing = room.phase === 'racing';
  room.players.delete(player.id);
  room.lastActivity = Date.now();
  socket.leave(room.code);
  io.to(room.code).emit('race:playerLeft', { id: player.id, name: player.name, phase: room.phase });
  console.log(`[room] ${room.code} left by ${player.name}`);

  if (room.players.size === 0) {
    deleteRoom(room);
    console.log(`[room] ${room.code} removed (empty)`);
    return;
  }

  if (room.hostId === player.id) {
    room.hostId = room.players.keys().next().value;
    const newHost = room.players.get(room.hostId);
    if (newHost) {
      io.to(newHost.id).emit('you:host');
      console.log(`[room] ${room.code} host is now ${newHost.name}`);
    }
  }

  broadcastRoom(room);

  if (wasRacing && [...room.players.values()].every((p) => p.finished)) {
    endRace(room);
  }
}

// Clean up empty / stale rooms.
setInterval(() => {
  const now = Date.now();
  for (const room of [...rooms.values()]) {
    if (room.players.size === 0) {
      deleteRoom(room);
    } else if (room.phase !== 'racing' && now - room.lastActivity > ROOM_IDLE_MS) {
      io.to(room.code).emit('room:closed', { reason: 'Room closed after inactivity.' });
      deleteRoom(room);
    }
  }
}, 15000);

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Neon Drift server listening on port ${PORT} (${rooms.size} rooms, ${LAPS} laps)`);
  console.log(`Health: http://localhost:${PORT}/health`);
});
