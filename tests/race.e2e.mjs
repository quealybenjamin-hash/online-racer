/**
 * End-to-end test for Neon Drift.
 *
 * Starts the real game server, then drives three headless Chromium clients
 * through one full online race: create room, join, countdown, moving cars,
 * laps, finish order. It also checks name tags, mid-race disconnects, room
 * cleanup and a phone-sized practice run.
 *
 * Run with: npm run test:e2e
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright';
import { io } from 'socket.io-client';

const PORT = Number(process.env.TEST_PORT || 4173);
const BASE = `http://127.0.0.1:${PORT}`;
const ARTIFACTS = 'test-artifacts';
const results = [];
const consoleErrors = [];
let server = null;
let browser = null;

function pass(name, detail = '') {
  results.push({ ok: true, name, detail });
  console.log(`PASS  ${name}${detail ? `  (${detail})` : ''}`);
}

function fail(name, detail = '') {
  results.push({ ok: false, name, detail });
  console.log(`FAIL  ${name}${detail ? `  (${detail})` : ''}`);
}

function assert(condition, name, detail = '') {
  if (condition) pass(name, detail);
  else fail(name, detail);
  return !!condition;
}

async function health() {
  const response = await fetch(`${BASE}/health`, { cache: 'no-store' });
  if (!response.ok) throw new Error(`health ${response.status}`);
  return response.json();
}

async function waitForHealth(timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      return await health();
    } catch {
      await sleep(250);
    }
  }
  throw new Error('server did not become healthy');
}

async function newClient(name) {
  const context = await browser.newContext({
    viewport: { width: 900, height: 600 },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  page.on('pageerror', (error) => {
    consoleErrors.push(`${name} pageerror: ${error.message}`);
  });
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(`${name} console: ${message.text()}`);
  });
  await page.goto(`${BASE}/?autopilot=1`, { waitUntil: 'load' });
  await page.waitForSelector('#screen-home:not(.hidden)', { timeout: 20000 });
  return { name, context, page };
}

async function enterOnline(client) {
  await client.page.click('#btn-online');
  await client.page.waitForFunction(
    () => document.querySelector('#server-status-text')?.textContent?.toLowerCase().includes('online'),
    null,
    { timeout: 40000 }
  );
}

async function state(client) {
  return client.page.evaluate(() => window.__neon.state);
}

function emitAck(socket, event, payload) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${event} timed out`)), 6000);
    socket.timeout(5000).emit(event, payload, (error, response) => {
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(response);
    });
  });
}

function connectSocket() {
  return new Promise((resolve, reject) => {
    const socket = io(BASE, { transports: ['websocket'], reconnection: false });
    const timer = setTimeout(() => reject(new Error('socket connect timed out')), 6000);
    socket.on('connect', () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.on('connect_error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

async function run() {
  fs.mkdirSync(ARTIFACTS, { recursive: true });

  server = spawn(process.execPath, ['server/index.js'], {
    env: { ...process.env, PORT: String(PORT), RACE_LAPS: '2' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (chunk) => process.stdout.write(`[server] ${chunk}`));
  server.stderr.on('data', (chunk) => process.stderr.write(`[server] ${chunk}`));

  const info = await waitForHealth();
  assert(info.ok === true, 'server /health returns ok', `rooms=${info.rooms}, laps=${info.laps}`);

  browser = await chromium.launch({
    headless: true,
    args: [
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--no-sandbox',
      '--disable-dev-shm-usage',
    ],
  });
  const launchArgs = [
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--no-sandbox',
    '--disable-dev-shm-usage',
  ];

  // ---------------------------------------------------------------- race

  const host = await newClient('host');
  const guestA = await newClient('guestA');
  const guestB = await newClient('guestB');
  const clients = [host, guestA, guestB];

  await enterOnline(host);
  assert(true, 'online menu pings /health and reaches the server');

  await host.page.fill('#input-name', 'Ace');
  await host.page.click('#btn-create');
  await host.page.waitForSelector('#screen-lobby:not(.hidden)', { timeout: 15000 });
  const code = (await host.page.textContent('#lobby-code')).trim();
  assert(/^[A-Z0-9]{4}$/.test(code), 'host creates a short room code', code);

  const joinerNames = ['Blaze', 'Nova'];
  for (let i = 0; i < 2; i++) {
    const guest = [guestA, guestB][i];
    await enterOnline(guest);
    await guest.page.fill('#input-name', joinerNames[i]);
    await guest.page.fill('#input-code', code);
    await guest.page.click('#btn-join');
    await guest.page.waitForSelector('#screen-lobby:not(.hidden)', { timeout: 15000 });
  }

  await host.page.waitForFunction(
    () => document.querySelectorAll('#lobby-players li').length === 3,
    null,
    { timeout: 15000 }
  );
  const lobbyPlayers = await host.page.$$eval('#lobby-players li', (nodes) =>
    nodes.map((node) => node.textContent.replace(/\s+/g, ' ').trim())
  );
  assert(lobbyPlayers.length === 3, 'three players are shown in the lobby', lobbyPlayers.join(' | '));

  // Keep the host in front so its countdown timers are not background-throttled,
  // and record every label it shows.
  await host.page.bringToFront();
  await host.page.evaluate(() => {
    window.__cd = { values: [], goAt: null };
    const element = document.getElementById('countdown-text');
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        const value = [...record.addedNodes]
          .map((node) => node.textContent || '')
          .join('')
          .trim();
        if (!value) continue;
        if (!window.__cd.values.includes(value)) window.__cd.values.push(value);
        if (value === 'GO!' && !window.__cd.goAt) window.__cd.goAt = performance.now();
      }
    });
    observer.observe(element, { childList: true, characterData: true, subtree: true });
    window.__cdObserver = observer;
  });

  await host.page.click('#btn-start');
  const countdownVisible = await Promise.all(
    clients.map((client) =>
      client.page
        .waitForSelector('#countdown:not(.hidden)', { timeout: 12000 })
        .then(() => true)
        .catch(() => false)
    )
  );
  assert(countdownVisible.every(Boolean), 'countdown overlay appears on every client');

  const startTimes = await Promise.all(
    clients.map(async (client) => {
      await client.page.waitForFunction(() => window.__neon?.state?.local?.started === true, null, {
        timeout: 25000,
        polling: 100,
      });
      return Date.now();
    })
  );
  const startSpread = Math.max(...startTimes) - Math.min(...startTimes);
  assert(startSpread < 2500, 'race starts together on every client', `${startSpread} ms spread`);

  await host.page.screenshot({ path: `${ARTIFACTS}/race-grid.png` });

  const before = await state(host);
  await sleep(1600);
  const after = await state(host);
  const travelled = Math.hypot(after.local.x - before.local.x, after.local.z - before.local.z);
  assert(travelled > 4, 'local car moves after the start', `${travelled.toFixed(1)} m in 1.6 s`);

  const movingRemotes = after.remotes.filter((remote) => {
    const old = before.remotes.find((entry) => entry.id === remote.id);
    return old && Math.hypot(remote.x - old.x, remote.z - old.z) > 3;
  });
  assert(
    after.remotes.length === 2 && movingRemotes.length === 2,
    'client receives and moves the other 2 cars',
    `${after.remotes.length} remote cars`
  );
  await host.page.screenshot({ path: `${ARTIFACTS}/race-start.png` });

  const tagsVisible = await host.page.evaluate(() =>
    [...window.__neon.game.cars.values()]
      .filter((car) => !car.local)
      .every((car) => car.obj.nameTag.visible && car.obj.nameTag.position.y > 1.5)
  );
  assert(tagsVisible, 'name tags are above remote cars');

  const remotePos = await guestA.page.evaluate(() =>
    [...window.__neon.game.cars.values()]
      .filter((car) => !car.local)
      .map((car) => ({ name: car.name, x: car.x, z: car.z }))
  );
  assert(
    remotePos.length === 2 && remotePos.every((car) => Number.isFinite(car.x) && Number.isFinite(car.z)),
    'second client renders both opponents',
    remotePos.map((car) => car.name).join(', ')
  );

  await host.page.waitForFunction(() => window.__neon.state.local.lap >= 1, null, { timeout: 90000 });
  pass('host completes lap 1 (lap counter increments)');
  const lapSnap = await state(host);
  assert(lapSnap.local.lap >= 1 && lapSnap.local.bestLap > 0, 'lap time is recorded', `best ${lapSnap.local.bestLap?.toFixed(1)}s`);

  await host.page.screenshot({ path: `${ARTIFACTS}/race-desktop.png` });

  for (const client of clients) {
    await client.page.waitForSelector('#screen-results:not(.hidden)', { timeout: 180000 });
  }
  pass('all three clients reach the finish / results screen');

  const resultRows = await host.page.$$eval('#results-list li', (nodes) =>
    nodes.map((node) => node.textContent.replace(/\s+/g, ' ').trim())
  );
  assert(resultRows.length === 3, 'finish order lists 3 players', resultRows.join(' | '));
  const places = await host.page.$$eval('#results-list .place', (nodes) => nodes.map((n) => Number(n.textContent)));
  assert(
    places.length === 3 && places[0] === 1 && places[1] === 2 && places[2] === 3,
    'finish order places are 1, 2, 3',
    places.join(', ')
  );
  const finishTimes = await host.page.$$eval('#results-list .time', (nodes) =>
    nodes.map((node) => {
      const [minutes, seconds] = node.textContent.split(':');
      return Number(minutes) * 60 + Number(seconds);
    })
  );
  assert(
    finishTimes.every((value) => Number.isFinite(value)) &&
      finishTimes.every((value, index) => index === 0 || value >= finishTimes[index - 1]),
    'finish times increase with the places',
    finishTimes.map((value) => value.toFixed(1)).join(' <= ')
  );
  const finishedStates = await Promise.all(clients.map((client) => state(client)));
  assert(
    finishedStates.every((entry) => entry.local?.finished === true),
    'every browser sees its own car finished'
  );

  const healthAfterRace = await health();
  const browserSockets = healthAfterRace.sockets;

  // ---------------------------------------------------------------- cleanup

  for (const client of clients) {
    await client.page.click('#btn-results-main');
    await client.page.waitForSelector('#screen-home:not(.hidden)', { timeout: 15000 });
  }
  await sleep(800);
  const healthAfterLeave = await health();
  assert(healthAfterLeave.rooms === 0, 'empty room is removed after all players leave', `rooms=${healthAfterLeave.rooms}`);

  // ------------------------------------------------- room cleanup / leave

  const soloHost = await connectSocket();
  const soloGuest = await connectSocket();
  try {
    const created = await emitAck(soloHost, 'room:create', { name: 'DropTest', color: 2 });
    assert(created.ok && created.room.players.length === 1, 'socket host creates a room');

    const joined = await emitAck(soloGuest, 'room:join', {
      code: created.room.code,
      name: 'Leaver',
      color: 3,
    });
    assert(joined.ok && joined.room.players.length === 2, 'second socket joins the room');

    const guestId = soloGuest.id;
    const leftEvent = new Promise((resolve) => {
      soloGuest.on('race:playerLeft', resolve);
    });
    const hostMigrated = new Promise((resolve) => {
      soloGuest.on('room:state', (room) => {
        if (room.players.length === 1 && room.hostId === guestId) resolve(room);
      });
    });

    const startPromises = [soloHost, soloGuest].map(
      (sock) =>
        new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('race:start not received')), 8000);
          sock.on('race:start', (message) => {
            clearTimeout(timer);
            resolve(message);
          });
        })
    );
    await emitAck(soloHost, 'lobby:start', {});
    const [hostStart, guestStart] = await Promise.all(startPromises);
    assert(
      hostStart.startAt === guestStart.startAt && hostStart.startAt > Date.now(),
      'both clients get one shared countdown start time',
      new Date(hostStart.startAt).toISOString()
    );
    pass('race starts over plain sockets');

    soloHost.disconnect();
    const left = await leftEvent;
    assert(left.id === created.room.players[0].id, 'remaining player is told when the host drops');
    const migrated = await hostMigrated;
    assert(migrated.hostId === guestId, 'host moves to the remaining player');

    const resultsPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('race:results not received')), 8000);
      soloGuest.on('race:results', (message) => {
        clearTimeout(timer);
        resolve(message);
      });
    });
    soloGuest.emit('race:finish', { time: 42.5, bestLap: 20.1 });
    const raceResults = await resultsPromise;
    assert(
      raceResults.results.length === 1 && raceResults.results[0].place === 1,
      'race ends with a finish order after the drop',
      `${raceResults.results.length} result`
    );

    soloGuest.emit('room:leave');
    await sleep(700);
    const healthAfterSolo = await health();
    assert(healthAfterSolo.rooms === 0, 'rooms are cleaned up when the last player leaves');
  } finally {
    soloHost.disconnect();
    soloGuest.disconnect();
  }

  // ---------------------------------------------------------------- phone

  // Close the desktop pages so the phone page is the only live page and its
  // animation frames are not throttled by headless Chromium.
  for (const client of clients) {
    await client.context.close().catch(() => {});
  }
  await sleep(400);

  const phoneBrowser = await chromium.launch({ headless: true, args: launchArgs });
  const phone = await phoneBrowser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1,
    isMobile: true,
    hasTouch: true,
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  });
  const phonePage = await phone.newPage();
  phonePage.on('pageerror', (error) => consoleErrors.push(`phone pageerror: ${error.message}`));
  phonePage.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(`phone console: ${message.text()}`);
  });
  await phonePage.goto(`${BASE}/`, { waitUntil: 'load' });
  await phonePage.waitForSelector('#screen-home:not(.hidden)');
  await phonePage.bringToFront();
  await phonePage.evaluate(() => {
    window.__cd = { values: [] };
    const element = document.getElementById('countdown-text');
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        const value = [...record.addedNodes]
          .map((node) => node.textContent || '')
          .join('')
          .trim();
        if (value && !window.__cd.values.includes(value)) window.__cd.values.push(value);
      }
    });
    observer.observe(element, { childList: true, characterData: true, subtree: true });
    window.__cdObserver = observer;
  });
  await phonePage.click('#btn-practice');
  await phonePage.waitForSelector('#screen-track:not(.hidden)');
  await phonePage.click('.track-card:nth-child(2)');
  await phonePage.waitForFunction(() => window.__neon?.state?.local?.started === true, null, {
    timeout: 20000,
  });
  const phoneTrack = await phonePage.evaluate(() => window.__neon.game.track.def.id);
  assert(phoneTrack === 'midnight-ridge', 'second circuit loads and races', phoneTrack);

  const phoneCountdown = await phonePage.evaluate(() => window.__cd.values);
  const numbersSeen = ['3', '2', '1'].filter((value) => phoneCountdown.includes(value));
  assert(
    numbersSeen.length >= 2 && phoneCountdown.includes('GO!'),
    'countdown counts down and shows GO',
    phoneCountdown.join(', ')
  );

  const touchVisible = await phonePage.evaluate(() => {
    const layer = document.querySelector('#touch');
    const buttons = document.querySelectorAll('#touch .tbtn');
    return !layer.classList.contains('hidden') && buttons.length === 4;
  });
  assert(touchVisible, 'phone shows 4 touch control buttons');

  const phoneStart = await phonePage.evaluate(() => window.__neon.state.local);
  const gasBox = await phonePage.locator('[data-control="gas"]').boundingBox();
  if (!gasBox) throw new Error('gas button has no box');
  await phonePage.mouse.move(gasBox.x + gasBox.width / 2, gasBox.y + gasBox.height / 2);
  await phonePage.mouse.down();
  await sleep(1600);
  await phonePage.mouse.up();
  await phonePage.waitForTimeout(300);
  const phoneEnd = await phonePage.evaluate(() => window.__neon.state.local);
  const phoneTravelled = Math.hypot(phoneEnd.x - phoneStart.x, phoneEnd.z - phoneStart.z);
  assert(phoneTravelled > 2, 'touch throttle drives the car', `${phoneTravelled.toFixed(1)} m`);

  await phonePage.screenshot({ path: `${ARTIFACTS}/phone-practice.png`, fullPage: false });
  await phone.close();
  await phoneBrowser.close();

  // ---------------------------------------------------------------- wrap up

  assert(consoleErrors.length === 0, 'no console or page errors during the sessions', consoleErrors.slice(0, 4).join(' / '));
  console.log(`\nServer had ${browserSockets} browser sockets at the finish.`);
}

let fatal = null;
try {
  if (!fs.existsSync('dist/index.html')) throw new Error('dist/index.html is missing — run npm run build first');
  await run();
} catch (error) {
  fatal = error;
  console.error('TEST ERROR:', error?.stack || error);
} finally {
  if (browser) await browser.close().catch(() => {});
  if (server) {
    server.kill('SIGTERM');
    await sleep(400);
    if (!server.killed) server.kill('SIGKILL');
  }
  const failed = results.filter((entry) => !entry.ok);
  console.log('\n================ TEST SUMMARY ================');
  for (const entry of results) console.log(`${entry.ok ? 'PASS' : 'FAIL'}  ${entry.name}`);
  console.log(`${results.length - failed.length}/${results.length} checks passed`);
  if (fatal) console.log(`Fatal: ${fatal.message}`);
  console.log('==============================================');
  process.exit(failed.length || fatal ? 1 : 0);
}
