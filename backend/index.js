import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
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

/* ---------------- WhatsApp Cloud API ----------------
   Meta webhook routes are registered before express.json() so the raw
   request body remains available for signature verification.
*/
const whatsappVerifyToken = (process.env.WHATSAPP_VERIFY_TOKEN || '').trim();
const metaAppSecret = (process.env.META_APP_SECRET || '').trim();
const whatsappAccessToken = (process.env.WHATSAPP_ACCESS_TOKEN || '').trim();
const whatsappPhoneNumberId = (process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim();
const whatsappGraphVersion = process.env.WHATSAPP_GRAPH_VERSION || 'v22.0';
const whatsappConfigured = Boolean(whatsappAccessToken && whatsappPhoneNumberId);
// Authentication template used for customer login codes (must be approved in Meta WhatsApp Manager).
const otpTemplateName = (process.env.WHATSAPP_OTP_TEMPLATE || 'login_otp').trim();
const otpTemplateLang = (process.env.WHATSAPP_OTP_TEMPLATE_LANG || 'en').trim();
// Auto-replies are OFF unless explicitly enabled, so they cannot talk over manual conversations.
const autoReplyEnabled = (process.env.WHATSAPP_AUTOREPLY || '').trim().toLowerCase() === 'on';
const autoReplyCooldownMs = Math.max(1, Number(process.env.WHATSAPP_AUTOREPLY_COOLDOWN_MIN) || 360) * 60_000;
const MAX_INBOUND_AGE_MS = 10 * 60_000; // never auto-reply to old messages (e.g. backlog after downtime)

app.get('/api/webhooks/whatsapp', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];
  if (mode === 'subscribe' && whatsappVerifyToken && token === whatsappVerifyToken) {
    return res.status(200).type('text/plain').send(String(challenge || ''));
  }
  if (!whatsappVerifyToken) console.error('WhatsApp webhook verification failed: WHATSAPP_VERIFY_TOKEN is not set.');
  else console.warn('WhatsApp webhook verification failed: mode/token mismatch.');
  return res.sendStatus(403);
});

async function graphSend(payload) {
  if (!whatsappConfigured) throw new Error('WhatsApp Cloud API credentials are not configured.');
  const url = `https://graph.facebook.com/${whatsappGraphVersion}/${whatsappPhoneNumberId}/messages`;
  const response = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${whatsappAccessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', ...payload }),
    signal: AbortSignal.timeout(10_000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    // Log Meta's error code/message only; never log tokens or message bodies.
    throw new Error(`WhatsApp API error (${response.status}): ${data?.error?.code ?? ''} ${data?.error?.message ?? ''}`.trim());
  }
  return data;
}

const sendWhatsAppText = (to, body) => graphSend({ to, type: 'text', text: { body } });

// Sends a login code with an approved WhatsApp *authentication* template (copy-code button).
const sendWhatsAppOtp = (to, code) => graphSend({
  to,
  type: 'template',
  template: {
    name: otpTemplateName,
    language: { code: otpTemplateLang },
    components: [
      { type: 'body', parameters: [{ type: 'text', text: code }] },
      { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: code }] },
    ],
  },
});

// Claims the right to auto-reply to this number. Returns false if a human has taken over,
// or if we already auto-replied within the cooldown window.
async function claimAutoReply(from) {
  const now = Date.now();
  try {
    const r = await db.collection('whatsappConversations').updateOne(
      { _id: from, handover: { $ne: true }, $or: [{ lastAutoReplyAt: { $exists: false } }, { lastAutoReplyAt: { $lt: now - autoReplyCooldownMs } }] },
      { $set: { lastAutoReplyAt: now } },
      { upsert: true }
    );
    return Boolean(r.upsertedCount || r.modifiedCount);
  } catch (err) {
    if (err?.code === 11000) return false; // conversation exists but is on handover or in cooldown
    throw err;
  }
}

/* ---- Customers and conversations (shared MongoDB collections: users, whatsappConversations, whatsappMessages) ---- */
const HUMAN_ACTIVE_MS = 24 * 3600_000; // no auto-reply for 24h after a person answered from the Business app
const digitsOnly = (v) => String(v || '').replace(/\D/g, '');
// Same id scheme as the website's phone login (p_91 + 10 digits), so one person is one customer record.
const customerUid = (waId) => 'p_' + digitsOnly(waId);
const prettyPhone = (waId) => { const d = digitsOnly(waId); return /^91\d{10}$/.test(d) ? '+91 ' + d.slice(2) : '+' + d; };

