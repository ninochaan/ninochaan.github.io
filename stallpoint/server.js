// Stallpoint live server — zero dependencies, Node >= 18.
// The Hevy client secret and user tokens live only on this server:
// the secret in the host environment, tokens in an encrypted
// HttpOnly cookie. Nothing sensitive is sent to the browser.
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { CONFIG, HevyClient } = require('./src/hevy-adapter.js');

const PORT = Number(process.env.PORT || 3000);
const CLIENT_ID = process.env.HEVY_CLIENT_ID || CONFIG.clientId;
const CLIENT_SECRET = process.env.HEVY_CLIENT_SECRET || '';
const WRITES_ENABLED = process.env.STALLPOINT_WRITES_ENABLED === 'true';
const liveConfigured = Boolean(CLIENT_ID && CLIENT_SECRET);
const KEY = crypto.createHash('sha256')
  .update(String(process.env.SESSION_SECRET || CLIENT_SECRET || 'stallpoint-dev'))
  .digest();

const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/privacy.html': ['privacy.html', 'text/html; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/src/engine.js': ['src/engine.js', 'text/javascript; charset=utf-8'],
  '/src/hevy-adapter.js': ['src/hevy-adapter.js', 'text/javascript; charset=utf-8'],
  '/src/sample-data.js': ['src/sample-data.js', 'text/javascript; charset=utf-8'],
};

