/*
 * Minimal forward-auth proxy for local development and the end-to-end suite.
 *
 * It stands in for Traefik + an Authentik outpost: every request is proxied to
 * the portal with the `X-authentik-*` identity headers attached, and the
 * outpost's sign-out endpoint ends the mock SSO session. It is intentionally
 * not production code.
 *
 * Request behaviour:
 *   - `x-mock-anonymous: 1` skips the identity headers.
 *   - `/outpost.goauthentik.io/sign_out` clears the mock session.
 *   - After signing out, `/` is served without identity so the portal can show
 *     its signed-out state; navigating to `/` again starts a new session.
 */
import { createServer, request as httpRequest } from 'node:http';
import { connect as netConnect } from 'node:net';

const PORT = Number(process.env.PORT ?? 51821);
const TARGET = new URL(process.env.MOCK_AUTH_TARGET ?? 'http://wg-easy:51821');
const COOKIE = 'mock-authentik-session';
const SIGN_OUT_PATH = '/outpost.goauthentik.io/sign_out';

const groups = (process.env.MOCK_AUTH_GROUPS ?? 'vpn-users')
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean);

const identity = {
  'x-authentik-username': process.env.MOCK_AUTH_USERNAME ?? 'e2e-user',
  'x-authentik-uid':
    process.env.MOCK_AUTH_UID ??
    '900347b8a29876b45ca6f75722635ecfedf0e931c6022e3a29a8aa13fb5516fb',
  'x-authentik-email': process.env.MOCK_AUTH_EMAIL ?? 'e2e-user@example.test',
  'x-authentik-name': process.env.MOCK_AUTH_NAME ?? 'E2E User',
  'x-authentik-groups': groups.join('|'),
};

const IDENTITY_HEADERS = Object.keys(identity);

/** Hop-by-hop headers must not be forwarded to the other side. */
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

function hasCookie(header, name, value) {
  return (header ?? '')
    .split(';')
    .map((part) => part.trim())
    .includes(`${name}=${value}`);
}

function signedOutCookie() {
  // Persist the marker until the user navigates to the portal again; the
  // browser drops it with the session otherwise.
  return `${COOKIE}=out; Path=/; HttpOnly; SameSite=Lax`;
}

function sessionCookie() {
  return `${COOKIE}=in; Path=/; HttpOnly; SameSite=Lax`;
}

function forwardHeaders(req, authenticated) {
  const headers = { ...req.headers };
  for (const name of IDENTITY_HEADERS) {
    delete headers[name];
  }
  const host = req.headers.host ?? TARGET.host;
  headers.host = host;
  headers['x-forwarded-host'] = host;
  headers['x-forwarded-proto'] = req.socket.encrypted ? 'https' : 'http';
  headers['x-forwarded-for'] = [
    req.headers['x-forwarded-for'],
    req.socket.remoteAddress,
  ]
    .filter(Boolean)
    .join(', ');
  if (authenticated) {
    Object.assign(headers, identity);
  }
  return headers;
}

function upstreamHeaders(headers) {
  const result = {};
  for (const [name, value] of Object.entries(headers)) {
    if (!HOP_BY_HOP.has(name.toLowerCase())) {
      result[name] = value;
    }
  }
  return result;
}

function proxy(req, res, authenticated) {
  const upstream = httpRequest(
    {
      protocol: TARGET.protocol,
      hostname: TARGET.hostname,
      port: TARGET.port,
      path: req.url,
      method: req.method,
      headers: forwardHeaders(req, authenticated),
    },
    (upstreamResponse) => {
      res.writeHead(
        upstreamResponse.statusCode ?? 502,
        upstreamHeaders(upstreamResponse.headers)
      );
      upstreamResponse.pipe(res);
    }
  );
  upstream.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(502, { 'content-type': 'text/plain' });
    }
    res.end('Mock auth proxy could not reach the portal');
  });
  req.pipe(upstream);
}

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'local'}`);

  if (url.pathname === '/health') {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('ok');
    return;
  }

  if (url.pathname === SIGN_OUT_PATH) {
    res.writeHead(302, {
      location: '/?signed-out=1',
      'set-cookie': signedOutCookie(),
    });
    res.end();
    return;
  }

  if (req.headers['x-mock-anonymous'] === '1') {
    proxy(req, res, false);
    return;
  }

  const signedOut = hasCookie(req.headers.cookie, COOKIE, 'out');
  if (!signedOut) {
    proxy(req, res, true);
    return;
  }

  // Keep the signed-out state visible while the signed-out marker is in the
  // URL, so the page can explain what happened.
  if (url.pathname === '/' && url.searchParams.has('signed-out')) {
    proxy(req, res, false);
    return;
  }

  // A fresh navigation to the portal starts a new mock SSO session.
  if (url.pathname === '/' && req.method === 'GET') {
    res.writeHead(302, {
      location: url.pathname + url.search,
      'set-cookie': sessionCookie(),
    });
    res.end();
    return;
  }

  proxy(req, res, false);
});

// Vite's dev server keeps HMR on a WebSocket; tunnel upgrades to the portal.
server.on('upgrade', (req, socket, head) => {
  const upstream = netConnect(
    Number(TARGET.port || 80),
    TARGET.hostname,
    () => {
      const headers = Object.entries({
        ...req.headers,
        host: TARGET.host,
      })
        .map(([name, value]) => `${name}: ${value}`)
        .join('\r\n');
      upstream.write(
        `${req.method ?? 'GET'} ${req.url ?? '/'} HTTP/1.1\r\n${headers}\r\n\r\n`
      );
      if (head?.length) {
        upstream.write(head);
      }
      upstream.pipe(socket);
      socket.pipe(upstream);
    }
  );
  upstream.on('error', () => socket.destroy());
  socket.on('error', () => upstream.destroy());
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(
    `Mock auth proxy listening on :${PORT} -> ${TARGET.href} (groups: ${groups.join(',')})`
  );
});