function previewOf(m) {
  let t = '';
  if (m.type === 'text') t = m.text?.body || '';
  else if (m.type === 'button') t = m.button?.text || '';
  else if (m.type === 'interactive') t = m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || '';
  else if (['image', 'video', 'document', 'audio'].includes(m.type)) t = m[m.type]?.caption || `[${m.type}]`;
  else if (m.type === 'location') t = '[location]';
  else t = `[${m.type || 'message'}]`;
  return String(t).slice(0, 500);
}

// Who is this? Meta may omit the phone number for users who have a WhatsApp username; then only the
// business-scoped user id (BSUID) is available. Conversation id = phone digits, or "b_<bsuid>" without a phone.
const bsuidOf = (m) => String(m?.from_user_id || m?.user_id || '');
const convIdFor = (phone, bsuid) => phone || (bsuid ? 'b_' + bsuid : '');

// Creates the customer on first contact. Never overwrites an existing customer's name, wallet or address.
async function upsertCustomer({ phone, bsuid, profileName }) {
  const uid = phone ? customerUid(phone) : 'b_' + bsuid;
  await db.collection('users').updateOne(
    { _id: uid },
    {
      $setOnInsert: { createdAt: Date.now(), source: 'whatsapp', phone: phone ? prettyPhone(phone) : '' },
      $set: { ...(phone ? { waId: phone } : {}), ...(bsuid ? { bsuid } : {}), lastWhatsappAt: Date.now(), ...(profileName ? { waProfileName: String(profileName).slice(0, 120) } : {}) },
    },
    { upsert: true }
  );
  return uid;
}

// Persists one inbound customer message. Returns true the first time it is fully processed.
// Safe to retry: if an earlier attempt stored the message but failed before updating the customer and
// conversation, the retry finishes that work (the message is only marked `done` at the very end).
async function storeInboundMessage(message, profileName) {
  const phone = digitsOnly(message.from);
  const bsuid = bsuidOf(message);
  const convId = convIdFor(phone, bsuid);
  if (!message.id || !convId) return false;
  const preview = previewOf(message);
  const seen = await db.collection('whatsappMessages').updateOne(
    { _id: message.id },
    { $setOnInsert: { direction: 'in', phone: convId, from: message.from || '', type: message.type || 'unknown', text: preview, receivedAt: Date.now(), timestamp: message.timestamp || '', payload: message, done: false } },
    { upsert: true }
  );
  if (!seen.upsertedCount) {
    const existing = await db.collection('whatsappMessages').findOne({ _id: message.id }, { projection: { done: 1 } });
    if (!existing || existing.done) return false; // Meta retry of a message that was fully processed
  }
  const uid = await upsertCustomer({ phone, bsuid, profileName });
  const now = Date.now();
  await db.collection('whatsappConversations').updateOne(
    { _id: convId },
    {
      $set: { phone: convId, uid, ...(bsuid ? { bsuid } : {}), lastInboundAt: now, lastMessageAt: now, lastMessagePreview: preview, lastDirection: 'in', ...(profileName ? { name: String(profileName).slice(0, 120) } : {}) },
      $inc: { unread: 1 },
      $setOnInsert: { createdAt: now, handover: false },
    },
    { upsert: true }
  );
  await db.collection('whatsappMessages').updateOne({ _id: message.id }, { $set: { done: true } });
  return true;
}

