# Neon Drift

A low-poly neon night racing game for the browser. Race alone in practice or
online with up to 4 players in a private room.

- Vite + Three.js client (works on desktop and phones)
- Node.js + Socket.IO server in `server/`
- Two night circuits, touch controls, synchronized countdown, live laps and
  finish order
- In-memory rooms only. No database and no paid services.

## Run locally

```bash
npm install
npm install --prefix server

# terminal 1 — game server (port 4000)
npm run server

# terminal 2 — Vite client (port 3000)
npm run dev
```

Open `http://localhost:3000`.

To try the production build exactly as Render runs it:

```bash
npm run build
npm run server          # serves dist/ and Socket.IO on port 4000
# open http://localhost:4000
```

Useful environment variables:

| Variable | Where | Default | Meaning |
| --- | --- | --- | --- |
| `PORT` | server | `4000` | HTTP / Socket.IO port (Render sets this) |
| `RACE_LAPS` | server | `2` | Laps per online race |
| `VITE_SERVER_URL` | client build | same origin in prod | Server URL for a separately hosted client |

## Controls

- Desktop: `W` / `↑` accelerate, `S` / `↓` brake, `A` `D` / `←` `→` steer,
  `R` reset the car.
- Phone: on-screen left/right arrows plus gas and brake buttons.

## Online play

1. Open **Online Race**. The client pings `/health`; a sleeping Render free
   server shows **Waking server…** until it answers.
2. One player creates a room and shares the 4-letter code.
3. Up to 4 players join. The host picks the circuit and starts the race.
4. The server sets one start time. Every client shows the same 3-2-1-GO.
5. Each client sends its car position and rotation 20 times per second. The
   server relays snapshots at 20 Hz and clients interpolate other cars so they
   move smoothly. Each car has a floating name tag.
6. If a player leaves or drops, their car is removed, the host moves to the next
   player and empty rooms are deleted.

The server URL lives in `src/config.js`. In a production build it defaults to
the same origin, which is what you want when the Node server also serves the
built client. You can override it at build time with `VITE_SERVER_URL`, or at
runtime with `?server=https://your-service.onrender.com`.

## Deploy the server (Render free)

See [`server/README.md`](server/README.md) for the exact steps, repo settings,
build command, start command and free-plan notes.

## Test

```bash
npx playwright install chromium
npm run test:e2e
```

This builds the client, starts the real server, then runs three headless
Chromium clients through one full online race (create, join, countdown, moving
cars, laps, results). It also checks a mid-race drop, host migration, empty-room
cleanup and a phone-sized practice run. Screenshots land in `test-artifacts/`.

## Project layout

```
index.html            HUD, menus, touch controls
src/config.js         server URL + client settings
src/main.js           UI flow and Socket.IO wiring
src/game.js           physics, laps, camera, remote interpolation
src/tracks.js         two circuits + neon world builder
src/car.js            low-poly car and name tag
server/index.js       Express + Socket.IO game server
server/README.md      Render deployment steps
tests/race.e2e.mjs    Playwright race test
```
