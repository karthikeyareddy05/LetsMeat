# Let's Meat — *Nice Meating you*

Fresh Sunday mutton for Hyderabad gated communities. Plain HTML/CSS/JS, so there's nothing to build or install.

## What's inside

| Page | URL |
|---|---|
| Home (hero, countdown, cuts, freshness, community buying, testimonials, journal) | `/` |
| Order (cut, weight, community, slot, wallet, community progress) | `/#/order` |
| Customer sign-in (Google) | `/#/login` |
| My account (profile + society, orders, wallet, community progress) | `/#/account` |
| Bring Let's Meat to your community (onboarding form) | `/#/community` |
| Journal / blog | `/#/blog` |
| **Admin** | `/admin` |

**Admin panel:** dashboard & procurement sheet, orders (status, bulk update, CSV), community buying (target kg, ₹ reward per kg or per order, per-community overrides, *Settle weekend*), cuts & prices, weights & slots, societies (4,230 from the RERA sheet; add / hide / CSV import), community requests, customers & wallet adjustments, blog, site text & cutoff, and admin password.

## Community buying: how it works
1. Each community has a weekend target (default 30 kg, editable in Admin → Community buying, also per community).
2. Every paid order adds its kg to that community's progress bar, which customers see on the order page, their account and the home page, with a WhatsApp share button.
3. After the Saturday cutoff, the admin clicks **Settle & credit wallets**. If the community reached its target, every buyer that weekend gets ₹X per kg (or a flat ₹X per order) as wallet credit. Running it twice never double-credits.
4. Wallet credit is deducted automatically from the customer's next order.

## Admin login
- Email: **karthiknandireddy1@gmail.com**
- Demo-mode starting password: sent to you separately. Change it in Admin → Password.

## Going live (about 10 minutes, free)
Right now the site runs in **demo mode**, which means data is stored in each visitor's browser. To share data between all users and use real Google sign-in:

1. Go to <https://console.firebase.google.com> → **Add project**.
2. **Build → Authentication → Sign-in method**: enable **Google** and **Email/Password**.
3. **Authentication → Users → Add user**: `karthiknandireddy1@gmail.com` with a strong password (this becomes your admin password).
4. **Build → Firestore Database → Create database** (production mode, region `asia-south1`).
5. **Firestore → Rules**: paste the contents of `firestore.rules` → Publish.
6. **Project settings → Your apps → Web (</>)**: register the app and copy the `firebaseConfig` object.
7. Paste it into `js/config.js` → `firebase: { ... }`.
8. **Authentication → Settings → Authorized domains**: add your website domain.
9. Upload the folder to any static host (Netlify drop, Vercel, Firebase Hosting, GitHub Pages, cPanel…).
10. Sign in at `/admin`, review prices and settings, and press **Save** once on each settings page to store the defaults.

## Payments
Checkout is currently a **demo payment** (orders are marked `paid`). To take real money, add Razorpay. It needs a small server piece (for example a Firebase Cloud Function) that creates the Razorpay order and verifies the payment signature before the order is saved. The hook is `LM.placeOrder()` in `js/logic.js`.


## Update — 17 Nov 2026 (round 2)

### How to update your live site (lets-meat-app-2026.web.app)
1. Copy the new files over your existing project folder, **except `js/config.js`**. Keep your own copy because it holds your Firebase keys; your old config works as-is.
2. Copy the new `firestore.rules` and publish it (Firebase console → Firestore → Rules, or `firebase deploy --only firestore:rules`). It adds the `media` collection, which holds admin-uploaded photos.
3. Deploy hosting as you did before (`firebase deploy --only hosting`).
4. Admin → Site settings: set your real **Business WhatsApp number** (91 + 10 digits).