// Messages YOU send from the WhatsApp Business app (Coexistence "smb_message_echoes"), so the thread shows both sides.
// `contacts` is the webhook's contacts[] (used when the echo has no phone number in `to`).
async function storeEchoMessage(echo, contacts = []) {
  if (!echo || !echo.id) return;
  // Edits and deletions made in the app change an earlier message; they are not new messages.
  if (echo.type === 'revoke') {
    const orig = echo.revoke?.original_message_id;
    if (orig) await db.collection('whatsappMessages').updateOne({ _id: orig }, { $set: { revoked: true, revokedAt: Date.now() } });
    return;
  }
  if (echo.type === 'edit') {
    const orig = echo.edit?.original_message_id;
    if (orig) await db.collection('whatsappMessages').updateOne({ _id: orig }, { $set: { text: previewOf(echo.edit?.message || {}), edited: true, editedAt: Date.now() } });
    return;
  }
  const bsuid = String(echo.to_user_id || '');
  let phone = digitsOnly(echo.to);
  if (!phone && bsuid) phone = digitsOnly((contacts.find((c) => String(c.user_id || '') === bsuid) || {}).wa_id);
  let convId = phone;
  if (!convId && bsuid) convId = (await db.collection('whatsappConversations').findOne({ bsuid }, { projection: { _id: 1 } }))?._id || 'b_' + bsuid;
  if (!convId) return; // nothing to attach it to
  const preview = previewOf(echo);
  const seen = await db.collection('whatsappMessages').updateOne(
    { _id: echo.id },
    { $setOnInsert: { direction: 'out', via: 'business_app', phone: convId, from: digitsOnly(echo.from), to: convId, type: echo.type || 'unknown', text: preview, receivedAt: Date.now(), timestamp: echo.timestamp || '', payload: echo, done: true } },
    { upsert: true }
  );
  if (!seen.upsertedCount) return;
  const now = Date.now();
  await db.collection('whatsappConversations').updateOne(
    { _id: convId },
    {
      $set: { phone: convId, uid: phone ? customerUid(phone) : convId, ...(bsuid ? { bsuid } : {}), lastEchoAt: now, lastMessageAt: now, lastMessagePreview: 'You: ' + preview, lastDirection: 'out' },
      $setOnInsert: { createdAt: now, handover: false },
    },
    { upsert: true }
  );
}

// Records a message our own server sent (the automatic reply) so the admin thread shows it.
async function storeAutoReplyMessage(wamid, phone, text) {
  if (!wamid) return;
  const now = Date.now();
  await db.collection('whatsappMessages').updateOne(
    { _id: wamid },
    { $setOnInsert: { direction: 'out', via: 'auto_reply', phone, to: phone, type: 'text', text: String(text).slice(0, 500), receivedAt: now, payload: {}, done: true } },
    { upsert: true }
  );
  await db.collection('whatsappConversations').updateOne(
    { _id: phone },
    { $set: { lastMessageAt: now, lastMessagePreview: 'Auto-reply: ' + String(text).slice(0, 200), lastDirection: 'out' } }
  );
}

// Optional, best-effort automatic reply. Runs after the webhook has been acknowledged.
async function autoReplyTo(message) {
  // Only plain text messages are auto-answered. Images, audio, stickers, reactions,
  // interactive replies etc. are stored but never trigger an automatic reply.
  if (!autoReplyEnabled || message.type !== 'text' || !digitsOnly(message.from)) return; // needs a phone number to send to
  const sentAtMs = Number(message.timestamp) * 1000;
  if (Number.isFinite(sentAtMs) && Date.now() - sentAtMs > MAX_INBOUND_AGE_MS) return;
  // A person has been answering this customer from the Business app: stay out of the way.
  const conv = await db.collection('whatsappConversations').findOne({ _id: digitsOnly(message.from) });
  if (conv?.lastEchoAt && Date.now() - conv.lastEchoAt < HUMAN_ACTIVE_MS) return;
  if (!(await claimAutoReply(digitsOnly(message.from)))) return;

  const reply = (process.env.WHATSAPP_WELCOME_TEXT || '').trim() ||
    "Welcome to Let's Meat! 🥩 Tell us what you'd like, the quantity in kg, and your apartment community. Our team will confirm your order here shortly.";
  const sent = await sendWhatsAppText(message.from, reply);
  await storeAutoReplyMessage(sent?.messages?.[0]?.id, digitsOnly(message.from), reply).catch((e) => console.error('Could not record auto-reply:', e.message));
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
  // If the database is not ready, answer 503 so Meta retries later instead of losing the event.
  if (!db) return res.sendStatus(503);
  if (payload.object !== 'whatsapp_business_account') return res.sendStatus(200);

  // Step 1: durably store every message and status BEFORE acknowledging. If storing fails we answer
  // 500 and Meta redelivers the same payload (storing is idempotent), so nothing is lost.
  const newMessages = [];
  try {
    for (const entry of payload.entry || []) {
      for (const change of entry.changes || []) {
        const value = change.value || {};
        if (change.field === 'messages') {
          const names = new Map();
          for (const c of value.contacts || []) { if (c.wa_id) names.set(digitsOnly(c.wa_id), c.profile?.name); if (c.user_id) names.set('b:' + c.user_id, c.profile?.name); }
          for (const message of value.messages || []) {
            if (!message.id) continue;
            const nm = names.get(digitsOnly(message.from)) || names.get('b:' + bsuidOf(message));
            if (await storeInboundMessage(message, nm)) newMessages.push(message);
          }
          for (const status of value.statuses || []) {
            if (!status.id) continue;
            await db.collection('whatsappMessageStatuses').updateOne(
              { _id: `${status.id}:${status.status}` },
              { $setOnInsert: { messageId: status.id, status: status.status, recipientId: status.recipient_id || '', timestamp: status.timestamp || '', errors: (status.errors || []).map((e) => ({ code: e.code, title: e.title })), receivedAt: Date.now() } },
              { upsert: true }
            );
            if (status.status === 'failed') console.error('WhatsApp delivery failed:', JSON.stringify((status.errors || []).map((e) => ({ code: e.code, title: e.title }))));
          }
          for (const err of value.errors || []) console.error('WhatsApp webhook error:', err?.code, err?.title);
        } else if (change.field === 'smb_message_echoes') {
          for (const echo of value.message_echoes || []) await storeEchoMessage(echo, value.contacts || []);
        }
        // 'history' and 'smb_app_state_sync' (Coexistence onboarding sync) are acknowledged and not stored yet.
      }
    }
  } catch (error) {
    console.error('WhatsApp webhook storage failed:', error.message);
    return res.sendStatus(500);
  }
  res.sendStatus(200);

  // Step 2: best-effort follow-up work (auto-reply). A failure here never affects stored data.
  for (const message of newMessages) {
    try { await autoReplyTo(message); }
    catch (error) { console.error('WhatsApp auto-reply failed:', error.message); }
  }
});

