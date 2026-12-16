/**
 * Let's Meat — WhatsApp OTP login (Firebase Cloud Functions, 2nd gen)
 *
 *   POST /sendOtp   { phone: "919876543210" }            -> sends a 6-digit code on WhatsApp
 *   POST /verifyOtp { phone: "919876543210", code: "123456" } -> { token }  (Firebase custom token)
 *
 * Needs (set once with `firebase functions:secrets:set NAME`):
 *   WA_TOKEN            Permanent access token of your WhatsApp Business (Meta Cloud API) system user
 *   WA_PHONE_NUMBER_ID  The "Phone number ID" from Meta → WhatsApp → API setup
 * And an approved AUTHENTICATION template (default name "login_otp", language "en")
 * with a one-time-password "Copy code" button. Change TEMPLATE / LANG below if yours differ.
 */
const { onRequest } = require("firebase-functions/v2/https");
const { defineSecret } = require("firebase-functions/params");
const admin = require("firebase-admin");
const crypto = require("crypto");

admin.initializeApp();
const db = admin.firestore();
const WA_TOKEN = defineSecret("WA_TOKEN");
const WA_PHONE_NUMBER_ID = defineSecret("WA_PHONE_NUMBER_ID");
const TEMPLATE = "login_otp";
const LANG = "en";
const OPTS = { region: "asia-south1", cors: true, secrets: [WA_TOKEN, WA_PHONE_NUMBER_ID] };

const hash = (phone, code) => crypto.createHash("sha256").update(phone + ":" + code).digest("hex");
const validPhone = (p) => typeof p === "string" && /^91[6-9]\d{9}$/.test(p);
const bad = (res, status, error) => res.status(status).json({ error });

exports.sendOtp = onRequest(OPTS, async (req, res) => {
  if (req.method !== "POST") return bad(res, 405, "POST only");
  const phone = String((req.body || {}).phone || "");
  if (!validPhone(phone)) return bad(res, 400, "Enter a valid Indian mobile number.");

  const ref = db.collection("otps").doc(phone);
  const snap = await ref.get();
  const now = Date.now();
  const prev = snap.exists ? snap.data() : {};
  if (prev.sentAt && now - prev.sentAt < 30 * 1000) return bad(res, 429, "Please wait 30 seconds before asking for another code.");
  const hourCount = prev.windowStart && now - prev.windowStart < 3600 * 1000 ? (prev.hourCount || 0) : 0;
  if (hourCount >= 5) return bad(res, 429, "Too many codes requested. Try again in an hour.");

  const code = String(crypto.randomInt(100000, 1000000));
  const r = await fetch(`https://graph.facebook.com/v20.0/${WA_PHONE_NUMBER_ID.value()}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${WA_TOKEN.value()}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      messaging_product: "whatsapp", to: phone, type: "template",
      template: { name: TEMPLATE, language: { code: LANG }, components: [
        { type: "body", parameters: [{ type: "text", text: code }] },
        { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: code }] }
      ] }
    })
  });
  if (!r.ok) { console.error("WhatsApp send failed", r.status, await r.text()); return bad(res, 502, "Could not send the WhatsApp code. Is this number on WhatsApp?"); }

  await ref.set({ hash: hash(phone, code), sentAt: now, expiresAt: now + 10 * 60 * 1000, attempts: 0,
    windowStart: hourCount ? prev.windowStart : now, hourCount: hourCount + 1 });
  res.json({ ok: true });
});

exports.verifyOtp = onRequest(OPTS, async (req, res) => {
  if (req.method !== "POST") return bad(res, 405, "POST only");
  const phone = String((req.body || {}).phone || ""), code = String((req.body || {}).code || "");
  if (!validPhone(phone) || !/^\d{6}$/.test(code)) return bad(res, 400, "Enter the 6-digit code.");
  const ref = db.collection("otps").doc(phone);
  const snap = await ref.get();
  if (!snap.exists) return bad(res, 400, "Please request a new code.");
  const o = snap.data();
  if (Date.now() > o.expiresAt) return bad(res, 400, "Code expired. Please resend.");
  if ((o.attempts || 0) >= 5) return bad(res, 429, "Too many wrong tries. Please request a new code.");
  if (o.hash !== hash(phone, code)) { await ref.update({ attempts: (o.attempts || 0) + 1 }); return bad(res, 400, "Wrong code. Please try again."); }
  await ref.delete();
  const token = await admin.auth().createCustomToken("wa_" + phone, { phone: "+" + phone });
  res.json({ token });
});
