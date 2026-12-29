import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import pg from 'pg';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(__dirname, '..', 'frontend');
const PORT = Number(process.env.PORT || 4173);
const isProd = process.env.NODE_ENV === 'production';
const databaseUrl = (process.env.DATABASE_URL || process.env.SUPABASE_DB_URL || '').trim();
const adminEmail = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
const razorpayKeyId = (process.env.RAZORPAY_KEY_ID || '').trim();
const razorpayKeySecret = (process.env.RAZORPAY_KEY_SECRET || '').trim();
const razorpayWebhookSecret = (process.env.RAZORPAY_WEBHOOK_SECRET || '').trim();
const publicBaseUrl = (process.env.PUBLIC_BASE_URL || 'https://letsmeat.club').trim().replace(/\/$/, '');

let jwtSecret = process.env.JWT_SECRET || '';
if (!jwtSecret || jwtSecret === 'replace-with-a-long-random-secret' || jwtSecret.length < 32) {
  if (isProd) {
    console.error('FATAL: A strong JWT_SECRET (>= 32 chars) is required in production.');
    process.exit(1);
  }
  jwtSecret = crypto.randomBytes(32).toString('hex');
  console.warn('Warning: Using ephemeral dev JWT_SECRET. Set a strong JWT_SECRET in backend/.env.');
}

if (!databaseUrl) {
  console.error('DATABASE_URL is required. Copy backend/.env.example to backend/.env and add your Supabase Postgres connection string.');
}

const allowedOrigins = (process.env.FRONTEND_ORIGIN || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const pool = databaseUrl ? new pg.Pool({ connectionString: databaseUrl, ssl: { rejectUnauthorized: false }, max: 10 }) : null;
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
const whatsappOrderFlowId = (process.env.WHATSAPP_ORDER_FLOW_ID || '30911878418402252').trim();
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

// Interactive reply buttons (max 3 buttons, title <= 20 chars).
const sendWhatsAppButtons = (to, body, buttons) => graphSend({
  to,
  type: 'interactive',
  interactive: {
    type: 'button',
    body: { text: String(body).slice(0, 1024) },
    action: {
      buttons: buttons.slice(0, 3).map((b) => ({
        type: 'reply',
        reply: { id: String(b.id).slice(0, 256), title: String(b.title).slice(0, 20) },
      })),
    },
  },
});

// Interactive list menu (max 10 rows, row title <= 24 chars, description <= 72 chars).
const sendWhatsAppList = (to, body, buttonText, rows) => graphSend({
  to,
  type: 'interactive',
  interactive: {
    type: 'list',
    body: { text: String(body).slice(0, 1024) },
    action: {
      button: String(buttonText || 'Select').slice(0, 20),
      sections: [{
        title: 'Options',
        rows: rows.slice(0, 10).map((r) => ({
          id: String(r.id).slice(0, 256),
          title: String(r.title).slice(0, 24),
          ...(r.description ? { description: String(r.description).slice(0, 72) } : {}),
        })),
      }],
    },
  },
});

const sendWhatsAppFlow = (to, body, flowCta, flowId, flowToken = 'letsmeat_order') => graphSend({
  to,
  type: 'interactive',
  interactive: {
    type: 'flow',
    body: { text: String(body).slice(0, 1024) },
    action: {
      name: 'flow',
      parameters: {
        flow_message_version: '3',
        flow_token: String(flowToken),
        flow_id: String(flowId),
        flow_cta: String(flowCta || 'Choose Meat').slice(0, 20),
        flow_action: 'navigate',
        flow_action_payload: { screen: 'ORDER_SCREEN' },
      },
    },
  },
});

const whatsappAdminPhones = new Set(
  [process.env.WHATSAPP_ADMIN_PHONES, process.env.WHATSAPP_ADMIN_PHONE]
    .filter(Boolean)
    .join(',')
    .split(',')
    .map((s) => s.replace(/\D/g, '').slice(-10))
    .filter((s) => /^[6-9]\d{9}$/.test(s))
);
const isWhatsAppAdmin = (convId) => whatsappAdminPhones.has(digitsOnly(convId).slice(-10));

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

// Bot conversation idle timeout (2 hours).
const BOT_SESSION_TTL_MS = 2 * 3600_000;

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
  else if (m.type === 'interactive') {
    if (m.interactive?.nfm_reply?.response_json) {
      try {
        const d = JSON.parse(m.interactive.nfm_reply.response_json);
        t = `Flow: ${[d.cut, d.weight ? `${d.weight} kg` : ''].filter(Boolean).join(' · ') || 'submitted'}`;
      } catch {
        t = '[flow_reply]';
      }
    } else {
      t = m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || '';
    }
  }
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

// Records an outbound message sent by our server (auto-reply/bot or admin web inbox).
async function recordOutboundMessage({ wamid, convId, text, via, previewPrefix, extraConv = {} }) {
  const now = Date.now();
  const msgId = wamid || `out_${now}_${crypto.randomBytes(4).toString('hex')}`;
  await db.collection('whatsappMessages').updateOne(
    { _id: msgId },
    { $setOnInsert: { direction: 'out', via, phone: convId, to: convId, type: 'text', text: String(text).slice(0, 1000), receivedAt: now, payload: {}, done: true } },
    { upsert: true }
  );
  await db.collection('whatsappConversations').updateOne(
    { _id: convId },
    {
      $set: { phone: convId, lastMessageAt: now, lastMessagePreview: `${previewPrefix}${String(text).slice(0, 200)}`, lastDirection: 'out', ...extraConv },
      $setOnInsert: { createdAt: now, handover: false },
    },
    { upsert: true }
  );
  return msgId;
}

async function listAllProducts() {
  const docs = await db.collection('products').find({}).toArray();
  const byId = new Map();
  for (const [id, p] of Object.entries(DEFAULT_PRODUCTS)) {
    byId.set(id, { id, name: p.name, price: p.price, sort: 0, active: true, deleted: false });
  }
  for (const d of docs) {
    const id = String(d._id);
    const prev = byId.get(id) || {};
    const price = Number(d.price ?? d.pricePerKg ?? prev.price);
    byId.set(id, {
      id,
      name: String(d.name || prev.name || id),
      price,
      sort: Number(d.sort ?? 99),
      active: d.active !== false && !d.deleted,
      deleted: Boolean(d.deleted),
    });
  }
  return [...byId.values()]
    .filter((p) => !p.deleted)
    .sort((a, b) => (a.sort - b.sort) || a.name.localeCompare(b.name));
}

async function listActiveProducts() {
  return (await listAllProducts()).filter((p) => p.active && Number.isFinite(p.price) && p.price > 0);
}

async function searchSocieties(query, limit = 5) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return [];
  const [hiddenDocs, customDocs] = await Promise.all([
    db.collection('communityOverrides').find({ hidden: true }, { projection: { _id: 1 } }).toArray(),
    db.collection('customSocieties').find({}).toArray(),
  ]);
  const hidden = new Set(hiddenDocs.map((d) => String(d._id)));
  const all = [];
  for (const [key, s] of baseSocieties) {
    if (!hidden.has(key)) all.push({ key, ...s });
  }
  for (const c of customDocs) {
    const key = String(c._id);
    if (!hidden.has(key)) all.push({ key, name: String(c.name || ''), area: String(c.area || ''), district: String(c.district || '') });
  }
  const tokens = q.split(/\s+/).filter(Boolean);
  const scored = [];
  for (const s of all) {
    const hay = `${s.name} ${s.area} ${s.district}`.toLowerCase();
    if (s.name.toLowerCase() === q) { scored.push({ s, score: 100 }); continue; }
    if (s.name.toLowerCase().includes(q)) { scored.push({ s, score: 80 }); continue; }
    if (tokens.every((t) => hay.includes(t))) { scored.push({ s, score: 60 }); continue; }
  }
  scored.sort((a, b) => b.score - a.score || a.s.name.localeCompare(b.s.name));
  return scored.slice(0, limit).map((x) => x.s);
}

function parseWeightKg(text) {
  const t = String(text || '').trim().toLowerCase();
  const gMatch = t.match(/^(\d+(?:\.\d+)?)\s*(g|gm|gms|grams?)$/);
  if (gMatch) return Number(gMatch[1]) / 1000;
  const kgMatch = t.match(/^(\d+(?:\.\d+)?)\s*(kg|kgs|kilo|kilos)?$/);
  if (kgMatch) return Number(kgMatch[1]);
  return NaN;
}

const ABUSE_RE = /\b(fuck|fucking|fucker|motherfucker|mf|bitch|bastard|asshole|dick|cock|pussy|cunt|slut|whore|chutiya|chutiye|madarchod|mc|bc|bhenchod|bhosdike|bsdk|gandu|harami|kamina|kamine|randi|lodu|lauda|lavda|pooka|puku|dengey|dengutha|lanja|modda|gudda|erripuka|errihook)\b/i;
const waFloodMap = new Map();

function checkWhatsAppFlood(convId) {
  const now = Date.now();
  const prev = (waFloodMap.get(convId) || []).filter((t) => now - t < 60_000);
  prev.push(now);
  waFloodMap.set(convId, prev);
  if (waFloodMap.size > 5000) {
    for (const [k, arr] of waFloodMap) {
      if (!arr.length || now - arr[arr.length - 1] >= 60_000) waFloodMap.delete(k);
    }
  }
  return prev.length;
}