// Liveness check for the hosting platform: confirms the process is up without touching MongoDB.
app.get('/healthz', (_req, res) => res.json({ ok: true }));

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
// Per-phone cap regardless of IP: each OTP is a billed WhatsApp authentication message.
const otpPhoneLimiter = rateLimit({
  windowMs: 15 * 60_000,
  max: 3,
  keyFn: (req) => `otp:${String(req.body?.phone || '').replace(/\D/g, '').slice(-10)}`,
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
    db.collection('whatsappMessages').createIndex({ phone: 1, receivedAt: -1 }),
    db.collection('whatsappConversations').createIndex({ lastMessageAt: -1 }),
    db.collection('whatsappConversations').createIndex({ bsuid: 1 }, { sparse: true }),
  ]).catch((e) => console.error('Index creation failed (continuing):', e.message));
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
  if (!db) return res.status(503).json({ ok: false });
  try {
    await db.command({ ping: 1 });
    res.json({ ok: true });
  } catch {
    res.status(503).json({ ok: false });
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

const OTP_RESEND_COOLDOWN_MS = 30_000;
const OTP_MAX_ATTEMPTS = 5;
// Codes are stored as a keyed hash (HMAC with the server secret), never in plain text.
const hashOtp = (phone, code) => crypto.createHmac('sha256', jwtSecret).update(`${phone}:${code}`).digest('hex');

app.post('/api/auth/otp/send', otpSendLimiter, otpPhoneLimiter, requireDb, asyncHandler(async (req, res) => {
  if (!websiteCheckoutEnabled) {
    return res.status(403).json({ error: 'Customer sign-in is not used. Please order on WhatsApp.' });
  }
  const phone = String(req.body?.phone || '').replace(/[^0-9]/g, '').slice(-10);
  if (!/^[6-9]\d{9}$/.test(phone)) {
    return res.status(400).json({ error: 'Enter a valid 10-digit mobile number.' });
  }
  const demoOtp = !isProd && process.env.ALLOW_DEMO_OTP !== 'false';
  if (!demoOtp && !whatsappConfigured) {
    // Never store or reveal a code we cannot deliver.
    return res.status(503).json({ error: 'Sign-in by WhatsApp is not available yet. Please try again later.' });
  }
  const previous = await db.collection('otpCodes').findOne({ phone });
  if (previous?.sentAt && Date.now() - previous.sentAt < OTP_RESEND_COOLDOWN_MS) {
    return res.status(429).json({ error: 'Please wait 30 seconds before requesting another code.' });
  }
  const code = String(crypto.randomInt(100000, 1000000));
  // Replaces any earlier code for this number, so only the newest code can ever be used.
  await db.collection('otpCodes').updateOne(
    { phone },
    { $set: { codeHash: hashOtp(phone, code), expiresAt: new Date(Date.now() + 10 * 60 * 1000), attempts: 0, sentAt: Date.now() } },
    { upsert: true }
  );
  if (demoOtp) {
    return res.json({ channel: 'demo', demoCode: code });
  }
  try {
    await sendWhatsAppOtp('91' + phone, code);
  } catch (error) {
    // Delivery failed: remove the stored code so neither it nor the previous one stays usable.
    await db.collection('otpCodes').deleteOne({ phone }).catch(() => {});
    console.error('OTP delivery failed:', error.message);
    return res.status(502).json({ error: 'We could not send the code on WhatsApp. Please try again in a moment.' });
  }
  res.json({ channel: 'whatsapp' });
}));

app.post('/api/auth/otp/verify', authLimiter, requireDb, asyncHandler(async (req, res) => {
  if (!websiteCheckoutEnabled) {
    return res.status(403).json({ error: 'Customer sign-in is not used. Please order on WhatsApp.' });
  }
  const phone = String(req.body?.phone || '').replace(/[^0-9]/g, '').slice(-10);
  const code = String(req.body?.code || '').trim();
  if (!/^\d{10}$/.test(phone) || !/^\d{6}$/.test(code)) {
    return res.status(400).json({ error: 'Enter the 6-digit code.' });
  }
  // Count the attempt atomically BEFORE comparing, so parallel guesses cannot exceed the limit.
  const otp = await db.collection('otpCodes').findOneAndUpdate(
    { phone, expiresAt: { $gt: new Date(Date.now()) }, attempts: { $lt: OTP_MAX_ATTEMPTS } },
    { $inc: { attempts: 1 } },
    { returnDocument: 'after' }
  );
  if (!otp) {
    const existing = await db.collection('otpCodes').findOne({ phone });
    if (existing && existing.expiresAt > new Date(Date.now()) && existing.attempts >= OTP_MAX_ATTEMPTS) {
      return res.status(429).json({ error: 'Too many wrong attempts. Please resend.' });
    }
    return res.status(400).json({ error: 'Code expired. Please resend.' });
  }
  const expected = Buffer.from(otp.codeHash || '', 'hex');
  const given = Buffer.from(hashOtp(phone, code), 'hex');
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) {
    return res.status(401).json({ error: 'Wrong code. Please try again.' });
  }
  // Single use: only one concurrent request can consume the code.
  const used = await db.collection('otpCodes').deleteOne({ phone, codeHash: otp.codeHash });
  if (used.deletedCount !== 1) {
    return res.status(400).json({ error: 'Code expired. Please resend.' });
  }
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

/* ---------------- Orders ----------------
   Business model: the website is a storefront and orders are confirmed over WhatsApp. Confirmed orders are
   recorded by the admin (POST /api/admin/orders). The old website checkout (POST /api/orders) is kept but
   switched OFF unless WEBSITE_CHECKOUT=on, so payment fields and logic stay ready for a future gateway.
   There is deliberately NO automatic order-window restriction anywhere on the server. */
const websiteCheckoutEnabled = (process.env.WEBSITE_CHECKOUT || '').trim().toLowerCase() === 'on';

// Authoritative fallback catalogue, used only for products that have no document in MongoDB yet.
// Mirrors DEFAULTS.products in frontend/js/logic.js. Prices are NEVER taken from the website visitor.
const DEFAULT_PRODUCTS = {
  curry: { name: 'Curry Cut', price: 850 },
  biryani: { name: 'Biryani Cut', price: 880 },
  boneless: { name: 'Boneless', price: 1050 },
  keema: { name: 'Keema', price: 920 },
};
// Mirrors DEFAULTS.site in frontend/js/logic.js; only used by the optional website checkout.
const DEFAULT_SITE = {
  ordersOpen: true,
  weights: [0.5, 1, 2, 5, 10],
  slots: ['Sunday 7 – 9 AM', 'Sunday 9 – 11 AM', 'Sunday 11 AM – 1 PM'],
};

async function loadSite() {
  const doc = (await db.collection('settings').findOne({ _id: 'site' })) || {};
  const site = { ...DEFAULT_SITE };
  for (const k of Object.keys(DEFAULT_SITE)) if (doc[k] !== undefined && doc[k] !== null) site[k] = doc[k];
  if (!Array.isArray(site.weights) || !site.weights.length) site.weights = DEFAULT_SITE.weights;
  if (!Array.isArray(site.slots) || !site.slots.length) site.slots = DEFAULT_SITE.slots;
  return site;
}

/* The next Sunday after today, in India time. Only used as the DEFAULT delivery date for admin-created
   orders; the admin can pick any date. It is a convenience, not a rule. */
const IST_OFFSET_MS = 330 * 60_000;
const ymdUtc = (d) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
function nextSundayIst(nowMs = Date.now()) {
  const wall = new Date(nowMs + IST_OFFSET_MS);
  const d = new Date(Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate()));
  d.setUTCDate(d.getUTCDate() + ((7 - wall.getUTCDay()) % 7 || 7));
  return ymdUtc(d);
}
const isRealDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && ymdUtc(new Date(s + 'T00:00:00Z')) === s;

/* Community list: the built-in RERA list (frontend/js/societies.js) plus admin-added communities. */
function socKey(name, area, d) {
  const s = (name + '|' + (area || '') + '|' + d).toLowerCase();
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return 's' + h.toString(36);
}
function loadBaseSocieties() {
  const map = new Map();
  try {
    const sandbox = { window: {} };
    vm.runInNewContext(fs.readFileSync(path.join(frontendDir, 'js', 'societies.js'), 'utf8'), sandbox, { timeout: 5000 });
    const districts = sandbox.window.LM_DISTRICTS || [];
    for (const [n, a, d] of sandbox.window.LM_SOCIETIES || []) map.set(socKey(n, a, d), { name: String(n), area: String(a || ''), district: String(districts[d] || '') });
  } catch (err) {
    console.error('Could not load the societies list:', err.message);
  }
  return map;
}
const baseSocieties = loadBaseSocieties();

async function resolveSociety(key) {
  const override = await db.collection('communityOverrides').findOne({ _id: key });
  if (override?.hidden) return null;
  const base = baseSocieties.get(key);
  if (base) return base;
  const custom = await db.collection('customSocieties').findOne({ _id: key });
  return custom ? { name: String(custom.name || ''), area: String(custom.area || ''), district: String(custom.district || '') } : null;
}

async function resolveProduct(productId) {
  const doc = await db.collection('products').findOne({ _id: productId });
  if (doc) {
    if (doc.active === false) return null;
    const price = Number(doc.price ?? doc.pricePerKg);
    return Number.isFinite(price) && price > 0 ? { name: String(doc.name || ''), price } : null;
  }
  return Object.prototype.hasOwnProperty.call(DEFAULT_PRODUCTS, productId) ? DEFAULT_PRODUCTS[productId] : null;
}

// Takes up to `subtotal` from the customer's wallet. Runs inside the order transaction, so the
// deduction, the order, the wallet ledger entry and the community progress commit or fail together.
async function reserveWallet(uid, subtotal, session) {
  const profile = (await db.collection('users').findOne({ _id: uid }, { session })) || {};
  const want = Math.min(Math.max(0, Math.floor(Number(profile.wallet) || 0)), subtotal);
  if (want <= 0) return 0;
  const r = await db.collection('users').updateOne({ _id: uid, wallet: { $gte: want } }, { $inc: { wallet: -want } }, { session });
  if (r.modifiedCount !== 1) throw new Error('Wallet changed during checkout.');
  return want;
}

/* Writes one order. One transaction: optional wallet deduction + order + wallet ledger + community progress.
   If any step fails MongoDB rolls everything back. Requires a replica set (MongoDB Atlas is one).
   `decide(total)` returns the { status, payment } for the order. */
async function insertOrder({ uid, fields, pricePerKg, weightKg, useWallet, decide }) {
  const subtotal = Math.round(pricePerKg * weightKg);
  const id = crypto.randomBytes(10).toString('base64url');
  let created;
  const session = client.startSession();
  try {
    await session.withTransaction(async () => {
      const walletUsed = useWallet ? await reserveWallet(uid, subtotal, session) : 0;
      const total = subtotal - walletUsed;
      const order = { uid, ...fields, pricePerKg, weightKg, subtotal, walletUsed, total, ...decide(total), createdAt: Date.now() };
      await db.collection('orders').insertOne({ _id: id, ...order }, { session });
      if (walletUsed > 0) {
        await db.collection('walletTx').insertOne({
          _id: crypto.randomBytes(10).toString('base64url'),
          uid,
          amount: -walletUsed,
          reason: 'Used on order #' + id.slice(-6).toUpperCase(),
          createdAt: Date.now(),
        }, { session });
      }
      await db.collection('progress').updateOne({ _id: `${order.weekend}_${order.societyKey}` }, { $inc: { kg: weightKg, orders: 1 } }, { upsert: true, session });
      created = { id, ...order };
    }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } });
  } finally {
    await session.endSession();
  }
  return created;
}

