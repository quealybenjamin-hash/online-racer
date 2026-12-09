/**
 * Client configuration.
 *
 * SERVER_URL is the URL of the game server (server/ folder).
 * Change it when the server moves. You can also set it at build time with
 * VITE_SERVER_URL, or at runtime with ?server=https://my-server.onrender.com
 *
 * In a production build the default is the same origin, so the game works when
 * the Node server also serves the built client (the Render setup below).
 * In local development the Vite client (port 3000) talks to the server on
 * port 4000.
 */
const isProd = import.meta.env.PROD;

export const CLIENT_CONFIG = {
  serverUrl: import.meta.env.VITE_SERVER_URL || (isProd ? '' : 'http://localhost:4000'),
  stateHz: 20,
  practiceLaps: 3,
  // How long to wait for a sleeping Render server before giving up (ms).
  healthTimeoutMs: 60000,
};

const query = new URLSearchParams(window.location.search);

/** Absolute server URL, without a trailing slash. '' means same origin. */
export function getServerUrl() {
  const override = query.get('server');
  const url = override || CLIENT_CONFIG.serverUrl;
  return String(url).replace(/\/+$/, '');
}

export const CAR_COLORS = [
  { name: 'Cyan', hex: 0x29e7ff, css: '#29e7ff' },
  { name: 'Pink', hex: 0xff3ad0, css: '#ff3ad0' },
  { name: 'Lime', hex: 0xc8ff3d, css: '#c8ff3d' },
  { name: 'Amber', hex: 0xffa53d, css: '#ffa53d' },
];

export const AUTOPILOT = query.get('autopilot') === '1';
