import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import bcrypt from 'bcrypt';
import { networkInterfaces } from 'node:os';
import cookieParser from 'cookie-parser';
import { rateLimit } from 'express-rate-limit';
import { field, id, profile, requireThat } from './domain.js';

const lifespan = 30 * 24 * 60 * 60 * 1000;
const token = () => randomBytes(32).toString('hex');

export function limited(limit) {
  return rateLimit({ windowMs: 15 * 60 * 1000, limit, standardHeaders: 'draft-8',
    legacyHeaders: false, message: { error: 'Too many requests. Please try again later.' } });
}

function password(value) {
  requireThat(typeof value === 'string' && value.length >= 8 && Buffer.byteLength(value) <= 72,
    400, 'Use at least 8 characters and at most 72 UTF-8 bytes for your password.');
  return value;
}

function same(a, b) {
  return typeof a === 'string' && typeof b === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) &&
    timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

export async function createSecurity(store, config) {
  const cookies = cookieParser(config.secret);
  const options = { signed: true, httpOnly: true, sameSite: 'lax', secure: config.production, path: '/' };
  const origins = new Set([config.origin, ...(process.env.NGROK_ORIGINS || '').split(',')].map(s => s?.trim()).filter(Boolean));
  for (const origin of origins) {
    const url = new URL(origin);
    if (url.origin !== origin || url.hostname.includes('*') || (url.protocol !== 'https:' && origin !== config.origin)) throw new Error('Configure exact public HTTPS origins.');
  }
  function forwardedTLS(req) {
    return (process.env.TRUST_PROXY === '1' || origins.size > 0) &&
      ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress) && req.headers['x-forwarded-proto'] === 'https';
  }
  const cookieOptions = req => ({...options, secure: options.secure || !!req.socket.encrypted || forwardedTLS(req)});
  const dummyHash = await bcrypt.hash(token(), 11);
  const hashToken = value => createHmac('sha256', config.secret).update(value).digest('hex');
  const sessionFor = req => {
    const raw = req.signedCookies?.together_session;
    if (typeof raw !== 'string') return null;
    const digest = hashToken(raw);
    return store.read().sessions.find(item => item.digest === digest && item.expiresAt > Date.now()) ?? null;
  };
  function originOkay(req) {
    let origin = req.headers.origin;
    if (!origin && req.headers.referer) {
      try { origin = new URL(req.headers.referer).origin; } catch { return false; }
    }
    if (req.headers['sec-fetch-site'] === 'cross-site') return false;
    if (!origin) return true;
    if (origins.has(origin) && (req.socket.encrypted || forwardedTLS(req))) return true;
    const local = ['localhost','127.0.0.1','[::1]', ...Object.values(networkInterfaces()).flat().filter(Boolean).map(i => i.address)];
    return !config.production && local.some(host => req.headers.host === host + ':' + req.socket.localPort) &&
      origin === 'http://' + req.headers.host;
  }
  function authorize(req, res, next) {
    const session = sessionFor(req);
    requireThat(session, 401, 'Sign in to continue.');
    req.session = session;
    req.userId = session.userId;
    next();
  }
  function assertSession(db, req) {
    requireThat(db.sessions.some(item => item.id === req.session.id && item.expiresAt > Date.now()),
      401, 'Your session expired. Sign in again.');
  }
  function csrf(req, res, next) {
    const reason = !originOkay(req) ? 'origin' : !same(req.get('x-csrf-token'), req.session?.csrf ?? req.signedCookies.together_csrf) ? 'csrf-token' : null;
    if (reason) console.warn('Request rejected', {method:req.method, reason, forwardedTLS:forwardedTLS(req)});
    requireThat(!reason, 403, 'Refresh the page and try again.');
    next();
  }
  function addSession(db, userId, raw, oldSession) {
    const session = { id: id(), userId, digest: hashToken(raw), csrf: token(), expiresAt: Date.now() + lifespan };
    db.sessions = db.sessions.filter(item => item.id !== oldSession && item.expiresAt > Date.now());
    db.sessions.push(session);
    return session;
  }
  function sendSession(res, raw, session, user, status = 200) {
    res.cookie('together_session', raw, { ...cookieOptions(res.req), maxAge: lifespan });
    res.clearCookie('together_csrf', options);
    res.status(status).json({ user: profile(user), csrf: session.csrf });
  }
  function mount(app, disconnect) {
    app.get('/api/session', (req, res) => {
      const session = sessionFor(req);
      if (session) return res.json({ user: profile(store.read().users.find(user => user.id === session.userId)), csrf: session.csrf });
      const csrfToken = req.signedCookies.together_csrf || token();
      res.cookie('together_csrf', csrfToken, { ...cookieOptions(req), maxAge: 3600000 });
      res.json({ user: null, csrf: csrfToken });
    });

    app.post('/api/register', limited(20), csrf, async (req, res) => {
      const username = field(req.body?.username, 'Username', 32, true);
      requireThat(/^[a-zA-Z0-9_.-]{3,32}$/.test(username), 400, 'Use 3–32 letters, numbers, dots, dashes or underscores.');
      requireThat(req.body.password === req.body.confirm, 400, 'Passwords must match.');
      const name = field(req.body.name, 'Display name', 60);
      const passwordHash = await bcrypt.hash(password(req.body.password), 11);
      const user = { id: id(), username, usernameKey: username.toLowerCase(), name, passwordHash, avatar: null };
      const previous = sessionFor(req);
      const raw = token();
      const session = await store.mutate(db => {
        requireThat(!db.users.some(item => item.usernameKey === user.usernameKey), 409, 'That username is taken.');
        db.users.push(user);
        return addSession(db, user.id, raw, previous?.id);
      });
      if (previous) disconnect(previous.id);
      sendSession(res, raw, session, user, 201);
    });

    app.post('/api/login', limited(25), csrf, async (req, res) => {
      const username = field(req.body?.username, 'Username', 32);
      const pass = req.body?.password;
      const user = store.read().users.find(item => item.usernameKey === username.toLowerCase());
      requireThat(typeof pass === 'string' && Buffer.byteLength(pass) <= 72 &&
        await bcrypt.compare(pass, user?.passwordHash ?? dummyHash) && user, 401, 'Incorrect username or password.');
      const raw = token();
      const previous = sessionFor(req);
      const session = await store.mutate(db => {
        requireThat(db.users.find(item => item.id === user.id)?.passwordHash === user.passwordHash,
          401, 'Sign in again with your current password.');
        return addSession(db, user.id, raw, previous?.id);
      });
      if (previous) disconnect(previous.id);
      sendSession(res, raw, session, user);
    });

    app.post('/api/logout', authorize, csrf, async (req, res) => {
      await store.mutate(db => { db.sessions = db.sessions.filter(item => item.id !== req.session.id); });
      disconnect(req.session.id);
      res.clearCookie('together_session', options).json({ ok: true });
    });

    app.post('/api/password', authorize, csrf, limited(20), async (req, res) => {
      const current = store.read().users.find(item => item.id === req.userId);
      requireThat(typeof req.body?.current === 'string' && Buffer.byteLength(req.body.current) <= 72 &&
        await bcrypt.compare(req.body.current, current.passwordHash), 400, 'Incorrect current password.');
      requireThat(req.body.password === req.body.confirm, 400, 'Passwords must match.');
      const passwordHash = await bcrypt.hash(password(req.body.password), 11);
      const raw = token();
      const { user, session, revoked } = await store.mutate(db => {
        assertSession(db, req);
        const user = db.users.find(item => item.id === req.userId);
        requireThat(user.passwordHash === current.passwordHash, 409, 'Your password changed. Sign in again.');
        user.passwordHash = passwordHash;
        const revoked = db.sessions.filter(item => item.userId === req.userId);
        db.sessions = db.sessions.filter(item => item.userId !== req.userId);
        return { user, revoked, session: addSession(db, user.id, raw) };
      });
      sendSession(res, raw, session, user);
      for (const item of revoked) disconnect(item.id);
    });
  }
  return { cookies, sessionFor, originOkay, authorize, csrf, assertSession, mount };
}
