import 'dotenv/config';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import { MongoClient } from 'mongodb';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(__dirname, '..', 'frontend');
const PORT = Number(process.env.PORT || 4173);
const isProd = process.env.NODE_ENV === 'production';
const mongoUri = process.env.MONGODB_URI;
const adminEmail = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();

let jwtSecret = process.env.JWT_SECRET || '';
if (!jwtSecret || jwtSecret === 'replace-with-a-long-random-secret' || jwtSecret.length < 32) {
  if (isProd) {
    console.error('FATAL: A strong JWT_SECRET (>= 32 chars) is required in production.');
    process.exit(1);
  }
  jwtSecret = crypto.randomBytes(32).toString('hex');
  console.warn('Warning: Using ephemeral dev JWT_SECRET. Set a strong JWT_SECRET in backend/.env.');
}

if (!mongoUri) {
  console.error('MONGODB_URI is required. Copy backend/.env.example to backend/.env and add your MongoDB connection string.');
}

const allowedOrigins = (process.env.FRONTEND_ORIGIN || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const client = mongoUri ? new MongoClient(mongoUri, { maxPoolSize: 10, minPoolSize: 0, autoSelectFamily: false }) : null;
let db;

/* ---------------- Security Headers & CORS ---------------- */
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: https:; connect-src 'self' " +
      allowedOrigins.join(' ') +
      "; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
  );
  if (isProd) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }

  const origin = req.headers.origin;
  const isLocalDev = !isProd && origin && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  if (origin && (allowedOrigins.includes(origin) || isLocalDev)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

/* ---------------- WhatsApp Cloud API Webhook ----------------
   Meta webhook routes are registered before express.json() so the raw
   request body remains available for signature verification.
*/
const whatsappVerifyToken = process.env.WHATSAPP_VERIFY_TOKEN || '';
const metaAppSecret = process.env.META_APP_SECRET || '';
const whatsappAccessToken = process.env.WHATSAPP_ACCESS_TOKEN || '';
const whatsappPhoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID || '';
const whatsappGraphVersion = process.env.WHATSAPP_GRAPH_VERSION || 'v22.0';

app.get('/api/webhooks/whatsapp', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];
  if (mode === 'subscribe' && whatsappVerifyToken && token === whatsappVerifyToken) {
    return res.status(200).type('text/plain').send(String(challenge || ''));
  }
  return res.sendStatus(403);
});