/* ---- Website checkout (OFF by default) ---- */
app.post('/api/orders', requireDb, requireUser, asyncHandler(async (req, res) => {
  if (!websiteCheckoutEnabled) {
    return res.status(403).json({ error: 'Orders are taken on WhatsApp. Message us at +91 83745 63339.' });
  }
  const u = req.user;
  const body = sanitizeDoc(req.body || {});
  const productId = String(body.productId || '').trim();
  const weightKg = Number(body.weightKg);
  const societyKey = String(body.societyKey || '').trim();
  const weekend = String(body.weekend || '').trim();
  const slot = String(body.slot || '').trim();

  if (!productId || !Number.isFinite(weightKg) || weightKg <= 0 || !societyKey || !isRealDate(weekend) || !slot) {
    return res.status(400).json({ error: 'Invalid order details.' });
  }
  if (!baseSocieties.size) return res.status(503).json({ error: 'Orders are temporarily unavailable.' });

  const site = await loadSite();
  if (site.ordersOpen === false) return res.status(409).json({ error: 'Orders are paused this week.' });
  if (!site.weights.map(Number).includes(weightKg)) return res.status(400).json({ error: 'Please choose one of the available weights.' });
  if (!site.slots.includes(slot)) return res.status(400).json({ error: 'Please choose an available delivery slot.' });
  const society = await resolveSociety(societyKey);
  if (!society) return res.status(400).json({ error: 'Please choose a valid community.' });
  const product = await resolveProduct(productId);
  if (!product) return res.status(400).json({ error: 'This product is not available.' });

  const profile = (await db.collection('users').findOne({ _id: u.uid })) || {};
  const name = String(body.name || profile.name || '').trim().slice(0, 120);
  const flat = String(body.flat || profile.flat || '').trim().slice(0, 80);
  const phone = String(body.phone || profile.phone || u.phone || '').trim().slice(0, 20);
  if (!name || !flat || phone.replace(/\D/g, '').length < 10) {
    return res.status(400).json({ error: 'Please provide your name, flat and a valid phone number.' });
  }

  const created = await insertOrder({
    uid: u.uid,
    fields: { email: u.email || '', name, phone, flat, productId, productName: product.name, societyKey, societyName: society.name, slot, weekend, notes: String(body.notes || '').slice(0, 300), source: 'website' },
    pricePerKg: product.price,
    weightKg,
    useWallet: true,
    // 'paid' only when nothing is left to pay (fully covered by wallet credit); otherwise it waits for a payment provider.
    decide: (total) => total === 0
      ? { status: 'paid', payment: { method: 'wallet', status: 'paid' } }
      : { status: 'pending_payment', payment: { method: 'razorpay', status: 'pending' } },
  });
  res.json(created);
}));

