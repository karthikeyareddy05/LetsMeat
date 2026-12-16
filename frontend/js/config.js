/* =========================================================
   LET'S MEAT — site configuration
   ---------------------------------------------------------
   1. DEMO MODE (firebase: null)
      Everything works in the browser right away. Data is saved
      in this browser only (localStorage). Good for previewing.

   2. LIVE MODE
      Create a free Firebase project, turn on Authentication
      (Google + Email/Password) and Firestore, then paste your
      web config below. See README.md for the 10-minute setup.
   ========================================================= */
window.LM_CONFIG = {
  brand: "Let's Meat",
  tagline: "Nice Meating you",

  // The only account allowed into /admin
  adminEmail: "karthiknandireddy1@gmail.com",

  // DEMO MODE ONLY (not used with MongoDB backend)
  demoAdminPasswordHash: "",

  // WhatsApp OTP login (LIVE mode). After deploying /functions, put the base URL here, e.g.
  // "https://asia-south1-YOUR-PROJECT-ID.cloudfunctions.net"
  // Leave "" to use Firebase SMS OTP instead (enable "Phone" sign-in in Firebase).
  whatsappOtp: { endpoint: "" },

  // Paste your Firebase web config here to go live, e.g.
  // firebase: { apiKey:"...", authDomain:"...", projectId:"...", appId:"..." }
  firebase: null,

  // Express + MongoDB backend API base URL.
  // Use "/api" when served by backend/index.js, or "http://localhost:4173/api" if serving frontend separately.
  mongo: { apiBase: "/api" },
};
