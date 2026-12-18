/* =========================================================
   LET'S MEAT — site configuration
   ---------------------------------------------------------
   Connects the frontend to the Express.js + MongoDB backend.
   Use "/api" when served by backend/index.js, or
   "http://localhost:4173/api" if serving frontend separately.
   ========================================================= */
window.LM_CONFIG = {
  brand: "Let's Meat",
  tagline: "Nice Meating you",

  // The only account allowed into /admin
  adminEmail: "karthiknandireddy1@gmail.com",

  // Official WhatsApp Business number (country code + number, digits only). Every "Order" button opens this chat.
  whatsappNumber: "918374563339",

  // Express + MongoDB backend API base URL.
  mongo: { apiBase: "/api" },
};
