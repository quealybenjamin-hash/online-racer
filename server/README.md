# Neon Drift game server

Node.js + Express + Socket.IO. All rooms and race state are held in memory.
There is no database and no paid service.

## Local run

```bash
cd server
npm install
npm start
# health check
curl http://localhost:4000/health
```

The server uses `process.env.PORT`, or `4000` when it is not set. If the built
client exists at `../dist`, the server serves it too, so the whole game runs
from one URL.

## Deploy to Render (free Web Service)

1. Push this project to a GitHub (or GitLab) repository.
2. Open <https://dashboard.render.com> and select **New → Web Service**.
3. Connect the repository with the game.
4. Set these fields:
   - **Name**: `neon-drift` (or any name)
   - **Region**: the one closest to the players
   - **Branch**: `main`
   - **Root Directory**: leave empty (the repository root)
   - **Runtime**: `Node`
   - **Build Command**:
     ```bash
     npm install && npm run build && cd server && npm install
     ```
   - **Start Command**:
     ```bash
     cd server && npm start
     ```
   - **Instance Type**: **Free**
   - **Health Check Path**: `/health`
5. (Optional) Add environment variable `RACE_LAPS`, for example `2`.
   Do not set `PORT`; Render provides it.
6. Select **Create Web Service**. The first deploy takes a few minutes.
7. When it says **Live**, open the service URL, for example
   `https://neon-drift.onrender.com`. The game and the Socket.IO server are on
   that one URL.

### Point the client at this server

- If Render serves the whole game (the steps above), no change is needed. A
  production build defaults to the same origin.
- If you host the client somewhere else, build it with:
  ```bash
  VITE_SERVER_URL=https://neon-drift.onrender.com npm run build
  ```
  or edit `SERVER_URL` in `src/config.js` and rebuild.
- You can also override the URL for one browser session:
  `https://your-client/?server=https://neon-drift.onrender.com`

### Free plan notes

- Render free Web Services sleep after about 15 minutes without traffic.
- The first request after sleep takes roughly 30-60 seconds. The game's Online
  menu pings `/health` and shows **Waking server…** until the server answers.
- Free instances have a monthly running-hour limit. In-memory rooms are lost
  when the server restarts or sleeps, which is expected.

## HTTP routes

- `/health` — JSON status used by Render and by the client's wake-up ping
- `/socket.io` — Socket.IO endpoint
- everything else — the built client from `../dist` (when present)

## Socket.IO events

Client to server: `time:sync`, `room:create`, `room:join`, `room:leave`,
`lobby:track`, `lobby:start`, `race:state`, `race:finish`, `room:return`.

Server to client: `room:state`, `race:start`, `race:snapshot`,
`race:playerFinished`, `race:playerLeft`, `race:results`, `you:host`,
`room:closed`.

Room codes are 4 characters. Rooms hold at most 4 players. Snapshots are sent
at 20 Hz. Rooms with no players are deleted immediately; idle rooms are removed
after 45 minutes.