function b64(buf) { return Buffer.from(buf).toString('base64url'); }
function seal(obj) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const body = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  return [b64(iv), b64(c.getAuthTag()), b64(body)].join('.');
}
function unseal(value) {
  try {
    const [iv, tag, body] = String(value || '').split('.')
      .map((s) => Buffer.from(s, 'base64url'));
    const d = crypto.createDecipheriv('aes-256-gcm', KEY, iv);
    d.setAuthTag(tag);
    return JSON.parse(Buffer.concat([d.update(body), d.final()]).toString('utf8'));
  } catch { return null; }
}
function cookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function cookie(name, value, maxAge) {
  return name + '=' + encodeURIComponent(value) +
    '; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=' + maxAge;
}
function sessionOf(req) {
  const s = unseal(cookies(req).stallpoint_session);
  return s && s.accessToken ? s : null;
}
function redirectUri(req) {
  if (process.env.HEVY_REDIRECT_URI) return process.env.HEVY_REDIRECT_URI;
  const proto = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0];
  return proto + '://' + req.headers.host + '/oauth/callback';
}
function sendJson(res, status, obj, extraHeaders) {
  res.writeHead(status, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  }, extraHeaders || {}));
  res.end(JSON.stringify(obj));
}
function redirect(res, location, setCookies) {
  const headers = { Location: location, 'Cache-Control': 'no-store' };
  if (setCookies && setCookies.length) headers['Set-Cookie'] = setCookies;
  res.writeHead(302, headers);
  res.end();
}
async function tokenRequest(params) {
  const res = await fetch(CONFIG.tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(Object.assign({
      client_id: CLIENT_ID, client_secret: CLIENT_SECRET,
    }, params)).toString(),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new Error('Hevy token request failed (' + res.status + ')');
  }
  return data;
}
function toSession(data, previous) {
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || (previous && previous.refreshToken) || null,
    expiresAt: Date.now() + Math.max(60, Number(data.expires_in || 3600)) * 1000,
    username: data.username || (previous && previous.username) || null,
    userId: data.user_id || (previous && previous.userId) || null,
  };
}
async function freshAccessToken(session) {
  if (Date.now() < session.expiresAt - 60000) return session.accessToken;
  if (!session.refreshToken) throw new Error('Hevy session expired; reconnect.');
  // Refresh tokens are single-use and rotate: keep the replacement.
  const data = await tokenRequest({
    grant_type: 'refresh_token', refresh_token: session.refreshToken,
  });
  Object.assign(session, toSession(data, session));
  session.rotated = true;
  return session.accessToken;
}
function clientFor(session) {
  return new HevyClient({
    config: CONFIG, fetchFn: fetch,
    getAccessToken: () => freshAccessToken(session),
  });
}
function sessionCookieIfRotated(session) {
  if (!session.rotated) return {};
  delete session.rotated;
  return { 'Set-Cookie': cookie('stallpoint_session', seal(session), 2592000) };
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 262144) { reject(new Error('body too large')); req.destroy(); }
      else chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  let route = url.pathname;  if (route.startsWith('/api/oauth/')) route = route.slice(4);  if (route === '/api/healthz') route = '/healthz';

  if (route === '/healthz') {
    return sendJson(res, 200, { ok: true, liveConfigured });
  }
  if (route === '/oauth/login') {
    if (!liveConfigured) return redirect(res, '/?connect_error=not_configured');
    const state = crypto.randomBytes(24).toString('base64url');
    const authorize = new URL(CONFIG.authorizeUrl);
    authorize.searchParams.set('client_id', CLIENT_ID);
    authorize.searchParams.set('redirect_uri', redirectUri(req));
    authorize.searchParams.set('state', state);
    return redirect(res, authorize.toString(), [
      cookie('stallpoint_state', seal({ state, exp: Date.now() + 600000 }), 600),
    ]);
  }
  if (route === '/oauth/callback') {
    const saved = unseal(cookies(req).stallpoint_state);
    const clearState = cookie('stallpoint_state', '', 0);
    if (url.searchParams.get('error')) {
      return redirect(res, '/?connect_error=denied', [clearState]);
    }
    if (!saved || saved.exp < Date.now() ||
        saved.state !== url.searchParams.get('state')) {
      return redirect(res, '/?connect_error=state', [clearState]);
    }
    const code = url.searchParams.get('code');
    if (!code) return redirect(res, '/?connect_error=code', [clearState]);
    try {
      const session = toSession(await tokenRequest({
        grant_type: 'authorization_code', code,
      }));
      return redirect(res, '/', [
        clearState,
        cookie('stallpoint_session', seal(session), 2592000),
      ]);
    } catch (err) {
      console.error('oauth callback:', err.message);
      return redirect(res, '/?connect_error=token', [clearState]);
    }
  }
  if (route === '/api/session') {
    const session = sessionOf(req);
    return sendJson(res, 200, {
      liveConfigured,
      connected: Boolean(session),
      username: session ? session.username : null,
      writesEnabled: WRITES_ENABLED,
    });
  }
  if (route === '/api/logout' && req.method === 'POST') {
    return sendJson(res, 200, { ok: true }, {
      'Set-Cookie': cookie('stallpoint_session', '', 0),
    });
  }
  if (route === '/api/athlete-data' && req.method === 'GET') {
    const session = sessionOf(req);
    if (!session) return sendJson(res, 401, { error: 'not connected' });
    try {
      const data = await clientFor(session).getAthleteData();
      return sendJson(res, 200, data, sessionCookieIfRotated(session));
    } catch (err) {
      console.error('athlete-data:', err.message);
      return sendJson(res, 502, { error: 'Hevy read failed' });
    }
  }
  if (route === '/api/routines' && req.method === 'POST') {
    const session = sessionOf(req);
    if (!session) return sendJson(res, 401, { error: 'not connected' });
    if (!WRITES_ENABLED) {
      return sendJson(res, 403, { error: 'routine writes are not enabled yet' });
    }
    if (req.headers['x-stallpoint'] !== '1') {
      return sendJson(res, 403, { error: 'missing confirmation header' });
    }
    try {
      const payload = JSON.parse(await readBody(req));
      const created = await clientFor(session).createRoutine(payload);
      return sendJson(res, 201, created, sessionCookieIfRotated(session));
    } catch (err) {
      console.error('routines:', err.message);
      return sendJson(res, 502, { error: 'Hevy routine write failed' });
    }
  }
  const asset = STATIC[route];
  if (asset && req.method === 'GET') {
    const file = path.join(__dirname, asset[0]);
    return fs.readFile(file, (err, body) => {
      if (err) return sendJson(res, 404, { error: 'not found' });
      res.writeHead(200, {
        'Content-Type': asset[1],
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'same-origin',
      });
      res.end(body);
    });
  }
  return sendJson(res, 404, { error: 'not found' });
}

function handler(req, res) {
  handle(req, res).catch((err) => {
    console.error(err);
    if (!res.headersSent) sendJson(res, 500, { error: 'server error' });
  });
}
if (require.main === module) {
  http.createServer(handler).listen(PORT, () => {
    console.log('Stallpoint listening on ' + PORT);
  });
}
module.exports = handler;