### What changed
- **Order window card:** a single card with a Mon–Sun week strip that shows when orders open (Friday) and close (Saturday 9 PM), with real dates and a live "Orders are open now" badge. Procurement and delivery boxes removed. Admin → Site settings sets the open/close day and hour.
- **Community delivery:** the apartment illustration is removed.
- **Login is now WhatsApp number + OTP** (pottel.in-style): number → 6-digit code → pick your community and flat → order. Google sign-in is still offered underneath. Returning customers go straight to ordering.
- **Admin → Website content:** every text and photo on the customer site (hero, order window, cuts heading, freshness, delivery, community buying, testimonials, journal, final banner, footer, sign-in screen, onboarding page) can be edited, and photos uploaded, with no code. Cut photos are under Cuts & prices.
- **"Order on WhatsApp" button** with the WhatsApp logo at the top right on every page (also in the hero, final banner and footer). It opens a chat with your number and a pre-filled message (editable in Website content).

### Turning on real WhatsApp OTP
Until this is done, live mode falls back to **Firebase SMS OTP**. To enable SMS OTP: Firebase console → Authentication → Sign-in method → **Phone** → Enable. This needs the Blaze (pay-as-you-go) plan, and SMS is charged per message.

For codes delivered **on WhatsApp**:
1. Set up the WhatsApp Business Platform (Meta Cloud API) or a BSP (Interakt, AiSensy, Gupshup) and get your business number approved.
2. In Meta WhatsApp Manager, create an **Authentication** message template named `login_otp` (language English) with a "Copy code" button, and get it approved.
3. Upgrade Firebase to the Blaze plan. Then, in the project folder:
   ```
   cp firebase.json.example firebase.json      # or add the "functions" block to your existing firebase.json
   cd functions && npm install && cd ..
   firebase functions:secrets:set WA_TOKEN            # permanent token of your Meta system user
   firebase functions:secrets:set WA_PHONE_NUMBER_ID  # from Meta → WhatsApp → API setup
   firebase deploy --only functions
   ```
4. Google Cloud console → IAM: give the functions' service account the role **Service Account Token Creator** (needed to sign customers in).
5. In `js/config.js` set `whatsappOtp: { endpoint: "https://asia-south1-YOUR-PROJECT-ID.cloudfunctions.net" }` and redeploy hosting.

The function limits each number to one code per 30 seconds and 5 per hour; codes expire after 10 minutes, and only 5 wrong tries are allowed.

## Project structure (Frontend & Backend)
```
frontend/
  index.html            single-page app
  admin/index.html      /admin shortcut
  css/style.css         all styles
  js/config.js          brand, admin email, MongoDB API base, Firebase keys
  js/content.js         list of every editable website text & image (defaults)
  js/societies.js       4,230 Hyderabad societies (Hyderabad, Ranga Reddy, Sangareddy, Medchal-Malkajgiri)
  js/store.js           data layer (MongoDB/Express API, Firebase, or browser demo)
  js/logic.js           weekends, cutoff, community targets, wallet, settlement
  js/app.js             public pages
  js/admin.js           admin panel
  assets/               photos

backend/
  index.js              Express.js API server + MongoDB client + static frontend host
  package.json          backend dependencies (express, mongodb, jsonwebtoken, cookie-parser, dotenv)
  .env.example          environment variables template

data/                   raw RERA society source files
firestore.rules         legacy Firebase database security rules
functions/              legacy WhatsApp OTP Cloud Function (sendOtp / verifyOtp)
firebase.json.example   legacy Firebase hosting + functions config
```

## Running with MongoDB & Express.js
1. Copy `backend/.env.example` to `backend/.env` and set `MONGODB_URI`, `JWT_SECRET`, and `ADMIN_PASSWORD_HASH`.
2. Install backend dependencies:
   ```bash
   npm run install:backend
   ```
3. Start the Express server (serves both `/api/*` and `frontend/`):
   ```bash
   npm start
   ```
   Or for development with auto-reload:
   ```bash
   npm run dev
   ```
4. Open `http://localhost:4173`. If you serve `frontend/` on a separate port (e.g. `http://localhost:5500`), set `mongo.apiBase` in `frontend/js/config.js` to `"http://localhost:4173/api"` and add your frontend origin to `FRONTEND_ORIGIN` in `backend/.env`.