async function handleAdminWhatsAppCommand(convId, message, rawText) {
  const trimmed = rawText.trim();
  if (!trimmed.startsWith('/')) return false;
  const parts = trimmed.split(/\s+/);
  const cmd = parts[0].toLowerCase();
  const reply = async (text) => {
    const sent = await sendWhatsAppText(message.from, text);
    await recordOutboundMessage({
      wamid: sent?.messages?.[0]?.id,
      convId,
      text,
      via: 'auto_reply',
      previewPrefix: 'AdminCmd: ',
    }).catch(() => {});
  };

  const findProduct = async (target) => {
    const t = String(target || '').trim().toLowerCase();
    const all = await listAllProducts();
    return all.find((p) => p.id.toLowerCase() === t || p.name.toLowerCase() === t)
      || all.find((p) => p.name.toLowerCase().includes(t) || p.id.toLowerCase().includes(t));
  };

  if (cmd === '/admin' || cmd === '/help') {
    await reply(
      `*WhatsApp Admin Commands*\n` +
      `• \`/cuts\` or \`/prices\` — list all cuts & prices\n` +
      `• \`/addcut <name> <price>\` — add new cut\n` +
      `• \`/price <cut> <amount>\` — update price\n` +
      `• \`/prices curry=870 biryani=900\` — bulk update\n` +
      `• \`/rename <cut> | <new name>\` — rename cut\n` +
      `• \`/hidecut <cut>\` / \`/showcut <cut>\` — pause/resume\n` +
      `• \`/removecut <cut>\` — remove cut\n` +
      `• \`/block <phone>\` · \`/unblock <phone>\` · \`/blocked\`\n` +
      `• \`/orders\` — upcoming Sunday summary`
    );
    return true;
  }

  if ((cmd === '/prices' || cmd === '/cuts') && parts.length === 1) {
    const products = await listAllProducts();
    const lines = products.map((p) => `• *${p.id}*: ${p.name} — ₹${p.price}/kg${p.active ? '' : ' (paused)'}`).join('\n');
    await reply(`*Cuts & Prices*\n${lines || 'No cuts configured.'}\n\nSend \`/admin\` for all commands.`);
    return true;
  }

  if (cmd === '/addcut') {
    if (parts.length < 3) {
      await reply('Usage: `/addcut <name> <price>` (e.g. `/addcut Mutton Chops 980`)');
      return true;
    }
    const price = Math.round(Number(parts[parts.length - 1]));
    const name = parts.slice(1, -1).join(' ').trim().slice(0, 80);
    if (!name || !Number.isFinite(price) || price <= 0 || price > 100000) {
      await reply('Enter a valid cut name and price (e.g. `/addcut Mutton Chops 980`).');
      return true;
    }
    const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || `cut-${Date.now().toString(36)}`;
    const all = await listAllProducts();
    await db.collection('products').updateOne(
      { _id: id },
      { $set: { name, price, active: true, deleted: false, sort: all.length + 1, updatedAt: Date.now() } },
      { upsert: true }
    );
    await reply(`Added cut: *${name}* (\`${id}\`) — *₹${price}/kg*`);
    return true;
  }

  if (cmd === '/price' || cmd === '/prices') {
    const updates = [];
    if (cmd === '/price' && parts.length >= 3) {
      const price = Number(parts[parts.length - 1]);
      const target = parts.slice(1, -1).join(' ').toLowerCase();
      if (Number.isFinite(price) && price > 0 && price <= 100000) updates.push({ target, price: Math.round(price) });
    } else if (cmd === '/prices') {
      for (const tok of parts.slice(1)) {
        const eq = tok.indexOf('=');
        if (eq > 0) {
          const target = tok.slice(0, eq).toLowerCase();
          const price = Number(tok.slice(eq + 1));
          if (Number.isFinite(price) && price > 0 && price <= 100000) updates.push({ target, price: Math.round(price) });
        }
      }
    }
    if (!updates.length) {
      await reply('Usage: `/price curry 870` or `/prices curry=870 biryani=900`');
      return true;
    }
    const changed = [];
    for (const u of updates) {
      const match = await findProduct(u.target);
      if (!match) continue;
      await db.collection('products').updateOne(
        { _id: match.id },
        { $set: { price: u.price, updatedAt: Date.now() }, $setOnInsert: { name: match.name, active: true, sort: match.sort } },
        { upsert: true }
      );
      changed.push(`• *${match.name}*: ₹${match.price} → *₹${u.price}/kg*`);
    }
    await reply(changed.length ? `Prices updated:\n${changed.join('\n')}` : 'No matching cut found. Send `/cuts` to see cut IDs.');
    return true;
  }

  if (cmd === '/rename') {
    const rest = trimmed.slice(cmd.length).trim();
    const pipe = rest.indexOf('|');
    if (pipe <= 0) {
      await reply('Usage: `/rename <cut> | <new name>` (e.g. `/rename curry | Classic Curry Cut`)');
      return true;
    }
    const target = rest.slice(0, pipe).trim();
    const newName = rest.slice(pipe + 1).trim().slice(0, 80);
    const match = await findProduct(target);
    if (!match || !newName) {
      await reply('Cut not found or invalid new name. Send `/cuts` to see cut IDs.');
      return true;
    }
    await db.collection('products').updateOne(
      { _id: match.id },
      { $set: { name: newName, updatedAt: Date.now() }, $setOnInsert: { price: match.price, active: true, sort: match.sort } },
      { upsert: true }
    );
    await reply(`Renamed *${match.name}* → *${newName}*`);
    return true;
  }

  if (cmd === '/hidecut' || cmd === '/showcut') {
    const target = parts.slice(1).join(' ').trim();
    const match = await findProduct(target);
    if (!match) {
      await reply(`Cut "${target}" not found. Send \`/cuts\` to see cut IDs.`);
      return true;
    }
    const active = cmd === '/showcut';
    await db.collection('products').updateOne(
      { _id: match.id },
      { $set: { active, updatedAt: Date.now() }, $setOnInsert: { name: match.name, price: match.price, sort: match.sort } },
      { upsert: true }
    );
    await reply(`*${match.name}* is now *${active ? 'active' : 'paused'}*.`);
    return true;
  }

  if (cmd === '/removecut' || cmd === '/delcut') {
    const target = parts.slice(1).join(' ').trim();
    const match = await findProduct(target);
    if (!match) {
      await reply(`Cut "${target}" not found. Send \`/cuts\` to see cut IDs.`);
      return true;
    }
    if (Object.prototype.hasOwnProperty.call(DEFAULT_PRODUCTS, match.id)) {
      await db.collection('products').updateOne({ _id: match.id }, { $set: { active: false, deleted: true, updatedAt: Date.now() } }, { upsert: true });
    } else {
      await db.collection('products').deleteOne({ _id: match.id });
    }
    await reply(`Removed cut: *${match.name}* (\`${match.id}\`).`);
    return true;
  }

  if (cmd === '/slots' || cmd === '/addslot' || cmd === '/removeslot') {
    const site = await loadSite();
    const slots = [...(site.slots || DEFAULT_SITE.slots)];
    if (cmd === '/slots') {
      await reply(`*Delivery Slots*\n${slots.map((s, i) => `${i + 1}. ${s}`).join('\n')}\n\nUse \`/addslot <text>\` or \`/removeslot <#>\``);
      return true;
    }
    if (cmd === '/addslot') {
      const slot = parts.slice(1).join(' ').trim().slice(0, 60);
      if (!slot) { await reply('Usage: `/addslot Sunday 4 – 6 PM`'); return true; }
      slots.push(slot);
      await db.collection('settings').updateOne({ _id: 'site' }, { $set: { slots } }, { upsert: true });
      await reply(`Slot added:\n${slots.map((s, i) => `${i + 1}. ${s}`).join('\n')}`);
      return true;
    }
    const idx = Number(parts[1]) - 1;
    if (!Number.isInteger(idx) || idx < 0 || idx >= slots.length) {
      await reply(`Reply with slot number 1–${slots.length}. Send \`/slots\` to view.`);
      return true;
    }
    const removed = slots.splice(idx, 1)[0];
    await db.collection('settings').updateOne({ _id: 'site' }, { $set: { slots } }, { upsert: true });
    await reply(`Removed slot: *${removed}*`);
    return true;
  }

  if (cmd === '/block' || cmd === '/unblock') {
    const ph10 = digitsOnly(parts[1]).slice(-10);
    if (!/^[6-9]\d{9}$/.test(ph10)) {
      await reply(`Usage: \`${cmd} 9848012345\``);
      return true;
    }
    const targetConv = '91' + ph10;
    const targetUid = customerUid(targetConv);
    const blocked = cmd === '/block';
    const reason = parts.slice(2).join(' ').trim().slice(0, 120) || 'Blocked by admin';
    await db.collection('users').updateOne(
      { _id: targetUid },
      { $set: blocked ? { blocked: true, blockedAt: Date.now(), blockedReason: reason } : { blocked: false, abuseWarnings: 0, unblockedAt: Date.now() } },
      { upsert: true }
    );
    await db.collection('whatsappConversations').updateOne(
      { _id: targetConv },
      { $set: { blocked } }
    );
    await reply(blocked ? `Blocked *+91 ${ph10}* (${reason}).` : `Unblocked *+91 ${ph10}*.`);
    return true;
  }

  if (cmd === '/blocked') {
    const list = await db.collection('users').find({ blocked: true }).limit(30).toArray();
    if (!list.length) {
      await reply('No blocked users.');
      return true;
    }
    const lines = list.map((u) => `• ${u.phone || u._id}${u.name ? ` (${u.name})` : ''}${u.blockedReason ? ` — ${u.blockedReason}` : ''}`).join('\n');
    await reply(`*Blocked Users (${list.length})*\n${lines}`);
    return true;
  }

  if (cmd === '/orders') {
    const wk = nextSundayIst();
    const orders = await db.collection('orders').find({ weekend: wk, status: { $ne: 'cancelled' } }).toArray();
    const totalKg = orders.reduce((s, o) => s + (Number(o.weightKg) || 0), 0);
    const totalRs = orders.reduce((s, o) => s + (Number(o.total) || 0), 0);
    await reply(`*Orders for ${wk}*\n• Orders: *${orders.length}*\n• Total weight: *${Math.round(totalKg * 100) / 100} kg*\n• Total value: *₹${totalRs}*`);
    return true;
  }

  return false;
}

