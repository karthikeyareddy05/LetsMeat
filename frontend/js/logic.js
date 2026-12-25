/* Business rules for Let's Meat */
(function () {
  const DEFAULTS = {
    site: {
      announcement: "Fresh-cut Sunday delivery across Hyderabad communities. Order on WhatsApp — we confirm availability each week.",
      heroEyebrow: "Hyderabad's Sunday mutton ritual",
      heroTitle1: "From the farm.", heroTitle2: "Not the freezer.",
      heroText: "Pre-ordered. Fresh-cut Sunday morning. Delivered to your gated community within hours — never frozen, never stockpiled. A weekly ritual, engineered for Hyderabad.",
      whatsapp: (window.LM_CONFIG && window.LM_CONFIG.whatsappNumber) || "918374563339",
      cutoffDay: 6, cutoffHour: 21,           // Saturday 9 PM
      weights: [0.5, 1, 2, 5, 10],
      slots: ["Sunday 7 – 9 AM", "Sunday 9 – 11 AM", "Sunday 11 AM – 1 PM"],
      ordersOpen: true
    },
    community: {
      enabled: true,
      defaultTargetKg: 30,
      discountMode: "per_kg",      // per_kg | per_order
      discountValue: 100,          // ₹
      maxCreditPerOrder: 0,        // 0 = no cap
      message: "Get your neighbours in. When your community crosses the target this weekend, every buyer gets wallet credit for next Sunday."
    },
    products: [
      { id: "curry", name: "Curry Cut", tagline: "The Sunday classic", desc: "Bone-in mixed cuts, the cornerstone of every Hyderabadi mutton curry.", bestFor: "Slow-cooked curries, salans, Sunday pulao", price: 850, active: true, sort: 1 },
      { id: "biryani", name: "Biryani Cut", tagline: "Cut for the dum", desc: "Larger bone-in pieces, hand-trimmed for slow dum cooking and rich marrow.", bestFor: "Hyderabadi dum biryani, kachi yakhni", price: 880, active: true, sort: 2 },
      { id: "boneless", name: "Boneless", tagline: "Lean & tender", desc: "Carefully deboned leg cuts, uniform pieces, no gristle, no fat caps.", bestFor: "Korma, kebabs, stir-fry, sukka", price: 1050, active: true, sort: 3 },
      { id: "keema", name: "Kheema", tagline: "Stone-ground fresh", desc: "Freshly minced after cutting, never sitting, never machine-aged.", bestFor: "Kheema pav, samosa, kheema matar", price: 920, active: true, sort: 4 }
    ],
    posts: [
      { id: "why-sunday", slug: "why-sunday", title: "Why we only cut on Sunday mornings", excerpt: "Freshness isn't a promise you make. It's a schedule you keep.", body: "Every kilo we deliver is sourced after orders close on Saturday night and cut at dawn on Sunday.\n\nThat's why there's no freezer in our story — we simply never have stock sitting around. You order, we source, we cut, we deliver. Same day.", cover: "assets/butcher.jpg", published: true, createdAt: Date.parse('2026-11-01') },
      { id: "community-buying", slug: "community-buying", title: "How community buying saves your tower money", excerpt: "Hit your weekend target together and everyone gets credit back.", body: "Each gated community gets a weekend target in kilos. Every order from your community counts towards it.\n\nWhen the target is crossed by Saturday 9 PM, every buyer that weekend receives wallet credit, automatically applied to their next Sunday order. Share the link in your WhatsApp group!", cover: "assets/curry.jpg", published: true, createdAt: Date.parse('2026-11-08') }
    ]
  };

  const pad = n => String(n).padStart(2, '0');
  const ymd = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());

  // The Sunday an order placed "now" will be delivered on.
  function cutoffFor(sunday, site) {
    // cutoffDay 6 = Saturday -> one day before Sunday
    const daysBefore = (7 - site.cutoffDay) % 7; // Sat->1
    const cc = new Date(sunday); cc.setDate(sunday.getDate() - daysBefore); cc.setHours(site.cutoffHour, 0, 0, 0);
    return cc;
  }
  function deliverySunday(site, now = new Date()) {
    const s = new Date(now); s.setHours(0, 0, 0, 0);
    s.setDate(s.getDate() + ((7 - s.getDay()) % 7)); // this coming Sunday (today if Sunday)
    if (now >= cutoffFor(s, site)) s.setDate(s.getDate() + 7);
    return s;
  }
  function weekendKey(site, now) { return ymd(deliverySunday(site, now)) }
  function nextCutoff(site, now = new Date()) { return cutoffFor(deliverySunday(site, now), site) }
  function fmtSunday(key) { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' }) }

  // Stable id for a society
  function socKey(name, area, d) {
    const s = (name + '|' + (area || '') + '|' + d).toLowerCase(); let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    return 's' + h.toString(36);
  }

  // Merge built-in list + admin-added + admin overrides
  let SOC_CACHE = null;
  async function societies(force) {
    if (SOC_CACHE && !force) return SOC_CACHE;
    const D = window.LM_DISTRICTS;
    const base = window.LM_SOCIETIES.map(([n, a, d]) => ({ key: socKey(n, a, d), name: n, area: a, district: D[d] }));
    const [custom, overrides] = await Promise.all([Store.list('customSocieties'), Store.list('communityOverrides')]);
    const ov = Object.fromEntries(overrides.map(o => [o.id, o]));
    const all = base.concat(custom.map(c => ({ key: c.id, name: c.name, area: c.area || '', district: c.district || '', custom: true, units: c.units })));
    SOC_CACHE = all.filter(s => !(ov[s.key] && ov[s.key].hidden)).map(s => ({ ...s, ov: ov[s.key] || null }));
    SOC_CACHE.byKey = Object.fromEntries(SOC_CACHE.map(s => [s.key, s]));
    return SOC_CACHE;
  }
  function invalidateSocieties() { SOC_CACHE = null }

  let BOOT_DATA = null;
  const BOOT_CACHE_KEY = 'lm_boot_v1';
  function applyBoot(data, saveCache = true) {
    if (!data) return;
    BOOT_DATA = data;
    CONTENT_CACHE = null;
    if (saveCache) {
      try {
        // Cache text/catalog snapshot (skip large base64 media blobs if >500KB)
        const slim = { ...data, media: (data.media || []).filter(m => String(m.data || '').length < 150000) };
        localStorage.setItem(BOOT_CACHE_KEY, JSON.stringify({ at: Date.now(), data: slim }));
      } catch (e) { }
    }
  }
  function hydrateFromCache() {
    try {
      const raw = JSON.parse(localStorage.getItem(BOOT_CACHE_KEY) || 'null');
      if (raw && raw.data) { applyBoot(raw.data, false); return true; }
    } catch (e) { }
    return false;
  }
  function clearBootCache() { BOOT_DATA = null; CONTENT_CACHE = null; try { localStorage.removeItem(BOOT_CACHE_KEY) } catch (e) { } }

  async function settings() {
    if (BOOT_DATA) {
      return { site: { ...DEFAULTS.site, ...(BOOT_DATA.site || {}) }, community: { ...DEFAULTS.community, ...(BOOT_DATA.community || {}) } };
    }
    const [site, comm] = await Promise.all([Store.get('settings', 'site'), Store.get('settings', 'community')]);
    return { site: { ...DEFAULTS.site, ...(site || {}) }, community: { ...DEFAULTS.community, ...(comm || {}) } };
  }
  async function products(all) {
    let dbProds = BOOT_DATA ? (BOOT_DATA.products || []).slice() : await Store.list('products');
    if (!dbProds.length) return DEFAULTS.products.slice().sort((a, b) => (a.sort || 0) - (b.sort || 0));
    const map = new Map(DEFAULTS.products.map(d => [d.id, { ...d }]));
    const byName = new Map(DEFAULTS.products.map(d => [String(d.name || '').toLowerCase(), d.id]));
    for (const item of dbProds) {
      const key = map.has(item.id) ? item.id : byName.get(String(item.name || '').toLowerCase());
      if (key) {
        const base = map.get(key);
        map.set(key, {
          ...base,
          ...item,
          tagline: item.tagline || base.tagline,
          desc: item.desc || base.desc,
          bestFor: item.bestFor || base.bestFor,
          sort: item.sort ?? base.sort
        });
      } else {
        map.set(item.id, item);
      }
    }
    const p = [...map.values()].sort((a, b) => (a.sort || 0) - (b.sort || 0));
    return all ? p : p.filter(x => x.active !== false);
  }
  async function posts(all) {
    let p = BOOT_DATA ? (BOOT_DATA.posts || []).slice() : await Store.list('posts');
    const seeded = BOOT_DATA ? BOOT_DATA.seeded : await Store.get('settings', 'seeded');
    if (!p.length && !seeded) p = DEFAULTS.posts.slice();
    p.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    return all ? p : p.filter(x => x.published);
  }

  function targetFor(soc, comm) {
    const o = soc && soc.ov || {};
    return {
      enabled: comm.enabled && o.enabled !== false,
      targetKg: Number(o.targetKg) || Number(comm.defaultTargetKg) || 30,
      mode: o.discountMode || comm.discountMode,
      value: Number(o.discountValue ?? comm.discountValue) || 0
    };
  }
  async function progress(socKey_, wk) {
    const p = await Store.get('progress', wk + '_' + socKey_);
    return { kg: p ? Number(p.kg) || 0 : 0, orders: p ? Number(p.orders) || 0 : 0 };
  }
  function creditFor(order, t, comm) {
    let c = t.mode === 'per_order' ? t.value : Math.round(t.value * order.weightKg);
    if (comm.maxCreditPerOrder > 0) c = Math.min(c, comm.maxCreditPerOrder);
    return c;
  }

  // Create order (payment is simulated here — see README for Razorpay)
  async function placeOrder(o) {
    const user = Store.user; if (!user) throw new Error('Please sign in first');
    if (typeof Store.placeOrder === 'function') return Store.placeOrder(o);
    const profile = await Store.get('users', user.uid) || {};
    const wallet = Math.max(0, Number(profile.wallet) || 0);
    const subtotal = Math.round(o.pricePerKg * o.weightKg);
    const walletUsed = Math.min(wallet, subtotal);
    const order = {
      ...o, uid: user.uid, email: user.email, subtotal, walletUsed, total: subtotal - walletUsed,
      status: 'paid', payment: { method: Store.mode === 'demo' ? 'demo' : 'pending-gateway' }, createdAt: Date.now()
    };
    const id = await Store.add('orders', order);
    if (walletUsed > 0) {
      await Store.set('users', user.uid, { wallet: wallet - walletUsed });
      await Store.add('walletTx', { uid: user.uid, amount: -walletUsed, reason: 'Used on order #' + id.slice(-6).toUpperCase(), createdAt: Date.now() });
    }
    await Store.incr('progress', order.weekend + '_' + order.societyKey, 'kg', order.weightKg);
    await Store.incr('progress', order.weekend + '_' + order.societyKey, 'orders', 1);
    return { id, ...order };
  }

  // Admin: close a weekend and credit wallets of communities that hit target
  async function settleWeekend(wk) {
    const { community } = await settings();
    const socs = await societies();
    const orders = (await Store.list('orders')).filter(o => o.weekend === wk && o.status !== 'cancelled' && o.status !== 'pending_payment');
    const bySoc = {};
    orders.forEach(o => { (bySoc[o.societyKey] = bySoc[o.societyKey] || []).push(o) });
    const report = [];
    for (const [k, list] of Object.entries(bySoc)) {
      const soc = socs.byKey[k] || { key: k, name: list[0].societyName };
      const t = targetFor(soc, community);
      const kg = list.reduce((s, o) => s + Number(o.weightKg), 0);
      const hit = t.enabled && kg >= t.targetKg;
      let credited = 0, n = 0;
      if (hit) {
        for (const o of list) {
          if (o.communityCredit) continue;
          const c = creditFor(o, t, community);
          if (c <= 0) continue;
          const u = await Store.get('users', o.uid) || {};
          await Store.set('users', o.uid, { wallet: (Number(u.wallet) || 0) + c });
          await Store.add('walletTx', { uid: o.uid, amount: c, reason: `Community target hit · ${soc.name} · ${fmtSunday(wk)}`, weekend: wk, createdAt: Date.now() });
          await Store.set('orders', o.id, { communityCredit: c });
          credited += c; n++;
        }
      }
      await Store.set('settlements', wk + '_' + k, { weekend: wk, societyKey: k, societyName: soc.name, kg, targetKg: t.targetKg, hit, credited, buyers: list.length, settledAt: Date.now() });
      report.push({ name: soc.name, kg, target: t.targetKg, hit, credited, buyers: n });
    }
    return report;
  }

  // Website content (texts + images) with admin overrides
  let CONTENT_CACHE = null;
  function contentDefaults() { const o = {}; (window.LM_CONTENT_SCHEMA || []).forEach(g => g.fields.forEach(([k, , , v]) => o[k] = v)); return o }
  async function content(force) {
    if (CONTENT_CACHE && !force) return CONTENT_CACHE;
    const [saved, media] = (BOOT_DATA && !force)
      ? [BOOT_DATA.content, BOOT_DATA.media || []]
      : await Promise.all([Store.get('settings', 'content'), Store.list('media')]);
    const m = Object.fromEntries(media.map(x => [x.id, x.data]));
    const c = { ...contentDefaults(), ...(saved || {}) };
    for (const k in c) { if (typeof c[k] === 'string' && c[k].startsWith('media:')) { const id = c[k].slice(6).split('?')[0]; c[k] = m[id] || contentDefaults()[k] } }
    CONTENT_CACHE = c; return c;
  }
  function invalidateContent() { clearBootCache() }

  // Next order window, for display (opens Friday, closes cutoff)
  function orderWindow(site, now = new Date()) {
    const close = nextCutoff(site, now);
    const open = new Date(close); open.setDate(close.getDate() - ((site.cutoffDay - (site.openDay ?? 5) + 7) % 7)); open.setHours(site.openHour ?? 6, 0, 0, 0);
    const sunday = deliverySunday(site, now);
    return { open, close, sunday, isOpen: now >= open && now < close };
  }

  window.LM = {
    DEFAULTS, applyBoot, hydrateFromCache, clearBootCache, content, contentDefaults, invalidateContent, orderWindow, weekendKey, nextCutoff, deliverySunday, fmtSunday, socKey, societies, invalidateSocieties,
    settings, products, posts, targetFor, progress, creditFor, placeOrder, settleWeekend, ymd
  };
})();