async function sendWhatsAppText(to, body) {
  if (!whatsappAccessToken || !whatsappPhoneNumberId) {
    console.warn('WhatsApp reply skipped: Cloud API credentials are not configured.');
    return null;
  }
  const response = await fetch('https:' + '/' + '/' + 'graph.facebook.com/' + whatsappGraphVersion + '/' + whatsappPhoneNumberId + '/messages', {
    method: 'POST',
    headers: { Authorization: `Bearer ${whatsappAccessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'text', text: { body } }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`WhatsApp API error (${response.status}): ${JSON.stringify(data)}`);
  return data;
}

app.post('/api/webhooks/whatsapp', express.raw({ type: 'application/json', limit: '2mb' }), async (req, res) => {
  const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
  if (!metaAppSecret) {
    console.error('META_APP_SECRET is not configured.');
    return res.sendStatus(503);
  }

  const signature = String(req.get('x-hub-signature-256') || '');
  const expected = `sha256=${crypto.createHmac('sha256', metaAppSecret).update(rawBody).digest('hex')}`;
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);

  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.sendStatus(401);
  }

  let payload;
  try { payload = JSON.parse(rawBody.toString('utf8')); }
  catch { return res.sendStatus(400); }
  // Acknowledge promptly; Meta retries webhook deliveries that are not acknowledged.
  res.sendStatus(200);

  try {
    if (payload.object !== 'whatsapp_business_account' || !db) return;
    for (const entry of payload.entry || []) {
      for (const change of entry.changes || []) {
        if (change.field !== 'messages') continue;
        const value = change.value || {};
        for (const message of value.messages || []) {
          if (!message.id || !message.from) continue;
          const seen = await db.collection('whatsappMessages').updateOne(
            { _id: message.id },
            { $setOnInsert: { from: message.from, type: message.type || 'unknown', receivedAt: Date.now(), payload: message } },
            { upsert: true }
          );
          if (!seen.upsertedCount) continue;
          const incomingText = String(message.text?.body || '').trim();
          const reply = incomingText.toLowerCase() === 'hi' || incomingText.toLowerCase() === 'hello'
            ? "Welcome to Let's Meat! 🥩\nWe're here to help with your mutton order. Please reply MENU to see how ordering works."
            : "Thanks for contacting Let's Meat! 🥩 Our WhatsApp ordering service is being set up. Please try again shortly or place your order through our website.";
          await sendWhatsAppText(message.from, reply);
        }
        for (const status of value.statuses || []) {
          if (status.id) await db.collection('whatsappMessageStatuses').updateOne(
            { _id: `${status.id}:${status.status}` },
            { $setOnInsert: { messageId: status.id, status: status.status, recipientId: status.recipient_id || '', timestamp: status.timestamp || '', receivedAt: Date.now() } },
            { upsert: true }
          );
        }
      }
    }
  } catch (error) {
    console.error('WhatsApp webhook processing failed:', error.message);
  }
});

app.use(express.json({ limit: '4mb' }));
app.use(cookieParser());

/* ---------------- Rate Limiter ---------------- */
function rateLimit({ windowMs, max, keyFn = (req) => req.ip }) {
  const hits = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [k, entry] of hits) {
      if (entry.resetAt <= now) hits.delete(k);
    }
  }, Math.min(windowMs, 60_000)).unref();

  return (req, res, next) => {
    const key = String(keyFn(req) || 'unknown');
    const now = Date.now();
    let entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(key, entry);
    }
    entry.count += 1;
    if (entry.count > max) {
      return res.status(429).json({ error: 'Too many requests. Please try again later.' });
    }
    next();
  };
}

const apiLimiter = rateLimit({ windowMs: 60_000, max: 200 });
const authLimiter = rateLimit({ windowMs: 15 * 60_000, max: 10 });
const otpSendLimiter = rateLimit({
  windowMs: 15 * 60_000,
  max: 5,
  keyFn: (req) => `${req.ip}:${String(req.body?.phone || '').replace(/\D/g, '').slice(-10)}`,
});
const requestLimiter = rateLimit({ windowMs: 15 * 60_000, max: 5 });

app.use('/api', apiLimiter);

const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/* ---------------- Password Hashing (scrypt) ---------------- */
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

function verifyPassword(password, stored) {
  if (!stored || typeof stored !== 'string') return false;
  if (stored.startsWith('scrypt:')) {
    const [, salt, hex] = stored.split(':');
    if (!salt || !hex) return false;
    const derived = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(hex, 'hex');
    return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
  }
  // Legacy SHA-256 support for initial .env migration
  if (/^[a-f0-9]{64}$/i.test(stored)) {
    const sha = crypto.createHash('sha256').update(password).digest('hex');
    return crypto.timingSafeEqual(Buffer.from(sha, 'hex'), Buffer.from(stored.toLowerCase(), 'hex'));
  }
  return false;
}

/* ---------------- Sanitization & Helpers ---------------- */
function sanitizeDoc(val) {
  if (Array.isArray(val)) return val.map(sanitizeDoc);
  if (val && typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (k.startsWith('$') || k.includes('.')) continue;
      out[k] = sanitizeDoc(v);
    }
    return out;
  }
  return val;
}

async function connect() {
  if (!client) throw new Error('MongoDB is not configured');
  await client.connect();
  db = client.db(process.env.MONGODB_DB || 'letsmeat');
  await Promise.all([
    db.collection('otpCodes').createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    db.collection('orders').createIndex({ uid: 1, createdAt: -1 }),
    db.collection('orders').createIndex({ weekend: 1 }),
    db.collection('walletTx').createIndex({ uid: 1, createdAt: -1 }),
    db.collection('requests').createIndex({ createdAt: -1 }),
  ]).catch(() => {});
}

function requireDb(_req, res, next) {
  if (!db) return res.status(503).json({ error: 'Database not connected.' });
  next();
}

function tokenUser(req) {
  const token = req.cookies?.lm_session;
  if (!token) return null;
  try {
    return jwt.verify(token, jwtSecret);
  } catch {
    return null;
  }
}

function cookieOptions(maxAgeMs) {
  return {
    httpOnly: true,
    sameSite: (isProd && allowedOrigins.length > 0) ? 'none' : 'lax',
    secure: isProd,
    maxAge: maxAgeMs,
  };
}

function requireAdmin(req, res, next) {
  const u = tokenUser(req);
  if (!u || u.role !== 'admin') return res.status(403).json({ error: 'Admin access required.' });
  req.user = u;
  next();
}

function requireUser(req, res, next) {
  const u = tokenUser(req);
  if (!u) return res.status(401).json({ error: 'Please sign in.' });
  req.user = u;
  next();
}

/* ---------------- Health & Auth Routes ---------------- */
app.get('/api/health', async (_req, res) => {
  if (!db) return res.status(503).json({ ok: false, error: 'Database not connected.' });
  try {
    await db.command({ ping: 1 });
    res.json({ ok: true, db: 'mongodb', database: db.databaseName });
  } catch {
    res.status(503).json({ ok: false, error: 'Database unavailable.' });
  }
});

app.post('/api/auth/admin/login', authLimiter, requireDb, asyncHandler(async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  if (!adminEmail || email !== adminEmail) {
    return res.status(403).json({ error: 'This email is not an admin account.' });
  }
  const authDoc = await db.collection('authConfig').findOne({ _id: 'admin' });
  const storedHash = authDoc?.passwordHash || process.env.ADMIN_PASSWORD_HASH;
  if (!storedHash || !verifyPassword(password, storedHash)) {
    return res.status(401).json({ error: 'Wrong email or password.' });
  }
  // Upgrade legacy SHA-256 hash to scrypt on successful login
  if (!storedHash.startsWith('scrypt:')) {
    await db.collection('authConfig').updateOne(
      { _id: 'admin' },
      { $set: { passwordHash: hashPassword(password), updatedAt: Date.now() } },
      { upsert: true }
    );
  }
  const u = { uid: 'admin', email: adminEmail, name: 'Admin', provider: 'password', role: 'admin' };
  res.cookie('lm_session', jwt.sign(u, jwtSecret, { expiresIn: '7d' }), cookieOptions(7 * 864e5));
  res.json(u);
}));

app.post('/api/auth/admin/password', authLimiter, requireDb, requireAdmin, asyncHandler(async (req, res) => {
  const oldPw = String(req.body?.oldPassword || '');
  const newPw = String(req.body?.newPassword || '');
  if (!newPw || newPw.length < 8) {
    return res.status(400).json({ error: 'New password must be at least 8 characters.' });
  }
  const authDoc = await db.collection('authConfig').findOne({ _id: 'admin' });
  const storedHash = authDoc?.passwordHash || process.env.ADMIN_PASSWORD_HASH;
  if (!storedHash || !verifyPassword(oldPw, storedHash)) {
    return res.status(401).json({ error: 'Current password is wrong.' });
  }
  await db.collection('authConfig').updateOne(
    { _id: 'admin' },
    { $set: { passwordHash: hashPassword(newPw), updatedAt: Date.now() } },
    { upsert: true }
  );
  res.json({ ok: true });
}));

app.post('/api/auth/otp/send', otpSendLimiter, requireDb, asyncHandler(async (req, res) => {
  const phone = String(req.body?.phone || '').replace(/[^0-9]/g, '').slice(-10);
  if (!/^[6-9]\d{9}$/.test(phone)) {
    return res.status(400).json({ error: 'Enter a valid 10-digit mobile number.' });
  }
  const code = String(crypto.randomInt(100000, 1000000));
  await db.collection('otpCodes').updateOne(
    { phone },
    { $set: { codeHash: crypto.createHash('sha256').update(code).digest('hex'), expiresAt: new Date(Date.now() + 10 * 60 * 1000), attempts: 0 } },
    { upsert: true }
  );
  if (!isProd && process.env.ALLOW_DEMO_OTP !== 'false') {
    return res.json({ channel: 'demo', demoCode: code });
  }
  res.json({ channel: 'whatsapp' });
}));

app.post('/api/auth/otp/verify', authLimiter, requireDb, asyncHandler(async (req, res) => {
  const phone = String(req.body?.phone || '').replace(/[^0-9]/g, '').slice(-10);
  const code = String(req.body?.code || '').trim();
  const otp = await db.collection('otpCodes').findOne({ phone });
  if (!otp || otp.expiresAt <= new Date()) {
    return res.status(400).json({ error: 'Code expired. Please resend.' });
  }
  if (otp.attempts >= 5) {
    return res.status(429).json({ error: 'Too many wrong attempts. Please resend.' });
  }
  const codeHash = crypto.createHash('sha256').update(code).digest('hex');
  if (!otp.codeHash || !crypto.timingSafeEqual(Buffer.from(codeHash, 'hex'), Buffer.from(otp.codeHash, 'hex'))) {
    await db.collection('otpCodes').updateOne({ phone }, { $inc: { attempts: 1 } });
    return res.status(401).json({ error: 'Wrong code. Please try again.' });
  }
  await db.collection('otpCodes').deleteOne({ phone });
  const uid = 'p_91' + phone;
  const prof = await db.collection('users').findOne({ _id: uid });
  const u = { uid, phone: '+91' + phone, email: '', name: prof?.name || '', provider: 'phone', role: 'customer' };
  res.cookie('lm_session', jwt.sign(u, jwtSecret, { expiresIn: '30d' }), cookieOptions(30 * 864e5));
  res.json(u);
}));

app.post('/api/auth/logout', (_req, res) => {
  res.clearCookie('lm_session', cookieOptions(0));
  res.json({ ok: true });
});

app.get('/api/auth/me', asyncHandler(async (req, res) => {
  const u = tokenUser(req);
  if (!u) return res.json(null);
  if (db && u.role === 'customer' && !u.name) {
    const prof = await db.collection('users').findOne({ _id: u.uid });
    if (prof?.name) u.name = prof.name;
  }
  res.json(u);
}));

/* ---------------- Server-side Order Placement ---------------- */
app.post('/api/orders', requireDb, requireUser, asyncHandler(async (req, res) => {
  const u = req.user;
  const body = sanitizeDoc(req.body || {});
  const productId = String(body.productId || '').trim();
  const weightKg = Number(body.weightKg);
  const societyKey = String(body.societyKey || '').trim();
  const weekend = String(body.weekend || '').trim();

  if (!productId || !Number.isFinite(weightKg) || weightKg <= 0 || weightKg > 20 || !societyKey || !weekend) {
    return res.status(400).json({ error: 'Invalid order details.' });
  }

  // Look up authoritative product price from DB (fall back to client price only if products collection not yet seeded)
  const product = await db.collection('products').findOne({ _id: productId });
  const pricePerKg = product ? Number(product.price ?? product.pricePerKg) : Number(body.pricePerKg);
  if (!Number.isFinite(pricePerKg) || pricePerKg <= 0) {
    return res.status(400).json({ error: 'Invalid product price.' });
  }

  const profile = (await db.collection('users').findOne({ _id: u.uid })) || {};
  const wallet = Math.max(0, Number(profile.wallet) || 0);
  const subtotal = Math.round(pricePerKg * weightKg);
  const walletUsed = Math.min(wallet, subtotal);
  const id = crypto.randomBytes(10).toString('base64url');

  const order = {
    uid: u.uid,
    email: u.email || '',
    name: String(body.name || profile.name || '').slice(0, 120),
    phone: String(body.phone || profile.phone || u.phone || '').slice(0, 20),
    flat: String(body.flat || profile.flat || '').slice(0, 80),
    productId,
    productName: String(product?.name || body.productName || '').slice(0, 120),
    pricePerKg,
    weightKg,
    societyKey,
    societyName: String(body.societyName || '').slice(0, 160),
    slot: String(body.slot || '').slice(0, 80),
    weekend,
    notes: String(body.notes || '').slice(0, 300),
    subtotal,
    walletUsed,
    total: subtotal - walletUsed,
    status: 'paid',
    payment: { method: 'pending-gateway' },
    createdAt: Date.now(),
  };

  await db.collection('orders').insertOne({ _id: id, ...order });
  if (walletUsed > 0) {
    await db.collection('users').updateOne({ _id: u.uid }, { $set: { wallet: wallet - walletUsed } }, { upsert: true });
    const txId = crypto.randomBytes(10).toString('base64url');
    await db.collection('walletTx').insertOne({
      _id: txId,
      uid: u.uid,
      amount: -walletUsed,
      reason: 'Used on order #' + id.slice(-6).toUpperCase(),
      createdAt: Date.now(),
    });
  }
  const progId = `${weekend}_${societyKey}`;
  await db.collection('progress').updateOne({ _id: progId }, { $inc: { kg: weightKg, orders: 1 } }, { upsert: true });

  res.json({ id, ...order });
}));

/* ---------------- Role-Based Collection Access ---------------- */
const publicCollections = new Set(['settings', 'products', 'posts', 'media', 'progress', 'communityOverrides', 'customSocieties', 'societies']);
const adminOnlyCollections = new Set(['settings', 'products', 'posts', 'media', 'communityOverrides', 'customSocieties', 'societies', 'settlements']);
const customerOwnedCollections = new Set(['orders', 'walletTx']);

function collectionGuard(req, res, next) {
  const c = req.params.collection;
  if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(c) || c === 'authConfig' || c === 'otpCodes') {
    return res.status(400).json({ error: 'Invalid collection.' });
  }
  const u = tokenUser(req);

  // Public reads for catalog/settings/progress
  if (req.method === 'GET' && publicCollections.has(c)) return next();

  // Public community interest submission (rate-limited)
  if (req.method === 'POST' && c === 'requests' && req.path === '/') {
    return requestLimiter(req, res, next);
  }

  // Admins have full access
  if (u?.role === 'admin') return next();

  if (!u) return res.status(401).json({ error: 'Please sign in.' });
  if (adminOnlyCollections.has(c)) return res.status(403).json({ error: 'Admin access required.' });

  // Customer self-profile access (cannot alter wallet or role)
  if (c === 'users') {
    const segs = req.path.split('/').filter(Boolean);
    const targetId = segs.length === 1 ? decodeURIComponent(segs[0]) : '';
    if ((req.method === 'GET' || req.method === 'PUT') && targetId && targetId === u.uid) {
      return next();
    }
    return res.status(403).json({ error: 'Not allowed.' });
  }

  // Customer own orders / walletTx (read-only via /api/db; orders are created via POST /api/orders)
  if (customerOwnedCollections.has(c) && req.method === 'GET') {
    return next();
  }

  // Authenticated progress increment (bounded)
  if (req.method === 'POST' && c === 'progress' && req.path.endsWith('/incr')) {
    return next();
  }

  return res.status(403).json({ error: 'Not allowed.' });
}

app.use('/api/db/:collection', requireDb, collectionGuard);

app.get('/api/db/:collection', asyncHandler(async (req, res) => {
  const u = tokenUser(req);
  const c = req.params.collection;
  const filter = {};
  if (typeof req.query.field === 'string' && /^[A-Za-z0-9_.-]+$/.test(req.query.field) && req.query.value !== undefined) {
    filter[req.query.field] = String(req.query.value);
  }
  if (customerOwnedCollections.has(c) && u?.role !== 'admin') {
    filter.uid = u.uid;
  }
  const docs = await db.collection(c).find(filter).toArray();
  res.json(docs.map((d) => { const { _id, ...rest } = d; return { id: String(_id), ...rest }; }));
}));

app.get('/api/db/:collection/:id', asyncHandler(async (req, res) => {
  const u = tokenUser(req);
  const c = req.params.collection;
  const d = await db.collection(c).findOne({ _id: req.params.id });
  if (!d) return res.status(404).json(null);
  if (customerOwnedCollections.has(c) && u?.role !== 'admin' && d.uid !== u?.uid) {
    return res.status(403).json({ error: 'Not allowed.' });
  }
  const { _id, ...rest } = d;
  res.json({ id: String(_id), ...rest });
}));

app.put('/api/db/:collection/:id', asyncHandler(async (req, res) => {
  const u = tokenUser(req);
  const c = req.params.collection;
  const merge = req.query.merge !== 'false';
  const data = sanitizeDoc({ ...req.body });
  delete data.id;
  delete data._id;

  // Prevent customers from modifying protected fields on their profile
  if (c === 'users' && u?.role !== 'admin') {
    delete data.wallet;
    delete data.role;
    delete data.uid;
  }

  if (merge) {
    await db.collection(c).updateOne({ _id: req.params.id }, { $set: data }, { upsert: true });
  } else {
    await db.collection(c).replaceOne({ _id: req.params.id }, data, { upsert: true });
  }
  res.json({ id: req.params.id });
}));

app.post('/api/db/:collection', asyncHandler(async (req, res) => {
  const c = req.params.collection;
  const raw = sanitizeDoc({ ...req.body });
  const id = (typeof raw.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(raw.id))
    ? raw.id
    : crypto.randomBytes(10).toString('base64url');
  delete raw.id;
  delete raw._id;

  const data = c === 'requests'
    ? {
        community: String(raw.community || '').trim().slice(0, 160),
        societyKey: raw.societyKey ? String(raw.societyKey).slice(0, 80) : null,
        flats: Math.max(1, Math.min(50000, Number(raw.flats) || 1)),
        area: String(raw.area || '').trim().slice(0, 120),
        admin: String(raw.admin || '').trim().slice(0, 120),
        interested: Math.max(0, Math.min(50000, Number(raw.interested) || 0)),
        status: 'new',
        createdAt: Date.now(),
      }
    : raw;

  await db.collection(c).updateOne({ _id: id }, { $set: data }, { upsert: true });
  res.json({ id });
}));

app.delete('/api/db/:collection/:id', asyncHandler(async (req, res) => {
  await db.collection(req.params.collection).deleteOne({ _id: req.params.id });
  res.json({ ok: true });
}));

app.post('/api/db/:collection/:id/incr', asyncHandler(async (req, res) => {
  const u = tokenUser(req);
  const c = req.params.collection;
  const { field, amount } = req.body || {};
  if (typeof field !== 'string' || !/^\w+$/.test(field) || typeof amount !== 'number' || !Number.isFinite(amount)) {
    return res.status(400).json({ error: 'Invalid increment.' });
  }
  if (u?.role !== 'admin' && (c !== 'progress' || !['kg', 'orders'].includes(field) || amount <= 0 || amount > 50)) {
    return res.status(403).json({ error: 'Not allowed.' });
  }
  await db.collection(c).updateOne({ _id: req.params.id }, { $inc: { [field]: amount } }, { upsert: true });
  res.json({ ok: true });
}));

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API route not found.' });
});

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: isProd ? 'Internal server error.' : (err?.message || 'Internal server error.') });
});

app.use(express.static(frontendDir, { extensions: ['html'], dotfiles: 'deny' }));
app.get('*', (_req, res) => res.sendFile(path.join(frontendDir, 'index.html')));

connect()
  .then(() => app.listen(PORT, () => console.log(`Lets Meat backend running at http://localhost:${PORT}`)))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