// Continuous interactive WhatsApp ordering conversation. Runs after the webhook has been acknowledged.
async function autoReplyTo(message) {
  if (!autoReplyEnabled || !['text', 'interactive'].includes(message.type) || !digitsOnly(message.from)) return;
  const sentAtMs = Number(message.timestamp) * 1000;
  if (Number.isFinite(sentAtMs) && Date.now() - sentAtMs > MAX_INBOUND_AGE_MS) return;

  const convId = digitsOnly(message.from);
  const interactiveId = message.interactive?.button_reply?.id || message.interactive?.list_reply?.id || '';
  const nfmReplyJson = message.interactive?.nfm_reply?.response_json || '';
  const rawText = String(interactiveId || (nfmReplyJson ? '__flow_reply__' : '') || message.text?.body || '').trim();
  if (!rawText) return;

  if (isWhatsAppAdmin(convId) && await handleAdminWhatsAppCommand(convId, message, rawText)) return;

  const lower = rawText.toLowerCase();
  const wantsRestart = /^(hi|hello|hey|menu|order|start|restart|reset|cancel|order_cancel)$/i.test(lower)
    || lower.includes('would like to place an order')
    || lower.includes('start ordering');

  const conv = await db.collection('whatsappConversations').findOne({ _id: convId });
  if (conv?.handover && !wantsRestart) return;
  const lastHuman = Math.max(conv?.lastEchoAt || 0, conv?.lastAdminReplyAt || 0);
  if (lastHuman && Date.now() - lastHuman < HUMAN_ACTIVE_MS && !wantsRestart) return;

  const uid = customerUid(convId);
  const user = (await db.collection('users').findOne({ _id: uid })) || {};

  if (user.blocked === true || conv?.blocked === true) return;
  if (checkWhatsAppFlood(convId) > 15) return;

  if (!interactiveId && ABUSE_RE.test(rawText)) {
    const warnings = (Number(user.abuseWarnings) || 0) + 1;
    if (warnings >= 2) {
      await db.collection('users').updateOne(
        { _id: uid },
        { $set: { blocked: true, blockedAt: Date.now(), blockedReason: 'Abusive language', abuseWarnings: warnings } },
        { upsert: true }
      );
      await db.collection('whatsappConversations').updateOne(
        { _id: convId },
        { $set: { blocked: true } },
        { upsert: true }
      );
      await sendWhatsAppText(message.from, "You have been blocked from Let's Meat WhatsApp ordering due to repeated abusive messages.");
      return;
    }
    await db.collection('users').updateOne(
      { _id: uid },
      { $set: { abuseWarnings: warnings, lastAbuseAt: Date.now() } },
      { upsert: true }
    );
    await sendWhatsAppText(message.from, "Please keep the chat respectful. Repeated abusive language will block your number from ordering.");
    return;
  }

  const recordBot = (wamid, text, botState, extra = {}) => recordOutboundMessage({
    wamid, convId, text, via: 'auto_reply', previewPrefix: 'Bot: ',
    extraConv: { lastAutoReplyAt: Date.now(), botState, ...(wantsRestart ? { handover: false } : {}), ...extra },
  }).catch((e) => console.error('Could not record bot reply:', e.message));

  const sendText = async (replyText, botState, extra = {}) => {
    const sent = await sendWhatsAppText(message.from, replyText);
    await recordBot(sent?.messages?.[0]?.id, replyText, botState, extra);
  };
  const sendButtons = async (body, buttons, botState) => {
    const sent = await sendWhatsAppButtons(message.from, body, buttons);
    await recordBot(sent?.messages?.[0]?.id, body, botState);
  };
  const sendList = async (body, buttonText, rows, botState) => {
    const sent = await sendWhatsAppList(message.from, body, buttonText, rows);
    await recordBot(sent?.messages?.[0]?.id, body, botState);
  };
  const sendFlow = async (body, flowCta, flowId, botState) => {
    const sent = await sendWhatsAppFlow(message.from, body, flowCta, flowId);
    await recordBot(sent?.messages?.[0]?.id, body, botState);
  };

  if (/^(stop|stop chat|end|bye|unsubscribe)$/i.test(lower)) {
    await sendText("Chat stopped. Send *HI* or *MENU* anytime to order again.", null, { handover: true });
    return;
  }

  if (/^(human|agent|help|support|talk to human|call)$/i.test(lower)) {
    await sendText("Connected you to our team — someone will reply shortly.", null, { handover: true });
    return;
  }

  let state = conv?.botState;
  const expired = !state || !state.updatedAt || (Date.now() - state.updatedAt > BOT_SESSION_TTL_MS);

  const sendMenu = async (prefix = '', keepDraft = {}) => {
    const products = await listActiveProducts();
    const hasCart = Boolean(keepDraft && Array.isArray(keepDraft.items) && keepDraft.items.length);
    const rows = [
      ...products.map((p) => ({ id: `cut:${p.id}`, title: p.name, description: `₹${p.price}/kg` })),
      ...(hasCart ? [{ id: 'cut:cancel', title: 'Cancel', description: 'Keep current cart unchanged' }] : []),
    ];
    const welcome = (process.env.WHATSAPP_WELCOME_TEXT || '').trim() || "Welcome to Let's Meat!";
    const savedAddr = [user.flat, user.societyName, user.district].filter(Boolean).join(', ');
    const greeting = user.name
      ? `Welcome back, *${user.name}*!${savedAddr ? `\n*Address:* ${savedAddr}` : ''}`
      : welcome;
    const nextDraft = hasCart ? { items: keepDraft.items } : {};
    if (whatsappOrderFlowId) {
      const body = prefix ? `${prefix}\n\nTap *Choose Meat* below to select your cut and weight.` : `${greeting}\n\nTap *Choose Meat* below to select your cut and weight.`;
      await sendFlow(body, 'Choose Meat', whatsappOrderFlowId, { step: 'cut', draft: nextDraft, updatedAt: Date.now() });
      return;
    }
    const body = prefix ? `${prefix}\n\nTap *Choose Cut* below to select your cut.` : `${greeting}\n\nTap *Choose Cut* below to select your cut.`;
    await sendList(body, 'Choose Cut', rows, { step: 'cut', draft: nextDraft, updatedAt: Date.now() });
  };

  const COMMON_COMMUNITY_NAMES = [
    'APARNA SAROVAR ZENITH', 'MY HOME MANGALA', 'MY HOME TRIDASA', 'JAYABHERI THE SUMMIT',
    'PRESTIGE BEVERLY HILLS', 'HONER AQUANTIS', 'BOLLINENI BION', 'APARNA LUXOR PARK',
    'LANSUM EDEN GARDENS', 'ASBL Lakeside',
  ];
  const sendCommonCommunities = async (nextDraft, prefix = '') => {
    const all = [...baseSocieties.entries()].map(([key, s]) => ({ key, ...s }));
    const byLower = new Map(all.map((s) => [s.name.toLowerCase(), s]));
    const common = COMMON_COMMUNITY_NAMES.map((n) => byLower.get(n.toLowerCase())).filter(Boolean);
    const list = common.length ? common.slice(0, 10) : all.slice(0, 10);
    nextDraft.societyChoices = list.map((m) => ({ key: m.key, name: m.name, area: m.area, district: m.district || '' }));
    const rows = list.map((m, i) => ({ id: `soc:${i}`, title: m.name, description: m.area || m.district || '' }));
    const msg = prefix || 'Pick a community below, or type your *building name* to search:';
    await sendList(msg, 'Choose Community', rows, { step: 'community_pick', draft: nextDraft, updatedAt: Date.now() });
  };
  const askCommunity = async (nextDraft, prefix = '') => {
    const msg = prefix ? `${prefix}\n\nPick a community below, or type your *building name* to search:` : 'Pick a community below, or type your *building name* to search:';
    await sendCommonCommunities(nextDraft, msg);
  };

  const hasSavedAddr = Boolean(
    user.societyKey && user.societyName && user.flat
    && !/^(addr_other|soc:other)$/i.test(String(user.flat))
    && !/^(addr_other|soc:other)$/i.test(String(user.societyName))
  );
  const isRegistered = Boolean(user.name && user.phone && hasSavedAddr);

  if (isBookingClosedIst()) {
    await sendText(
      "*Order Bookings Closed*\nBookings and payments for this Sunday's delivery closed at *Saturday 9:00 PM*.\n\nWe reopen on *Friday* for next Sunday's orders!",
      null
    );
    return;
  }

  if (expired || wantsRestart) {
    if (lower === 'cancel' || lower === 'order_cancel') {
      await sendText("Order cancelled. Reply *MENU* anytime to order.", null);
      return;
    }
    await sendText(
      '*Delivery Coverage*\nCurrently delivering across *IT corridors*\n_Expanding to nearby areas very soon!_',
      state || null
    );
    await new Promise((resolve) => setTimeout(resolve, 2000));
    if (!isRegistered) {
      if (!user.name) {
        await sendText("Welcome to *Let's Meat*!\n\nPlease enter your *Full Name* to get started:", { step: 'reg_name', draft: {}, updatedAt: Date.now() });
        return;
      }
      if (!user.phone) {
        const wa10 = convId.slice(-10);
        await sendButtons(
          `Hi *${user.name}*! Enter your *10-digit mobile number*, or tap below to use this WhatsApp number:`,
          [{ id: `phone:${wa10}`, title: `Use ${wa10}` }],
          { step: 'reg_phone', draft: { name: user.name }, updatedAt: Date.now() }
        );
        return;
      }
      await askCommunity({ name: user.name, phone: user.phone }, `Hi *${user.name}*! Let's save your delivery address.`);
      return;
    }
    await sendMenu();
    return;
  }

  const draft = { ...(state.draft || {}) };

  if (nfmReplyJson) {
    let flowData = {};
    try { flowData = JSON.parse(nfmReplyJson); } catch {}
    const products = await listActiveProducts();
    const cutVal = String(flowData.cut || '').trim().toLowerCase();
    const picked = products.find((p) => p.id.toLowerCase() === cutVal)
      || products.find((p) => p.name.toLowerCase() === cutVal || cutVal.includes(p.name.toLowerCase()) || p.name.toLowerCase().includes(cutVal));
    const w = parseWeightKg(flowData.weight);
    if (!picked || !Number.isFinite(w) || w < 0.25 || w > 20) {
      await sendMenu('Please select both a valid cut and weight.', draft);
      return;
    }
    const weightKg = Math.round(w * 100) / 100;
    draft.productId = picked.id;
    draft.productName = picked.name;
    draft.pricePerKg = picked.price;
    draft.weightKg = weightKg;
    const item = { productId: picked.id, productName: picked.name, pricePerKg: picked.price, weightKg };
    const items = Array.isArray(draft.items) ? [...draft.items] : [];
    const existingIdx = items.findIndex((x) => x.productId === item.productId);
    if (existingIdx >= 0) {
      const combinedWeight = Math.round(((Number(items[existingIdx].weightKg) || 0) + weightKg) * 100) / 100;
      items[existingIdx] = { ...item, weightKg: combinedWeight };
    } else {
      items.push(item);
    }
    draft.items = items;
    const cartTotal = items.reduce((s, it) => s + Math.round(it.pricePerKg * it.weightKg), 0);
    const cartLines = items.map((it) => `• *${it.productName}* × ${it.weightKg} kg — ₹${Math.round(it.pricePerKg * it.weightKg)}`);
    await sendButtons(
      `*Your Cart:*\n${cartLines.join('\n')}\n*Total:* ₹${cartTotal}\n\nWant to add/modify a cut, or proceed?`,
      [{ id: 'cart_add', title: 'Add / Update Cut' }, { id: 'cart_remove', title: 'Remove a Cut' }, { id: 'cart_done', title: 'Proceed' }],
      { step: 'more_cuts', draft, updatedAt: Date.now() }
    );
    return;
  }

  if (state.step === 'reg_name') {
    const nameVal = rawText.replace(/\s+/g, ' ').trim().slice(0, 80);
    if (nameVal.length < 2) {
      await sendText("Please enter your *Full Name*:", { ...state, updatedAt: Date.now() });
      return;
    }
    draft.name = nameVal;
    await db.collection('users').updateOne({ _id: uid }, { $set: { name: nameVal } }, { upsert: true });
    const wa10 = convId.slice(-10);
    await sendButtons(
      `Thanks, *${nameVal}*! Enter your *10-digit mobile number*, or tap below to use this WhatsApp number:`,
      [{ id: `phone:${wa10}`, title: `Use ${wa10}` }],
      { step: 'reg_phone', draft, updatedAt: Date.now() }
    );
    return;
  }

  if (state.step === 'reg_phone') {
    const phRaw = lower.startsWith('phone:') ? lower.slice(6) : rawText;
    const ph10 = phRaw.replace(/\D/g, '').slice(-10);
    if (!/^[6-9]\d{9}$/.test(ph10)) {
      await sendText("Please enter a valid *10-digit mobile number* (e.g. 9848012345):", { ...state, updatedAt: Date.now() });
      return;
    }
    draft.phone = '+91 ' + ph10;
    await db.collection('users').updateOne({ _id: uid }, { $set: { phone: draft.phone } }, { upsert: true });
    await askCommunity(draft);
    return;
  }

  const sendConfirm = async (nextDraft) => {
    nextDraft.slot = 'Before 8 AM';
    nextDraft.weekend = nextSundayIst();
    if (!nextDraft.district && nextDraft.societyKey && nextDraft.societyKey !== 'other') {
      const resolved = await resolveSociety(nextDraft.societyKey);
      if (resolved?.district) nextDraft.district = resolved.district;
    }
    const items = (Array.isArray(nextDraft.items) && nextDraft.items.length)
      ? nextDraft.items
      : [{ productId: nextDraft.productId, productName: nextDraft.productName, pricePerKg: nextDraft.pricePerKg, weightKg: nextDraft.weightKg }];
    const subtotal = items.reduce((s, it) => s + Math.round(it.pricePerKg * it.weightKg), 0);
    const itemLines = items.map((it) => `• *${it.productName}* × ${it.weightKg} kg — ₹${Math.round(it.pricePerKg * it.weightKg)}`);
    const custName = user.name || nextDraft.name || prettyPhone(convId);
    const custPhone = user.phone || nextDraft.phone || prettyPhone(convId);
    const summary = [
      '*Please verify your order & delivery details:*',
      ...itemLines,
      `*Total:* ₹${subtotal}`,
      `*Customer:* ${custName} (${custPhone})`,
      `*Building:* ${nextDraft.flat}, ${nextDraft.societyName}`,
      `*District:* ${nextDraft.district || 'Hyderabad'}`,
      `*Delivery:* Sunday before 8 AM (${nextDraft.weekend})`,
    ].join('\n');
    await sendButtons(
      summary,
      [{ id: 'order_confirm', title: 'Confirm Order' }, { id: 'order_addr', title: 'Edit Address' }, { id: 'order_restart', title: 'Change Cuts' }],
      { step: 'confirm', draft: nextDraft, updatedAt: Date.now() }
    );
  };

  const sendWeightMenu = async (picked, nextDraft, prefix = '') => {
    const site = await loadSite();
    const weights = (site.weights || DEFAULT_SITE.weights).slice(0, 10);
    const rows = weights.map((w) => ({ id: `wt:${w}`, title: `${w} kg`, description: `₹${Math.round(picked.price * w)}` }));
    const header = prefix || `*${picked.name}* — ₹${picked.price}/kg\nSelect weight (or type e.g. 1.5):`;
    await sendList(header, 'Select Weight', rows, { step: 'weight', draft: nextDraft, updatedAt: Date.now() });
  };

  if (state.step === 'cut') {
    if (lower === 'cut:cancel' && Array.isArray(draft.items) && draft.items.length) {
      const items = draft.items;
      const cartTotal = items.reduce((s, it) => s + Math.round(it.pricePerKg * it.weightKg), 0);
      const cartLines = items.map((it) => `• *${it.productName}* × ${it.weightKg} kg — ₹${Math.round(it.pricePerKg * it.weightKg)}`);
      await sendButtons(
        `No changes made.\n\n*Your Cart:*\n${cartLines.join('\n')}\n*Total:* ₹${cartTotal}`,
        [{ id: 'cart_add', title: 'Add / Update Cut' }, { id: 'cart_remove', title: 'Remove a Cut' }, { id: 'cart_done', title: 'Proceed' }],
        { step: 'more_cuts', draft, updatedAt: Date.now() }
      );
      return;
    }
    const products = await listActiveProducts();
    const cutId = lower.startsWith('cut:') ? lower.slice(4) : '';
    const idx = /^\d+$/.test(lower) ? Number(lower) - 1 : -1;
    const picked = cutId
      ? products.find((p) => p.id.toLowerCase() === cutId)
      : (idx >= 0 && idx < products.length)
        ? products[idx]
        : products.find((p) => p.name.toLowerCase() === lower || p.name.toLowerCase().includes(lower) || lower.includes(p.id.toLowerCase()));
    if (!picked) {
      await sendMenu("Please select a cut from the list.", draft);
      return;
    }
    draft.productId = picked.id;
    draft.productName = picked.name;
    draft.pricePerKg = picked.price;
    await sendWeightMenu(picked, draft);
    return;
  }

  if (state.step === 'weight') {
    const wtStr = lower.startsWith('wt:') ? lower.slice(3) : rawText;
    const w = parseWeightKg(wtStr);
    if (!Number.isFinite(w) || w < 0.25 || w > 20) {
      await sendWeightMenu(
        { name: draft.productName, price: draft.pricePerKg },
        draft,
        `Please select a weight from the list or type a valid weight (0.25–20 kg) for *${draft.productName}*:`,
      );
      return;
    }
    const weightKg = Math.round(w * 100) / 100;
    draft.weightKg = weightKg;
    const item = { productId: draft.productId, productName: draft.productName, pricePerKg: draft.pricePerKg, weightKg };
    const items = Array.isArray(draft.items) ? [...draft.items] : [];
    const existingIdx = items.findIndex((x) => x.productId === item.productId);
    if (existingIdx >= 0) {
      const combinedWeight = Math.round(((Number(items[existingIdx].weightKg) || 0) + weightKg) * 100) / 100;
      items[existingIdx] = { ...item, weightKg: combinedWeight };
    } else {
      items.push(item);
    }
    draft.items = items;

    const cartTotal = items.reduce((s, it) => s + Math.round(it.pricePerKg * it.weightKg), 0);
    const cartLines = items.map((it) => `• *${it.productName}* × ${it.weightKg} kg — ₹${Math.round(it.pricePerKg * it.weightKg)}`);
    await sendButtons(
      `*Your Cart:*\n${cartLines.join('\n')}\n*Total:* ₹${cartTotal}\n\nWant to add/modify a cut, or proceed?`,
      [{ id: 'cart_add', title: 'Add / Update Cut' }, { id: 'cart_remove', title: 'Remove a Cut' }, { id: 'cart_done', title: 'Proceed' }],
      { step: 'more_cuts', draft, updatedAt: Date.now() }
    );
    return;
  }

  if (state.step === 'more_cuts') {
    if (lower === 'cart_add' || lower === 'add' || lower === 'add / update cut' || lower === 'add another cut') {
      await sendMenu('Choose a cut to add or update its weight:', draft);
      return;
    }
    if (lower === 'cart_remove' || lower === 'remove a cut' || lower === 'remove') {
      const items = Array.isArray(draft.items) ? draft.items : [];
      if (!items.length) {
        await sendMenu('Your cart is empty.', {});
        return;
      }
      const rows = [
        ...items.map((it, i) => ({ id: `rm:${i}`, title: `Remove ${it.productName}`, description: `${it.weightKg} kg — ₹${Math.round(it.pricePerKg * it.weightKg)}` })),
        { id: 'rm:all', title: 'Clear Entire Cart', description: 'Start fresh with a new cut' },
        { id: 'rm:cancel', title: 'Cancel', description: 'Keep current cart unchanged' },
      ];
      await sendList('Select a cut to remove from your cart:', 'Remove Cut', rows, { step: 'cart_remove', draft, updatedAt: Date.now() });
      return;
    }
    if (lower === 'cart_done' || lower === 'proceed' || lower === 'done' || lower === 'yes' || lower === 'back to summary') {
      const items = Array.isArray(draft.items) ? draft.items : [];
      if (!items.length && !draft.productId) {
        await sendMenu('Your cart is empty.', {});
        return;
      }
      if (hasSavedAddr) {
        draft.societyKey = user.societyKey;
        draft.societyName = user.societyName;
        draft.address = user.address || '';
        draft.flat = user.flat;
        draft.district = user.district || '';
        if (!draft.district && user.societyKey !== 'other') {
          const resolved = await resolveSociety(user.societyKey);
          if (resolved?.district) draft.district = resolved.district;
        }
        await sendConfirm(draft);
        return;
      }
      await askCommunity(draft, "Let's confirm your delivery address.");
      return;
    }
    await sendButtons(
      "Tap *Add / Update Cut* to add or change items, *Remove a Cut* to drop an item, or *Proceed* to continue.",
      [{ id: 'cart_add', title: 'Add / Update Cut' }, { id: 'cart_remove', title: 'Remove a Cut' }, { id: 'cart_done', title: 'Proceed' }],
      { ...state, updatedAt: Date.now() }
    );
    return;
  }

  if (state.step === 'cart_remove') {
    const items = Array.isArray(draft.items) ? [...draft.items] : [];
    if (lower === 'rm:cancel') {
      const cartTotal = items.reduce((s, it) => s + Math.round(it.pricePerKg * it.weightKg), 0);
      const cartLines = items.map((it) => `• *${it.productName}* × ${it.weightKg} kg — ₹${Math.round(it.pricePerKg * it.weightKg)}`);
      await sendButtons(
        `No changes made.\n\n*Your Cart:*\n${cartLines.join('\n')}\n*Total:* ₹${cartTotal}`,
        [{ id: 'cart_add', title: 'Add / Update Cut' }, { id: 'cart_remove', title: 'Remove a Cut' }, { id: 'cart_done', title: 'Proceed' }],
        { step: 'more_cuts', draft, updatedAt: Date.now() }
      );
      return;
    }
    if (lower === 'rm:all') {
      await sendMenu('Cart cleared.', {});
      return;
    }
    const idx = lower.startsWith('rm:') ? Number(lower.slice(3)) : -1;
    if (idx >= 0 && idx < items.length) {
      const removed = items.splice(idx, 1)[0];
      draft.items = items;
      if (!items.length) {
        delete draft.productId;
        delete draft.productName;
        delete draft.pricePerKg;
        delete draft.weightKg;
        await sendMenu(`Removed *${removed.productName}*. Your cart is now empty.`, {});
        return;
      }
      const cartTotal = items.reduce((s, it) => s + Math.round(it.pricePerKg * it.weightKg), 0);
      const cartLines = items.map((it) => `• *${it.productName}* × ${it.weightKg} kg — ₹${Math.round(it.pricePerKg * it.weightKg)}`);
      await sendButtons(
        `Removed *${removed.productName}*.\n\n*Updated Cart:*\n${cartLines.join('\n')}\n*Total:* ₹${cartTotal}`,
        [{ id: 'cart_add', title: 'Add / Update Cut' }, { id: 'cart_remove', title: 'Remove a Cut' }, { id: 'cart_done', title: 'Proceed' }],
        { step: 'more_cuts', draft, updatedAt: Date.now() }
      );
      return;
    }
    await sendButtons(
      'Choose an option below to modify your cart:',
      [{ id: 'cart_add', title: 'Add / Update Cut' }, { id: 'cart_remove', title: 'Remove a Cut' }, { id: 'cart_done', title: 'Proceed' }],
      { step: 'more_cuts', draft, updatedAt: Date.now() }
    );
    return;
  }

  if (state.step === 'address_confirm') {
    if (lower === 'addr_saved' || lower === 'yes' || lower === '1') {
      draft.societyKey = user.societyKey;
      draft.societyName = user.societyName;
      draft.address = user.address || '';
      draft.flat = user.flat;
      await sendConfirm(draft);
      return;
    }
    await askCommunity(draft);
    return;
  }

  if (state.step === 'community') {
    if (/^(no|nope|nah|none|n\/a|na|change|back|wrong|not this|addr_other|other|others)$/i.test(lower)) {
      await sendCommonCommunities(draft, "No problem! Pick a common community below, or type your building name to search:");
      return;
    }
    const matches = await searchSocieties(rawText, 9);
    if (matches.length === 1 || (matches.length > 1 && matches[0].name.toLowerCase() === lower)) {
      draft.societyKey = matches[0].key;
      draft.societyName = matches[0].name;
      draft.district = matches[0].district || '';
      draft.address = '';
      await sendText(`*${draft.societyName}*${draft.district ? ` (${draft.district})` : ''} — enter your *Tower & Flat* (e.g. B 402):`, { step: 'flat', draft, updatedAt: Date.now() });
      return;
    }
    if (matches.length > 1) {
      draft.societyChoices = matches.map((m) => ({ key: m.key, name: m.name, area: m.area, district: m.district || '' }));
      const rows = matches.map((m, i) => ({ id: `soc:${i}`, title: m.name, description: m.area || m.district || '' }));
      await sendList("Select your building:", 'Choose Building', rows, { step: 'community_pick', draft, updatedAt: Date.now() });
      return;
    }
    await sendText(
      `Couldn't find "${rawText.slice(0, 60)}" in our list. Please type another building / community name:`,
      { ...state, draft, updatedAt: Date.now() }
    );
    return;
  }

  if (state.step === 'community_pick') {
    if (/^(no|nope|nah|none|n\/a|na|change|back|wrong|not this|soc:other|addr_other|other|others)$/i.test(lower)) {
      await sendCommonCommunities(draft, "No problem! Pick a common community below, or type your building name to search:");
      return;
    }
    const choices = draft.societyChoices || [];
    const idx = lower.startsWith('soc:') ? Number(lower.slice(4)) : (/^\d+$/.test(lower) ? Number(lower) - 1 : -1);
    const picked = (idx >= 0 && idx < choices.length) ? choices[idx] : null;
    if (!picked && !interactiveId && rawText.trim().length >= 2) {
      const matches = await searchSocieties(rawText, 9);
      if (matches.length === 1 || (matches.length > 1 && matches[0].name.toLowerCase() === lower)) {
        draft.societyKey = matches[0].key;
        draft.societyName = matches[0].name;
        draft.district = matches[0].district || '';
        draft.address = '';
        delete draft.societyChoices;
        await sendText(`*${draft.societyName}*${draft.district ? ` (${draft.district})` : ''} — enter your *Tower & Flat* (e.g. B 402):`, { step: 'flat', draft, updatedAt: Date.now() });
        return;
      }
      if (matches.length > 1) {
        draft.societyChoices = matches.map((m) => ({ key: m.key, name: m.name, area: m.area, district: m.district || '' }));
        const rows = matches.map((m, i) => ({ id: `soc:${i}`, title: m.name, description: m.area || m.district || '' }));
        await sendList("Select your building:", 'Choose Building', rows, { step: 'community_pick', draft, updatedAt: Date.now() });
        return;
      }
      await sendText(`Couldn't find "${rawText.slice(0, 60)}" in our list. Please type another building / community name:`, { step: 'community', draft, updatedAt: Date.now() });
      return;
    }
    if (!picked) {
      const rows = choices.map((m, i) => ({ id: `soc:${i}`, title: m.name, description: m.area || '' }));
      await sendList("Please select your building:", 'Choose Building', rows, { ...state, updatedAt: Date.now() });
      return;
    }
    draft.societyKey = picked.key;
    draft.societyName = picked.name;
    draft.district = picked.district || '';
    draft.address = '';
    delete draft.societyChoices;
    await sendText(`*${draft.societyName}*${draft.district ? ` (${draft.district})` : ''} — enter your *Tower & Flat* (e.g. B 402):`, { step: 'flat', draft, updatedAt: Date.now() });
    return;
  }

  if (state.step === 'other_address') {
    if (interactiveId) {
      await sendText("Please type your *full delivery address*:", { ...state, updatedAt: Date.now() });
      return;
    }
    const addr = rawText.trim().slice(0, 240);
    if (addr.length < 5) {
      await sendText("Please enter your *full delivery address*:", { ...state, updatedAt: Date.now() });
      return;
    }
    draft.societyKey = 'other';
    draft.societyName = addr;
    draft.address = addr;
    draft.district = 'Hyderabad';
    await sendText("Enter your *Tower & Flat* (or House/Floor no.):", { step: 'flat', draft, updatedAt: Date.now() });
    return;
  }

  if (state.step === 'flat') {
    if (lower === 'addr_other' || lower === 'soc:other') {
      await sendText("Please enter your *full delivery address*:", { step: 'other_address', draft, updatedAt: Date.now() });
      return;
    }
    if (interactiveId) {
      await sendText("Please type your *Tower & Flat* (e.g. Tower B 402):", { ...state, updatedAt: Date.now() });
      return;
    }
    const flatVal = rawText.slice(0, 80);
    if (!flatVal) {
      await sendText("Enter your *Tower & Flat* (e.g. Tower B 402):", { ...state, updatedAt: Date.now() });
      return;
    }
    if (/^(no|nope|nah|none|n\/a|na|change|back|wrong|not this)$/i.test(flatVal.trim())) {
      await sendCommonCommunities(draft, "No problem! Pick a common community below, or type your building name to search:");
      return;
    }
    draft.flat = flatVal;
    await db.collection('users').updateOne(
      { _id: uid },
      { $set: { societyKey: draft.societyKey, societyName: draft.societyName, address: draft.address || '', district: draft.district || '', flat: draft.flat } },
      { upsert: true }
    );
    if (!draft.productId) {
      await sendMenu(`Address saved for *${user.name || draft.name}*!`);
      return;
    }
    await sendConfirm(draft);
    return;
  }

  if (state.step === 'confirm') {
    if (lower === 'order_addr' || lower === 'edit address') {
      await askCommunity(draft, "Let's update your delivery address.");
      return;
    }
    if (lower === 'order_restart' || lower === 'change cuts') {
      const items = (Array.isArray(draft.items) && draft.items.length)
        ? draft.items
        : (draft.productId ? [{ productId: draft.productId, productName: draft.productName, pricePerKg: draft.pricePerKg, weightKg: draft.weightKg }] : []);
      draft.items = items;
      if (!items.length) {
        await sendMenu('Choose a cut to start your order:', {});
        return;
      }
      const cartTotal = items.reduce((s, it) => s + Math.round(it.pricePerKg * it.weightKg), 0);
      const cartLines = items.map((it) => `• *${it.productName}* × ${it.weightKg} kg — ₹${Math.round(it.pricePerKg * it.weightKg)}`);
      await sendButtons(
        `*Current Cart:*\n${cartLines.join('\n')}\n*Total:* ₹${cartTotal}\n\nWhat would you like to change?`,
        [{ id: 'cart_add', title: 'Add / Update Cut' }, { id: 'cart_remove', title: 'Remove a Cut' }, { id: 'cart_done', title: 'Back to Summary' }],
        { step: 'more_cuts', draft, updatedAt: Date.now() }
      );
      return;
    }
    if (lower === 'order_confirm' || /^(yes|y|confirm|confirm order|ok|sure)$/i.test(lower)) {
      const useRazorpay = Boolean(razorpayKeyId && razorpayKeySecret);
      const cutoffMs = nextSat9pmIstMs();
      if (isBookingClosedIst() || (useRazorpay && cutoffMs - Date.now() < 15 * 60_000)) {
        await sendText(
          "*Order Bookings Closed*\nBookings and payments for this Sunday's delivery closed at *Saturday 9:00 PM*.\n\nWe reopen on *Friday* for next Sunday's orders!",
          null
        );
        return;
      }
      const name = String(user.name || user.waProfileName || prettyPhone(convId)).slice(0, 120);
      const phone = String(user.phone || prettyPhone(convId)).replace(/\s+/g, '');
      const items = (Array.isArray(draft.items) && draft.items.length)
        ? draft.items
        : [{ productId: draft.productId, productName: draft.productName, pricePerKg: draft.pricePerKg, weightKg: draft.weightKg }];
      const createdDocs = [];
      const createdIds = [];
      for (const it of items) {
        const created = await insertOrder({
          uid,
          fields: {
            email: user.email || '',
            name,
            phone,
            flat: draft.flat,
            productId: it.productId,
            productName: it.productName,
            societyKey: draft.societyKey,
            societyName: draft.societyName,
            district: draft.district || '',
            slot: draft.slot,
            weekend: draft.weekend,
            notes: 'Ordered via WhatsApp',
            source: 'whatsapp',
          },
          pricePerKg: it.pricePerKg,
          weightKg: it.weightKg,
          useWallet: false,
          decide: () => useRazorpay
            ? ({ status: 'pending_payment', payment: { method: 'razorpay', status: 'pending' } })
            : ({ status: 'confirmed', payment: { method: 'whatsapp', status: 'pending' } }),
        });
        createdDocs.push(created);
        createdIds.push('#' + created.id.slice(-6).toUpperCase());
      }
      await db.collection('users').updateOne(
        { _id: uid },
        { $set: { societyKey: draft.societyKey, societyName: draft.societyName, district: draft.district || '', flat: draft.flat, lastOrderAt: Date.now() } },
        { upsert: true }
      );
      const totalAmt = items.reduce((s, it) => s + Math.round(it.pricePerKg * it.weightKg), 0);
      const itemSummary = items.map((it) => `• ${it.productName} × ${it.weightKg} kg`).join('\n');

      if (useRazorpay) {
        try {
          const auth = Buffer.from(`${razorpayKeyId}:${razorpayKeySecret}`).toString('base64');
          const linkRes = await fetch('https://api.razorpay.com/v1/payment_links', {
            method: 'POST',
            headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              amount: totalAmt * 100,
              currency: 'INR',
              accept_partial: false,
              description: `Let's Meat ${createdIds.join(', ')}`,
              customer: {
                name,
                contact: '+91' + digitsOnly(phone).slice(-10),
                ...(user.email ? { email: user.email } : {}),
              },
              notify: { sms: false, email: false },
              reminder_enable: false,
              notes: { orderIds: createdDocs.map((d) => d.id).join(','), convId },
              expire_by: Math.floor(cutoffMs / 1000),
              callback_url: `${publicBaseUrl}/api/razorpay/callback`,
              callback_method: 'get',
            }),
          });
          const linkData = await linkRes.json();
          if (!linkRes.ok || !linkData?.short_url) {
            throw new Error(linkData?.error?.description || `Razorpay ${linkRes.status}`);
          }
          await db.collection('orders').updateMany(
            { _id: { $in: createdDocs.map((d) => d.id) } },
            { $set: { 'payment.razorpayLinkId': linkData.id, 'payment.shortUrl': linkData.short_url } }
          );
          await sendText(
            `*Complete Payment to Confirm Order ${createdIds.join(', ')}*\n${itemSummary}\n*Amount:* ₹${totalAmt}\n\n*Pay here:* ${linkData.short_url}\n\nYour order will be confirmed automatically once payment succeeds.`,
            null
          );
          const pendingIds = createdDocs.map((d) => d.id);
          const toWa = message.from;
          const shortList = createdIds.join(', ');
          const payUrl = linkData.short_url;
          setTimeout(async () => {
            try {
              if (!db || isBookingClosedIst()) return;
              const rows = await db.collection('orders').find({ _id: { $in: pendingIds } }).toArray();
              const stillPending = rows.filter((o) => o.status === 'pending_payment' && !o.paymentReminderSentAt);
              if (!stillPending.length) return;
              await db.collection('orders').updateMany(
                { _id: { $in: stillPending.map((o) => o._id) } },
                { $set: { paymentReminderSentAt: Date.now() } }
              );
              const reminder = `Still thinking it over? Your Sunday mutton is waiting!\n\nComplete your payment for Order *${shortList}* (*₹${totalAmt}*) before Saturday 9 PM cutoff:\n${payUrl}`;
              const sent = await sendWhatsAppText(toWa, reminder);
              await recordOutboundMessage({ wamid: sent?.messages?.[0]?.id, convId, text: reminder, via: 'payment_reminder' });
            } catch (e) {
              console.error('Payment 5-min reminder failed:', e.message);
            }
          }, 5 * 60_000);
          return;
        } catch (err) {
          console.error('Razorpay link creation failed:', err.message);
          await sendText(
            `Order *${createdIds.join(', ')}* is saved (*pending payment*), but the payment link could not be generated right now. Reply *MENU* to try again.`,
            null
          );
          return;
        }
      }

      await sendText(`Order *${createdIds.join(', ')}* confirmed!\n${itemSummary}\nTotal: *₹${totalAmt}* · Sunday before 8 AM (${draft.weekend})\n\nReply *MENU* to order again.`, null);
      const fullAddr = [draft.flat, draft.societyName, draft.district].filter(Boolean).join(', ');
      const adminAlert = [
        '*New Order Confirmed!*',
        `*Order ID:* ${createdIds.join(', ')}`,
        `*Payment:* pending (whatsapp)`,
        `*Name:* ${name}`,
        `*Phone:* ${phone}`,
        `*Address:* ${fullAddr}`,
        ...items.map((it) => `• *${it.productName}* × ${it.weightKg} kg — ₹${Math.round(it.pricePerKg * it.weightKg)}`),
        `*Total:* ₹${totalAmt}`,
        `*Delivery:* Sunday before 8 AM (${draft.weekend})`,
      ].join('\n');
      for (const adm of whatsappAdminPhones) {
        sendWhatsAppText('91' + adm, adminAlert).catch((e) => console.error('Admin WhatsApp alert failed:', e.message));
      }
      return;
    }
    await sendText("Tap *Confirm Order* above, or reply *MENU* to start over.", { ...state, updatedAt: Date.now() });
  }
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