/* ---- Admin: record a CONFIRMED order (for example after confirming it with the customer on WhatsApp) ---- */
const ORDER_SOURCES = new Set(['whatsapp', 'phone', 'other']);
const PAYMENT_STATUSES = new Set(['pending', 'paid', 'cod']);
app.post('/api/admin/orders', requireDb, requireAdmin, asyncHandler(async (req, res) => {
  const body = sanitizeDoc(req.body || {});
  const productId = String(body.productId || '').trim();
  const weightKg = Number(body.weightKg);
  const societyKey = String(body.societyKey || '').trim();
  const weekend = String(body.weekend || '').trim() || nextSundayIst();
  const phoneDigits = digitsOnly(body.phone).slice(-10);

  if (!productId || !Number.isFinite(weightKg) || weightKg <= 0 || weightKg > 100) return res.status(400).json({ error: 'Enter a valid product and weight (kg).' });
  if (!/^[6-9]\d{9}$/.test(phoneDigits)) return res.status(400).json({ error: 'Enter a valid 10-digit customer phone number.' });
  if (!isRealDate(weekend)) return res.status(400).json({ error: 'Delivery date must be a valid date (YYYY-MM-DD).' });
  const society = societyKey ? await resolveSociety(societyKey) : null;
  if (!society) return res.status(400).json({ error: 'Choose a valid community.' });
  const product = await resolveProduct(productId);
  if (!product) return res.status(400).json({ error: 'This product is not available.' });
  let pricePerKg = product.price;
  let priceOverride = false;
  if (body.pricePerKg !== undefined && body.pricePerKg !== '' && body.pricePerKg !== null) {
    const p = Number(body.pricePerKg);
    if (!Number.isFinite(p) || p <= 0 || p > 100000) return res.status(400).json({ error: 'Enter a valid price per kg.' });
    if (p !== product.price) { pricePerKg = p; priceOverride = true; }
  }

  const uid = customerUid('91' + phoneDigits);
  const existing = (await db.collection('users').findOne({ _id: uid })) || {};
  const name = String(body.name || existing.name || existing.waProfileName || '').trim().slice(0, 120);
  const flat = String(body.flat || existing.flat || '').trim().slice(0, 80);
  if (!name) return res.status(400).json({ error: 'Enter the customer name.' });
  const source = ORDER_SOURCES.has(body.source) ? body.source : 'whatsapp';
  const paymentStatus = PAYMENT_STATUSES.has(body.paymentStatus) ? body.paymentStatus : 'pending';
  const paymentMethod = String(body.paymentMethod || 'upi').trim().slice(0, 30);

  const created = await insertOrder({
    uid,
    fields: {
      email: '', name, phone: '+91' + phoneDigits, flat, productId, productName: product.name, societyKey, societyName: society.name,
      slot: String(body.slot || '').trim().slice(0, 80), weekend, notes: String(body.notes || '').slice(0, 300),
      source, createdBy: 'admin', ...(priceOverride ? { priceOverride: true } : {}),
    },
    pricePerKg,
    weightKg,
    useWallet: false,
    decide: () => ({ status: 'confirmed', payment: { method: paymentMethod, status: paymentStatus } }),
  });
  // Remember the customer's details for next time without overwriting anything they already have.
  await db.collection('users').updateOne(
    { _id: uid },
    { $setOnInsert: { createdAt: Date.now(), source }, $set: { phone: '+91' + phoneDigits, societyKey, societyName: society.name, ...(existing.name ? {} : { name }), ...(flat ? { flat } : {}), lastOrderAt: Date.now() } },
    { upsert: true }
  );
  res.json(created);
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

  // Community progress is only changed by the server (POST /api/orders) or by an admin; customers
  // can no longer call /incr themselves, which previously let them inflate their community's bar.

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
  if (u?.role !== 'admin') {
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

// Start listening immediately so the platform health check passes and webhooks get a clear 503
// (which Meta retries) instead of connection errors while MongoDB is still connecting.
const server = app.listen(PORT, () => console.log(`Lets Meat backend running on port ${PORT}`));

async function connectWithRetry() {
  if (!client) return;
  let delay = 2000;
  for (;;) {
    try {
      await connect();
      console.log('MongoDB connected.');
      return;
    } catch (err) {
      db = undefined;
      console.error(`MongoDB connection failed (${err.message}). Retrying in ${delay / 1000}s.`);
      await new Promise((r) => setTimeout(r, delay));
      delay = Math.min(delay * 2, 30_000);
    }
  }
}
connectWithRetry();

process.on('unhandledRejection', (reason) => console.error('Unhandled rejection:', reason));
// After an uncaught exception the process state is unknown: log and exit so Render restarts it cleanly.
process.on('uncaughtException', (err) => { console.error('Uncaught exception:', err); process.exit(1); });
process.on('SIGTERM', () => {
  console.log('SIGTERM received, shutting down.');
  server.close(() => client?.close().finally(() => process.exit(0)));
  setTimeout(() => process.exit(0), 8000).unref();
});