async function confirmRazorpayPayment({ paymentLinkId, paymentId }) {
  if (!db || !paymentLinkId) return { ok: false, orders: [] };
  const orders = await db.collection('orders').find({ 'payment.razorpayLinkId': paymentLinkId }).toArray();
  if (!orders.length) return { ok: false, orders: [] };

  const pending = orders.filter((o) => o.status === 'pending_payment' || o.payment?.status !== 'paid');
  if (!pending.length) return { ok: true, alreadyConfirmed: true, orders };

  const paidAt = Date.now();
  await db.collection('orders').updateMany(
    { _id: { $in: pending.map((o) => o._id) } },
    { $set: { status: 'confirmed', 'payment.status': 'paid', 'payment.paymentId': paymentId || '', 'payment.paidAt': paidAt } }
  );
  invalidateBootstrap('orders');

  const first = pending[0];
  const shortIds = pending.map((o) => '#' + String(o._id).slice(-6).toUpperCase());
  const totalAmt = pending.reduce((s, o) => s + (Number(o.total) || 0), 0);
  const itemLines = pending.map((o) => `• ${o.productName} × ${o.weightKg} kg — ₹${o.total}`);
  const ph10 = digitsOnly(first.phone || first.uid).slice(-10);

  if (/^[6-9]\d{9}$/.test(ph10) && whatsappAccessToken && whatsappPhoneNumberId) {
    const custWa = '91' + ph10;
    const custMsg = [
      `*Payment Received — Order ${shortIds.join(', ')} Confirmed!*`,
      ...itemLines,
      `*Paid:* ₹${totalAmt}`,
      ...(paymentId ? [`*Payment ID:* ${paymentId}`] : []),
      `*Delivery:* Sunday before 8 AM (${first.weekend || ''})`,
      `\nReply *MENU* to order again.`,
    ].join('\n');
    sendWhatsAppText(custWa, custMsg)
      .then((sent) => recordOutboundMessage({ wamid: sent?.messages?.[0]?.id, convId: custWa, text: custMsg, via: 'payment_confirmed' }))
      .catch((e) => console.error('Razorpay customer WhatsApp notify failed:', e.message));
  }

  if (whatsappAccessToken && whatsappPhoneNumberId) {
    const fullAddr = [first.flat, first.societyName, first.district].filter(Boolean).join(', ');
    const adminAlert = [
      '*New Paid Order Confirmed!*',
      `*Order ID:* ${shortIds.join(', ')}`,
      `*Payment:* paid (razorpay${paymentId ? ` · ${paymentId}` : ''})`,
      `*Name:* ${first.name || 'Customer'}`,
      `*Phone:* ${first.phone || ''}`,
      `*Address:* ${fullAddr}`,
      ...itemLines,
      `*Total:* ₹${totalAmt}`,
      `*Delivery:* Sunday before 8 AM (${first.weekend || ''})`,
    ].join('\n');
    for (const adm of whatsappAdminPhones) {
      sendWhatsAppText('91' + adm, adminAlert).catch((e) => console.error('Admin WhatsApp alert failed:', e.message));
    }
  }
  return { ok: true, orders: pending };
}

app.get('/api/razorpay/callback', async (req, res) => {
  const paymentId = String(req.query.razorpay_payment_id || '');
  const linkId = String(req.query.razorpay_payment_link_id || '');
  const refId = String(req.query.razorpay_payment_link_reference_id || '');
  const status = String(req.query.razorpay_payment_link_status || '');
  const sig = String(req.query.razorpay_signature || '');

  if (!razorpayKeySecret || !paymentId || !linkId || !sig) {
    return res.status(400).send('<h2>Invalid payment callback.</h2>');
  }
  const expected = crypto.createHmac('sha256', razorpayKeySecret)
    .update(`${linkId}|${refId}|${status}|${paymentId}`)
    .digest('hex');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(400).send('<h2>Payment signature verification failed.</h2>');
  }

  if (status === 'paid') {
    await confirmRazorpayPayment({ paymentLinkId: linkId, paymentId }).catch((e) => console.error('Callback confirm error:', e.message));
    return res.send(
      '<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Payment Successful — Let\'s Meat</title></head>' +
      '<body style="font-family:Georgia,serif;background:#FAF6EE;color:#18120E;display:grid;place-items:center;min-height:100vh;margin:0;padding:24px;text-align:center">' +
      '<div style="background:#fff;border:1px solid #E6DAC6;border-radius:18px;padding:32px;max-width:440px">' +
      '<h2 style="color:#1B6E3A;margin-top:0">Payment Successful! ✅</h2>' +
      '<p>Your <b>Let\'s Meat</b> order is confirmed. We\'ve sent your confirmation on WhatsApp.</p>' +
      `<p style="color:#6E6254;font-size:14px">Payment ID: ${paymentId.replace(/[<>&"]/g, '')}</p>` +
      '<a href="/" style="display:inline-block;margin-top:16px;padding:10px 20px;background:#18120E;color:#fff;text-decoration:none;border-radius:10px">Back to Let\'s Meat</a>' +
      '</div></body></html>'
    );
  }
  return res.send('<h2>Payment not completed. You can retry from the link in WhatsApp.</h2>');
});

app.post('/api/webhooks/razorpay', express.raw({ type: 'application/json', limit: '1mb' }), async (req, res) => {
  const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
  const secret = razorpayWebhookSecret || razorpayKeySecret;
  if (!secret) return res.sendStatus(503);

  const sig = String(req.get('x-razorpay-signature') || '');
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.sendStatus(401);

  let event;
  try { event = JSON.parse(rawBody.toString('utf8')); }
  catch { return res.sendStatus(400); }

  if (event?.event === 'payment_link.paid') {
    const linkId = event?.payload?.payment_link?.entity?.id;
    const paymentId = event?.payload?.payment?.entity?.id;
    await confirmRazorpayPayment({ paymentLinkId: linkId, paymentId }).catch((e) => console.error('Razorpay webhook confirm error:', e.message));
  }
  res.json({ ok: true });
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

function createPgDb(pgPool) {
  const getPath = (obj, keyPath) => {
    if (!obj || typeof obj !== 'object') return undefined;
    if (Object.prototype.hasOwnProperty.call(obj, keyPath)) return obj[keyPath];
    let cur = obj;
    for (const part of String(keyPath).split('.')) {
      if (cur == null || typeof cur !== 'object') return undefined;
      cur = cur[part];
    }
    return cur;
  };
  const setPath = (obj, keyPath, val) => {
    const parts = String(keyPath).split('.');
    let cur = obj;
    for (let i = 0; i < parts.length - 1; i++) {
      const k = parts[i];
      if (!cur[k] || typeof cur[k] !== 'object' || Array.isArray(cur[k])) cur[k] = {};
      cur = cur[k];
    }
    cur[parts[parts.length - 1]] = val instanceof Date ? val.toISOString() : val;
  };
  const unsetPath = (obj, keyPath) => {
    const parts = String(keyPath).split('.');
    let cur = obj;
    for (let i = 0; i < parts.length - 1; i++) {
      if (!cur || typeof cur !== 'object') return;
      cur = cur[parts[i]];
    }
    if (cur && typeof cur === 'object') delete cur[parts[parts.length - 1]];
  };
  const normCmp = (v) => (v instanceof Date ? v.getTime() : (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v) ? Date.parse(v) : v));
  const matchesFilter = (doc, filter = {}) => {
    for (const [k, cond] of Object.entries(filter)) {
      const val = getPath(doc, k);
      if (cond && typeof cond === 'object' && !Array.isArray(cond) && !(cond instanceof Date) && !(cond instanceof RegExp)) {
        if ('$in' in cond && !cond.$in.includes(val)) return false;
        if ('$ne' in cond && val === cond.$ne) return false;
        if ('$gt' in cond && !(normCmp(val) > normCmp(cond.$gt))) return false;
        if ('$gte' in cond && !(normCmp(val) >= normCmp(cond.$gte))) return false;
        if ('$lt' in cond && !(normCmp(val) < normCmp(cond.$lt))) return false;
        if ('$lte' in cond && !(normCmp(val) <= normCmp(cond.$lte))) return false;
      } else if (cond instanceof RegExp) {
        if (!cond.test(String(val ?? ''))) return false;
      } else if (val !== cond) {
        return false;
      }
    }
    return true;
  };
  const applyUpdate = (base, update, isInsert = false) => {
    const next = { ...base };
    if (isInsert && update.$setOnInsert) {
      for (const [k, v] of Object.entries(update.$setOnInsert)) {
        if (k === '_id') continue;
        setPath(next, k, v);
      }
    }
    if (update.$set) {
      for (const [k, v] of Object.entries(update.$set)) {
        if (k === '_id') continue;
        setPath(next, k, v);
      }
    }
    if (update.$inc) {
      for (const [k, amt] of Object.entries(update.$inc)) {
        setPath(next, k, (Number(getPath(next, k)) || 0) + Number(amt));
      }
    }
    if (update.$unset) {
      for (const k of Object.keys(update.$unset)) unsetPath(next, k);
    }
    return next;
  };
  const toDoc = (row) => ({ _id: row.id, ...(row.data || {}) });

  return {
    async command() {
      await pgPool.query('SELECT 1');
      return { ok: 1 };
    },
    collection(col) {
      return {
        find(filter = {}) {
          let sortSpec = null;
          let limitNum = null;
          const cursor = {
            sort(s) { sortSpec = s; return cursor; },
            limit(n) { limitNum = n; return cursor; },
            async toArray() {
              const r = (typeof filter._id === 'string')
                ? await pgPool.query('SELECT id, data FROM lm_docs WHERE col = $1 AND id = $2', [col, filter._id])
                : await pgPool.query('SELECT id, data FROM lm_docs WHERE col = $1', [col]);
              let docs = r.rows.map(toDoc).filter((d) => matchesFilter(d, filter));
              if (sortSpec) {
                const entries = Object.entries(sortSpec);
                docs.sort((a, b) => {
                  for (const [k, dir] of entries) {
                    const av = getPath(a, k) ?? 0;
                    const bv = getPath(b, k) ?? 0;
                    if (av < bv) return dir < 0 ? 1 : -1;
                    if (av > bv) return dir < 0 ? -1 : 1;
                  }
                  return 0;
                });
              }
              if (typeof limitNum === 'number') docs = docs.slice(0, limitNum);
              return docs;
            },
          };
          return cursor;
        },
        async findOne(filter = {}) {
          if (typeof filter._id === 'string' && Object.keys(filter).length === 1) {
            const r = await pgPool.query('SELECT id, data FROM lm_docs WHERE col = $1 AND id = $2', [col, filter._id]);
            return r.rows[0] ? toDoc(r.rows[0]) : null;
          }
          const docs = await this.find(filter).limit(1).toArray();
          return docs[0] || null;
        },
        async insertOne(doc) {
          const id = String(doc._id || crypto.randomBytes(10).toString('base64url'));
          const data = { ...doc };
          delete data._id;
          await pgPool.query('INSERT INTO lm_docs (col, id, data) VALUES ($1, $2, $3::jsonb)', [col, id, JSON.stringify(data)]);
          return { insertedId: id };
        },
        async updateOne(filter, update, opts = {}) {
          const c = await pgPool.connect();
          let matchedCount = 0;
          let modifiedCount = 0;
          let upsertedCount = 0;
          try {
            await c.query('BEGIN');
            const r = (typeof filter._id === 'string')
              ? await c.query('SELECT id, data FROM lm_docs WHERE col = $1 AND id = $2 FOR UPDATE', [col, filter._id])
              : await c.query('SELECT id, data FROM lm_docs WHERE col = $1 FOR UPDATE', [col]);
            const existing = r.rows.map(toDoc).find((d) => matchesFilter(d, filter));
            if (existing) {
              matchedCount = 1;
              const next = applyUpdate(existing, update);
              const { _id, ...data } = next;
              await c.query('UPDATE lm_docs SET data = $3::jsonb, updated_at = now() WHERE col = $1 AND id = $2', [col, existing._id, JSON.stringify(data)]);
              modifiedCount = 1;
            } else if (opts.upsert) {
              const id = typeof filter._id === 'string' ? filter._id : crypto.randomBytes(10).toString('base64url');
              const seed = {};
              for (const [k, v] of Object.entries(filter)) {
                if (k !== '_id' && (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')) seed[k] = v;
              }
              const next = applyUpdate(seed, update, true);
              delete next._id;
              await c.query('INSERT INTO lm_docs (col, id, data) VALUES ($1, $2, $3::jsonb) ON CONFLICT (col, id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()', [col, id, JSON.stringify(next)]);
              upsertedCount = 1;
            }
            await c.query('COMMIT');
            return { acknowledged: true, matchedCount, modifiedCount, upsertedCount };
          } catch (e) {
            await c.query('ROLLBACK').catch(() => {});
            throw e;
          } finally {
            c.release();
          }
        },
        async updateMany(filter, update) {
          const docs = await this.find(filter).toArray();
          for (const d of docs) {
            const next = applyUpdate(d, update);
            const { _id, ...data } = next;
            await pgPool.query('UPDATE lm_docs SET data = $3::jsonb, updated_at = now() WHERE col = $1 AND id = $2', [col, d._id, JSON.stringify(data)]);
          }
          return { acknowledged: true, matchedCount: docs.length, modifiedCount: docs.length, upsertedCount: 0 };
        },
        async replaceOne(filter, doc, opts = {}) {
          const id = typeof filter._id === 'string' ? filter._id : (await this.findOne(filter))?._id;
          if (!id && !opts.upsert) return;
          const targetId = id || crypto.randomBytes(10).toString('base64url');
          const data = { ...doc };
          delete data._id;
          await pgPool.query(
            'INSERT INTO lm_docs (col, id, data) VALUES ($1, $2, $3::jsonb) ON CONFLICT (col, id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()',
            [col, targetId, JSON.stringify(data)]
          );
        },
        async findOneAndUpdate(filter, update, opts = {}) {
          const c = await pgPool.connect();
          try {
            await c.query('BEGIN');
            const r = await c.query('SELECT id, data FROM lm_docs WHERE col = $1 FOR UPDATE', [col]);
            const existing = r.rows.map(toDoc).find((d) => matchesFilter(d, filter));
            if (!existing) {
              await c.query('COMMIT');
              return null;
            }
            const next = applyUpdate(existing, update);
            const { _id, ...data } = next;
            await c.query('UPDATE lm_docs SET data = $3::jsonb, updated_at = now() WHERE col = $1 AND id = $2', [col, existing._id, JSON.stringify(data)]);
            await c.query('COMMIT');
            return opts.returnDocument === 'after' ? next : existing;
          } catch (e) {
            await c.query('ROLLBACK').catch(() => {});
            throw e;
          } finally {
            c.release();
          }
        },
        async deleteOne(filter) {
          const doc = await this.findOne(filter);
          if (doc) await pgPool.query('DELETE FROM lm_docs WHERE col = $1 AND id = $2', [col, doc._id]);
          return { acknowledged: true, deletedCount: doc ? 1 : 0 };
        },
        async deleteMany(filter = {}) {
          const docs = await this.find(filter).toArray();
          if (!docs.length) return { acknowledged: true, deletedCount: 0 };
          await pgPool.query('DELETE FROM lm_docs WHERE col = $1 AND id = ANY($2::text[])', [col, docs.map((d) => d._id)]);
          return { acknowledged: true, deletedCount: docs.length };
        },
        async countDocuments(filter = {}) {
          const docs = await this.find(filter).toArray();
          return docs.length;
        },
      };
    },
  };
}

async function connect() {
  if (!pool) throw new Error('Supabase DATABASE_URL is not configured');
  await pool.query(`
    CREATE TABLE IF NOT EXISTS lm_docs (
      col TEXT NOT NULL,
      id TEXT NOT NULL,
      data JSONB NOT NULL DEFAULT '{}'::jsonb,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (col, id)
    );
    CREATE INDEX IF NOT EXISTS idx_lm_docs_col ON lm_docs (col);
    CREATE INDEX IF NOT EXISTS idx_lm_docs_data_gin ON lm_docs USING GIN (data);
    ALTER TABLE lm_docs ENABLE ROW LEVEL SECURITY;
  `);
  db = createPgDb(pool);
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
  const isPrimary = Boolean(adminEmail && email === adminEmail);
  const authDocId = isPrimary ? 'admin' : `admin:${email}`;
  const authDoc = email ? await db.collection('authConfig').findOne({ _id: authDocId }) : null;
  if (!isPrimary && !authDoc) {
    return res.status(403).json({ error: 'This email is not an admin account.' });
  }
  const storedHash = authDoc?.passwordHash || (isPrimary ? process.env.ADMIN_PASSWORD_HASH : '');
  if (!storedHash || !verifyPassword(password, storedHash)) {
    return res.status(401).json({ error: 'Wrong email or password.' });
  }
  // Upgrade legacy SHA-256 hash to scrypt on successful login
  if (!storedHash.startsWith('scrypt:')) {
    await db.collection('authConfig').updateOne(
      { _id: authDocId },
      { $set: { passwordHash: hashPassword(password), email, updatedAt: Date.now() } },
      { upsert: true }
    );
  }
  const u = { uid: 'admin', email, name: 'Admin', provider: 'password', role: 'admin' };
  res.cookie('lm_session', jwt.sign(u, jwtSecret, { expiresIn: '7d' }), cookieOptions(7 * 864e5));
  res.json(u);
}));

app.post('/api/auth/admin/password', authLimiter, requireDb, requireAdmin, asyncHandler(async (req, res) => {
  const oldPw = String(req.body?.oldPassword || '');
  const newPw = String(req.body?.newPassword || '');
  if (!newPw || newPw.length < 8) {
    return res.status(400).json({ error: 'New password must be at least 8 characters.' });
  }
  const reqEmail = String(req.user?.email || '').trim().toLowerCase();
  const isPrimary = !reqEmail || reqEmail === adminEmail;
  const authDocId = isPrimary ? 'admin' : `admin:${reqEmail}`;
  const authDoc = await db.collection('authConfig').findOne({ _id: authDocId });
  const storedHash = authDoc?.passwordHash || (isPrimary ? process.env.ADMIN_PASSWORD_HASH : '');
  if (!storedHash || !verifyPassword(oldPw, storedHash)) {
    return res.status(401).json({ error: 'Current password is wrong.' });
  }
  await db.collection('authConfig').updateOne(
    { _id: authDocId },
    { $set: { passwordHash: hashPassword(newPw), updatedAt: Date.now() } },
    { upsert: true }
  );
  res.json({ ok: true });
}));

app.get('/api/auth/admin/procurement', requireDb, requireAdmin, asyncHandler(async (_req, res) => {
  const doc = await db.collection('authConfig').findOne({ _id: 'procurement' });
  res.json({ email: doc?.email || process.env.PROCUREMENT_EMAIL || '', configured: Boolean(doc?.passwordHash || process.env.PROCUREMENT_PASSWORD_HASH) });
}));

app.post('/api/auth/admin/procurement', authLimiter, requireDb, requireAdmin, asyncHandler(async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  if (!email || !email.includes('@')) return res.status(400).json({ error: 'Enter a valid procurement email.' });
  if (!password || password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters.' });
  await db.collection('authConfig').updateOne(
    { _id: 'procurement' },
    { $set: { email, passwordHash: hashPassword(password), updatedAt: Date.now() } },
    { upsert: true }
  );
  res.json({ ok: true, email });
}));

app.post('/api/auth/procurement/login', authLimiter, requireDb, asyncHandler(async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  const authDoc = await db.collection('authConfig').findOne({ _id: 'procurement' });
  const envEmail = String(process.env.PROCUREMENT_EMAIL || '').trim().toLowerCase();
  const validEmail = authDoc?.email || envEmail;
  const storedHash = authDoc?.passwordHash || process.env.PROCUREMENT_PASSWORD_HASH || '';
  if (!validEmail || email !== validEmail) {
    return res.status(403).json({ error: 'This email is not a procurement account.' });
  }
  if (!storedHash || !verifyPassword(password, storedHash)) {
    return res.status(401).json({ error: 'Wrong email or password.' });
  }
  const u = { uid: 'procurement', email, name: 'Procurement Team', provider: 'password', role: 'procurement' };
  res.cookie('lm_session', jwt.sign(u, jwtSecret, { expiresIn: '7d' }), cookieOptions(7 * 864e5));
  res.json(u);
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
    if (existing && new Date(existing.expiresAt).getTime() > Date.now() && existing.attempts >= OTP_MAX_ATTEMPTS) {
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
  keema: { name: 'Kheema', price: 920 },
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
function isBookingClosedIst(nowMs = Date.now()) {
  const wall = new Date(nowMs + IST_OFFSET_MS);
  const day = wall.getUTCDay();
  const hour = wall.getUTCHours();
  return !(day === 5 || (day === 6 && hour < 21));
}
function nextSat9pmIstMs(nowMs = Date.now()) {
  const wall = new Date(nowMs + IST_OFFSET_MS);
  const daysToSat = (6 - wall.getUTCDay() + 7) % 7;
  const satWallMs = Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate() + daysToSat, 21, 0, 0, 0);
  const satUtcMs = satWallMs - IST_OFFSET_MS;
  return satUtcMs > nowMs ? satUtcMs : satUtcMs + 7 * 86400_000;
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
    vm.runInNewContext(fs.readFileSync(path.join(frontendDir, 'js', 'societies_curated.js'), 'utf8'), sandbox, { timeout: 5000 });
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
async function reserveWallet(uid, subtotal) {
  const profile = (await db.collection('users').findOne({ _id: uid })) || {};
  const want = Math.min(Math.max(0, Math.floor(Number(profile.wallet) || 0)), subtotal);
  if (want <= 0) return 0;
  const r = await db.collection('users').updateOne({ _id: uid, wallet: { $gte: want } }, { $inc: { wallet: -want } });
  if (r.modifiedCount !== 1) throw new Error('Wallet changed during checkout.');
  return want;
}

/* Writes one order: optional wallet deduction + order + wallet ledger + community progress.
   `decide(total)` returns the { status, payment } for the order. */
async function insertOrder({ uid, fields, pricePerKg, weightKg, useWallet, decide }) {
  const subtotal = Math.round(pricePerKg * weightKg);
  const id = crypto.randomBytes(10).toString('base64url');
  const walletUsed = useWallet ? await reserveWallet(uid, subtotal) : 0;
  const total = subtotal - walletUsed;
  const order = { uid, ...fields, pricePerKg, weightKg, subtotal, walletUsed, total, ...decide(total), createdAt: Date.now() };
  await db.collection('orders').insertOne({ _id: id, ...order });
  if (walletUsed > 0) {
    await db.collection('walletTx').insertOne({
      _id: crypto.randomBytes(10).toString('base64url'),
      uid,
      amount: -walletUsed,
      reason: 'Used on order #' + id.slice(-6).toUpperCase(),
      createdAt: Date.now(),
    });
  }
  if (order.societyKey && order.societyKey !== 'other') {
    await db.collection('progress').updateOne({ _id: `${order.weekend}_${order.societyKey}` }, { $inc: { kg: weightKg, orders: 1 } }, { upsert: true });
  }
  return { id, ...order };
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
  if (isBookingClosedIst()) return res.status(409).json({ error: 'Order bookings and payments closed at Saturday 9:00 PM IST.' });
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

/* ---- Admin: send a WhatsApp reply directly from the Admin Inbox ---- */
app.post('/api/admin/whatsapp/reply', requireDb, requireAdmin, asyncHandler(async (req, res) => {
  if (!whatsappConfigured) {
    return res.status(503).json({ error: 'WhatsApp Cloud API credentials are not configured.' });
  }
  const convId = digitsOnly(req.body?.convId);
  const text = String(req.body?.text || '').trim();
  if (!/^\d{10,15}$/.test(convId)) {
    return res.status(400).json({ error: 'A valid customer phone number is required to reply.' });
  }
  if (!text || text.length > 2000) {
    return res.status(400).json({ error: 'Enter a message (up to 2000 characters).' });
  }
  const sent = await sendWhatsAppText(convId, text);
  const wamid = sent?.messages?.[0]?.id || '';
  await recordOutboundMessage({
    wamid,
    convId,
    text,
    via: 'admin_web',
    previewPrefix: 'You: ',
    extraConv: { lastAdminReplyAt: Date.now(), handover: true, unread: 0, botState: null },
  });
  res.json({ ok: true, id: wamid });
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

/* ---- Admin: send a WhatsApp reply directly from the Admin Inbox ---- */
app.post('/api/admin/whatsapp/reply', requireDb, requireAdmin, asyncHandler(async (req, res) => {
  if (!whatsappConfigured) {
    return res.status(503).json({ error: 'WhatsApp Cloud API credentials are not configured.' });
  }
  const convId = digitsOnly(req.body?.convId);
  const text = String(req.body?.text || '').trim();
  if (!/^\d{10,15}$/.test(convId)) {
    return res.status(400).json({ error: 'A valid customer phone number is required to reply.' });
  }
  if (!text || text.length > 2000) {
    return res.status(400).json({ error: 'Enter a message (up to 2000 characters).' });
  }
  const sent = await sendWhatsAppText(convId, text);
  const wamid = sent?.messages?.[0]?.id || '';
  await recordOutboundMessage({
    wamid,
    convId,
    text,
    via: 'admin_web',
    previewPrefix: 'You: ',
    extraConv: { lastAdminReplyAt: Date.now(), handover: true, unread: 0, botState: null },
  });
  res.json({ ok: true, id: wamid });
}));

/* ---------------- Bootstrap (single-request storefront load) ---------------- */
const BOOTSTRAP_TTL_MS = 30_000;
const BOOTSTRAP_COLS = new Set(['settings', 'products', 'posts', 'media']);
let bootstrapCache = null; // { data, at }
const invalidateBootstrap = (col) => { if (!col || BOOTSTRAP_COLS.has(col)) bootstrapCache = null; };
const mapId = (d) => { const { _id, ...rest } = d; return { id: String(_id), ...rest }; };

app.get('/api/bootstrap', requireDb, asyncHandler(async (req, res) => {
  const user = tokenUser(req);
  const now = Date.now();
  if (!bootstrapCache || (now - bootstrapCache.at > BOOTSTRAP_TTL_MS)) {
    const [settingsDocs, productDocs, postDocs, mediaDocs] = await Promise.all([
      db.collection('settings').find({ _id: { $in: ['content', 'site', 'community', 'seeded'] } }).toArray(),
      db.collection('products').find({}).toArray(),
      db.collection('posts').find({}).toArray(),
      db.collection('media').find({}).toArray(),
    ]);
    const settingsById = Object.fromEntries(settingsDocs.map((d) => [String(d._id), mapId(d)]));
    bootstrapCache = {
      at: now,
      data: {
        content: settingsById.content || null,
        site: settingsById.site || null,
        community: settingsById.community || null,
        seeded: settingsById.seeded || null,
        products: productDocs.map(mapId),
        posts: postDocs.map(mapId),
        media: mediaDocs.map(mapId),
      },
    };
  }
  res.json({ user, ...bootstrapCache.data });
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

  // Procurement team can read and update delivery status on orders
  if (u?.role === 'procurement' && c === 'orders' && (req.method === 'GET' || req.method === 'PUT')) {
    return next();
  }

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
  if (customerOwnedCollections.has(c) && u?.role !== 'admin' && u?.role !== 'procurement') {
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
  if (customerOwnedCollections.has(c) && u?.role !== 'admin' && u?.role !== 'procurement' && d.uid !== u?.uid) {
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

  let updateData = data;
  if (u?.role === 'procurement') {
    if (c !== 'orders') return res.status(403).json({ error: 'Not allowed.' });
    const allowedStatuses = new Set(['out_for_delivery', 'delivered', 'cancelled']);
    if (!allowedStatuses.has(data.status)) {
      return res.status(400).json({ error: 'Invalid status update.' });
    }
    updateData = { status: data.status };
  }

  const prevOrder = (c === 'orders' && (u?.role === 'admin' || u?.role === 'procurement'))
    ? await db.collection('orders').findOne({ _id: req.params.id })
    : null;

  if (merge || u?.role === 'procurement') {
    await db.collection(c).updateOne({ _id: req.params.id }, { $set: updateData }, { upsert: u?.role === 'admin' });
  } else {
    await db.collection(c).replaceOne({ _id: req.params.id }, updateData, { upsert: true });
  }
  invalidateBootstrap(c);

  if (prevOrder && whatsappAccessToken && whatsappPhoneNumberId) {
    const statusChanged = data.status && data.status !== prevOrder.status;
    const payChanged = data.payment?.status && data.payment.status !== prevOrder.payment?.status;
    if (statusChanged || payChanged) {
      const ph10 = digitsOnly(prevOrder.phone || prevOrder.uid).slice(-10);
      if (/^[6-9]\d{9}$/.test(ph10)) {
        const toWa = '91' + ph10;
        const STATUS_LABELS = {
          pending_payment: 'Pending Payment',
          paid: 'Paid',
          confirmed: 'Confirmed',
          out_for_delivery: 'Out for Delivery',
          delivered: 'Delivered',
          cancelled: 'Cancelled',
        };
        const nextStatus = data.status || prevOrder.status || 'confirmed';
        const nextPay = data.payment?.status || prevOrder.payment?.status || (nextStatus === 'pending_payment' ? 'pending' : 'paid');
        const payId = data.payment?.paymentId || prevOrder.payment?.paymentId || '';
        const shortId = req.params.id.slice(-6).toUpperCase();
        const msg = [
          `*Order #${shortId} Update*`,
          `*Cut:* ${prevOrder.productName || 'Order'} (${prevOrder.weightKg || ''} kg)`,
          `*Status:* ${STATUS_LABELS[nextStatus] || nextStatus}`,
          `*Payment:* ${nextPay}${payId ? ` (${payId})` : ''}`,
          `*Delivery:* Sunday before 8 AM (${prevOrder.weekend || ''})`,
        ].join('\n');
        sendWhatsAppText(toWa, msg)
          .then((sent) => recordOutboundMessage({ wamid: sent?.messages?.[0]?.id, convId: toWa, text: msg, via: 'status_update' }))
          .catch((e) => console.error('Order status WhatsApp notify failed:', e.message));
      }
    }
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
  invalidateBootstrap(c);
  res.json({ id });
}));

app.delete('/api/db/:collection/:id', asyncHandler(async (req, res) => {
  await db.collection(req.params.collection).deleteOne({ _id: req.params.id });
  invalidateBootstrap(req.params.collection);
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

app.use(express.static(frontendDir, {
  extensions: ['html'],
  dotfiles: 'deny',
  maxAge: '1h',
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
  },
}));
app.get('*', (_req, res) => res.sendFile(path.join(frontendDir, 'index.html')));

// Start listening immediately so the platform health check passes and webhooks get a clear 503
// (which Meta retries) instead of connection errors while MongoDB is still connecting.
const server = app.listen(PORT, () => console.log(`Lets Meat backend running on port ${PORT}`));

async function connectWithRetry() {
  if (!pool) return;
  let delay = 2000;
  for (;;) {
    try {
      await connect();
      console.log('Supabase Postgres connected.');
      return;
    } catch (err) {
      db = undefined;
      console.error(`Supabase connection failed (${err.message}). Retrying in ${delay / 1000}s.`);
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
  server.close(() => pool?.end().finally(() => process.exit(0)));
  setTimeout(() => process.exit(0), 8000).unref();
});
