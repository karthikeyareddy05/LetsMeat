/* Let's Meat — public site */
(function(){
  const CFG = window.LM_CONFIG;
  const $ = (s,el=document)=>el.querySelector(s);
  const $$ = (s,el=document)=>[...el.querySelectorAll(s)];
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const safeUrl = u => { const s=String(u||'').trim(); return (/^(https?:\/\/|data:image\/[a-z0-9.+-]+;base64,|(\.?\/)?assets\/)/i.test(s)) ? s : ''; };
  const rs = n => '₹' + Math.round(Number(n)||0).toLocaleString('en-IN');
  const kg = n => { n=Number(n)||0; return n<1 ? (n*1000)+' g' : (Math.round(n*10)/10)+' kg' };
  const app = () => $('#app');
  let timers = [];
  const clearTimers = () => { timers.forEach(clearInterval); timers=[] };

  function toast(msg){ const t=$('#toast'); t.textContent=msg; t.classList.add('show'); clearTimeout(t._h); t._h=setTimeout(()=>t.classList.remove('show'),2600) }

  function modal(html, wide){
    return new Promise(resolve=>{
      const bg=document.createElement('div'); bg.className='modal-bg';
      bg.innerHTML=`<div class="modal ${wide?'wide':''}">${html}</div>`;
      document.body.appendChild(bg);
      const close=v=>{ bg.remove(); resolve(v) };
      bg.addEventListener('click',e=>{ if(e.target===bg) close(null) });
      bg._close=close; resolve.bg=bg;
      setTimeout(()=>{ const f=bg.querySelector('input'); f&&f.focus() },50);
      bg.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>close(null));
      bg._resolve=close;
      modal.last=bg;
    });
  }

  /* Demo Google account picker (only used without Firebase) */
  function demoGooglePicker(){
    const p = modal(`
      <div style="text-align:center">${gLogo(28)}<h3 class="mt1">Sign in with Google</h3>
      <p class="muted small mt0">Demo mode — enter any name and Gmail. Connect Firebase for real Google sign-in.</p></div>
      <form id="gp" class="mt2"><div class="fg"><label class="l">Full name</label><input class="inp" name="name" required placeholder="Anjali Reddy"></div>
      <div class="fg"><label class="l">Google email</label><input class="inp" name="email" type="email" required placeholder="you@gmail.com"></div>
      <button class="btn btn-dark btn-block">Continue</button></form>`);
    const bg = modal.last;
    $('#gp',bg).onsubmit = e => { e.preventDefault(); const f=new FormData(e.target); bg._resolve({name:f.get('name').trim(), email:f.get('email').trim()}) };
    return p;
  }
  function ask(msg, ok='Confirm'){
    const p=modal(`<p style="font-size:17px;margin-top:0">${esc(msg)}</p><div class="flex mt2"><button class="btn btn-dark" id="askok">${esc(ok)}</button><button class="btn btn-line" id="askno">Cancel</button></div>`);
    const bg=modal.last; $('#askok',bg).onclick=()=>bg._resolve(true); $('#askno',bg).onclick=()=>bg._resolve(false);
    return p.then(v=>!!v);
  }
  function askFields(title, fields){
    const p=modal(`<h3>${esc(title)}</h3><form id="askf" class="mt2">${fields.map(f=>`<div class="fg"><label class="l">${esc(f.label)}</label><input class="inp" name="${f.name}" type="${f.type||'text'}" value="${esc(f.value||'')}" ${f.required?'required':''}></div>`).join('')}<div class="flex"><button class="btn btn-dark">Save</button><button type="button" class="btn btn-line" id="askno">Cancel</button></div></form>`);
    const bg=modal.last; $('#askno',bg).onclick=()=>bg._resolve(null);
    $('#askf',bg).onsubmit=e=>{ e.preventDefault(); bg._resolve(Object.fromEntries(new FormData(e.target))) };
    return p;
  }
  window.LM_UI = { demoGooglePicker, toast, modal, esc, rs, kg, ask, askFields };

  const gLogo = (s=18)=>`<svg width="${s}" height="${s}" viewBox="0 0 48 48" style="display:inline-block"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>`;

  /* ---------- shared chrome ---------- */
  let C = {};      // website content (admin-editable), loaded on every route
  let SITE = {};   // site settings
  const waIcon = (s=18)=>`<svg width="${s}" height="${s}" viewBox="0 0 48 48" aria-hidden="true" style="flex:none"><circle cx="24" cy="24" r="22" fill="#25D366" stroke="#fff" stroke-width="2.5"/><path fill="#fff" d="M24 10.5c-7.45 0-13.5 6.02-13.5 13.44 0 2.38.63 4.7 1.82 6.74L10.5 37.5l7.02-1.84a13.55 13.55 0 0 0 6.48 1.65c7.45 0 13.5-6.02 13.5-13.44 0-7.42-6.05-13.37-13.5-13.37Zm0 24.53c-2.02 0-4-.54-5.73-1.57l-.41-.24-4.16 1.09 1.11-4.05-.27-.42a11.08 11.08 0 0 1-1.7-5.9c0-6.15 5.01-11.15 11.16-11.15 6.16 0 11.17 5 11.17 11.15 0 6.14-5.01 11.09-11.17 11.09Zm6.12-8.32c-.34-.17-1.99-.98-2.3-1.09-.31-.11-.53-.17-.75.17-.22.34-.86 1.09-1.06 1.31-.2.22-.39.25-.73.08-.34-.17-1.42-.52-2.71-1.67-1-.89-1.68-1.99-1.88-2.33-.2-.34-.02-.52.15-.69.15-.15.34-.39.5-.59.17-.2.22-.34.34-.56.11-.22.06-.42-.03-.59-.08-.17-.75-1.81-1.03-2.48-.27-.65-.55-.56-.75-.57h-.64c-.22 0-.59.08-.9.42-.31.34-1.17 1.14-1.17 2.79 0 1.65 1.2 3.24 1.37 3.46.17.22 2.36 3.6 5.72 5.05.8.35 1.42.55 1.91.71.8.25 1.53.22 2.11.13.64-.1 1.99-.81 2.27-1.6.28-.78.28-1.45.2-1.6-.08-.14-.31-.22-.64-.39Z"/></svg>`;
  // Single source of truth for every ordering button: the official WhatsApp Business number from js/config.js.
  const WA_GENERAL = "Hi Let's Meat! I visited your website and would like to place an order.";
  const waNumber = () => String(CFG.whatsappNumber || '918374563339').replace(/\D/g,'');
  const waLink = (text) => `https://wa.me/${waNumber()}?text=${encodeURIComponent(text == null ? (C.whatsappPrefill || WA_GENERAL) : text)}`;
  const waProductMsg = p => `Hi Let's Meat! I visited your website and would like to order ${p.name}.`;
  const waBtn = (label, {cls='btn btn-wa', icon=18, text}={}) => `<a class="${cls}" target="_blank" rel="noopener" href="${waLink(text)}">${waIcon(icon)}<span>${esc(label)}</span></a>`;
  window.LM_waIcon = waIcon;

  function nav(onDark){
    const u=Store.user, admin=Store.isAdmin();
    return `<header class="nav ${onDark?'on-dark':''}"><div class="wrap">
      <a class="brand" href="#/"><img class="logo" src="assets/logo.png" alt="${esc(CFG.brand)}"></a>
      <nav class="nav-links" id="navlinks">
        <a href="#/">Home</a><a href="#/#how">How it works</a><a href="#/#cuts">Cuts</a><a href="#/#fresh">Freshness</a><a href="#/communities">Communities</a>
      </nav>
      <div class="nav-right">
        ${admin ? `<a class="chip" href="#/admin"><span class="av">A</span>Admin</a>` : ''}
        <button class="burger" aria-label="Menu" onclick="document.getElementById('navlinks').classList.toggle('open')">☰</button>
      </div></div></header>`;
  }
  function footer(site){
    return `<footer><div class="wrap"><div class="foot-grid">
      <div><a class="brand" href="#/"><img class="logo" src="assets/logo.png" alt="${esc(CFG.brand)}"><span><b>${esc(CFG.brand)}</b><small>${esc(CFG.tagline)}</small></span></a>
        <p class="tag">${esc(C.footTag)}</p>
        <p class="small" style="max-width:420px;color:#B9AC9A">${esc(C.footText)}</p>
        ${waBtn(C.navWhatsappLabel || 'Order on WhatsApp', {cls:'btn btn-wa btn-sm mt1', icon:16})}</div>
      <div><h4>Explore</h4><ul><li><a href="#/#how">How it works</a></li><li><a href="#/#cuts">Curated cuts</a></li><li><a href="#/#fresh">Freshness story</a></li><li><a target="_blank" rel="noopener" href="${waLink()}">Order on WhatsApp</a></li><li><a href="#/community">Onboard your community</a></li></ul></div>
      <div><h4>Serving (Only IT Corridors)</h4><ul>${String(C.footAreas||'').split('\n').filter(x=>x.trim()).map(x=>`<li>${esc(x)}</li>`).join('')}</ul></div>
      </div><div class="fine"><span>© ${new Date().getFullYear()} ${esc(CFG.brand)} · ${esc(CFG.tagline)}.</span></div></div></footer>`;
  }
  function demoBar(){ return Store.mode==='demo' ? `<div class="demo-bar"><b>Demo mode</b> — data is saved in this browser only. Add your Firebase keys in <code>js/config.js</code> to go live.</div>` : '' }
  function shell(inner, site, opts={}){
    return demoBar() + nav(opts.dark) + inner + footer(site)
      + `<a class="wa-float" target="_blank" rel="noopener" href="${waLink()}" aria-label="Order on WhatsApp" title="Order on WhatsApp">${waIcon(44)}</a>`;
  }

  function countdownHTML(id, cls='countdown'){
    return `<div class="${cls}" id="${id}"><div><b>00</b><span>Days</span></div><div><b>00</b><span>Hours</span></div><div><b>00</b><span>Mins</span></div><div><b>00</b><span>Secs</span></div></div>`;
  }
  function startCountdown(site){
    const tick=()=>{
      const end=LM.nextCutoff(site).getTime(); let s=Math.max(0,Math.floor((end-Date.now())/1000));
      const v=[Math.floor(s/86400),Math.floor(s%86400/3600),Math.floor(s%3600/60),s%60].map(n=>String(n).padStart(2,'0'));
      $$('.countdown,.mini-count').forEach(el=>{ $$('b',el).forEach((b,i)=>b.textContent=v[i]) });
    };
    tick(); timers.push(setInterval(tick,1000));
  }

  /* ---------- community progress card ---------- */
  async function progressCard(socKey, opts={}){
    const [{community, site}, socs] = await Promise.all([LM.settings(), LM.societies()]);
    const soc = socs.byKey[socKey]; if(!soc) return '';
    const t = LM.targetFor(soc, community);
    if(!t.enabled) return '';
    const wk = LM.weekendKey(site);
    const p = await LM.progress(socKey, wk);
    const pct = Math.min(100, Math.round(p.kg / t.targetKg * 100));
    const left = Math.max(0, t.targetKg - p.kg);
    const reward = t.mode==='per_order' ? `${rs(t.value)} credit per order` : `${rs(t.value)} credit per kg`;
    const url = location.origin + location.pathname + '#/order?c=' + socKey;
    const wa = 'https://wa.me/?text=' + encodeURIComponent(`Let's hit our ${t.targetKg} kg Let's Meat target this Sunday at ${soc.name}! Only ${kg(left)} to go — everyone gets ${reward}. Order here: ${url}`);
    return `<div class="cb ${opts.light?'cb-light':''}">
      <p class="eyebrow" style="margin-bottom:8px">Community buying · ${esc(LM.fmtSunday(wk))}</p>
      <h3>${esc(soc.name)}</h3>
      <div class="row"><span class="serif" style="font-size:30px">${kg(p.kg)} <small style="font-size:16px">/ ${t.targetKg} kg</small></span><small>${p.orders} order${p.orders===1?'':'s'}</small></div>
      <div class="bar"><i style="width:${pct}%"></i></div>
      ${pct>=100 ? `<p class="hit mt0 mb0">🎉 Target reached! Everyone who ordered this weekend gets ${reward} in their wallet.</p>`
                 : `<small>Only <b>${kg(left)}</b> more and every buyer in your community gets <b>${reward}</b> for next Sunday.</small>`}
      ${opts.share!==false ? `<div class="share"><a class="btn btn-gold btn-sm" target="_blank" rel="noopener" href="${wa}">Share in WhatsApp group</a><button class="btn btn-sm ${opts.light?'btn-line':'btn-ghost'}" data-copy="${esc(url)}">Copy link</button></div>`:''}
    </div>`;
  }
  document.addEventListener('click', e=>{ const b=e.target.closest('[data-copy]'); if(b){ navigator.clipboard && navigator.clipboard.writeText(b.dataset.copy); toast('Link copied') } });

  /* ---------- society picker ---------- */
  async function mountPicker(el, {value, onPick, placeholder='Search your apartment / villa community…', dark=false}){
    const socs = await LM.societies();
    const sel = value && socs.byKey[value];
    el.classList.add('picker');
    el.innerHTML = `<input class="inp" autocomplete="off" placeholder="${esc(placeholder)}" value="${sel?esc(sel.name+(sel.area?' · '+sel.area:'')):''}"><div class="list hide"></div>`;
    const inp=$('input',el), list=$('.list',el); let act=-1, items=[];
    const norm=s=>s.toLowerCase().replace(/[^a-z0-9]/g,'');
    const render=()=>{
      const q=inp.value.trim().toLowerCase(), nq=norm(q), words=q.split(/\s+/).filter(Boolean);
      items = !q ? socs.slice(0,40) : socs.filter(s=>{ const h=(s.name+' '+s.area+' '+s.district).toLowerCase(); return words.every(w=>h.includes(w)) || norm(s.name).includes(nq) });
      const total=items.length; items=items.slice(0,60);
      list.innerHTML = `<div class="count">${total.toLocaleString('en-IN')} of ${socs.length.toLocaleString('en-IN')} communities${total>60?' · keep typing to narrow':''}</div>` +
        (items.length ? items.map((s,i)=>`<div class="it ${i===act?'act':''}" data-i="${i}"><b>${esc(s.name)}</b><small>${esc([s.area,s.district].filter(Boolean).join(' · '))}</small></div>`).join('')
                      : `<div class="empty">No match. Try another spelling, or <a href="#/community">ask us to add your community</a>.</div>`);
      list.classList.remove('hide');
    };
    const pick=i=>{ const s=items[i]; if(!s) return; inp.value=s.name+(s.area?' · '+s.area:''); list.classList.add('hide'); onPick&&onPick(s) };
    inp.addEventListener('focus',()=>{ inp.select(); act=-1; render() });
    inp.addEventListener('input',()=>{ act=-1; render() });
    inp.addEventListener('keydown',e=>{
      if(e.key==='ArrowDown'){ act=Math.min(items.length-1,act+1); render(); e.preventDefault() }
      else if(e.key==='ArrowUp'){ act=Math.max(0,act-1); render(); e.preventDefault() }
      else if(e.key==='Enter'){ e.preventDefault(); pick(act<0?0:act) }
      else if(e.key==='Escape') list.classList.add('hide');
    });
    list.addEventListener('mousedown',e=>{ const it=e.target.closest('.it'); if(it){ e.preventDefault(); pick(+it.dataset.i) } });
    inp.addEventListener('blur',()=>setTimeout(()=>list.classList.add('hide'),150));
  }

  window.LM_mountPicker = mountPicker;

  /* ================= PAGES ================= */
  // Informational only: ordering is run manually over WhatsApp, so no open/close times are shown or enforced here.
  function windowCard(site){
    const d = new Date(); d.setHours(0,0,0,0); d.setDate(d.getDate() + ((7 - d.getDay()) % 7 || 7));
    const fmtD = x => x.toLocaleDateString('en-IN',{weekday:'long', day:'numeric', month:'short'});
    return `<div class="window" id="orderWindow">
      <div class="win-grid" style="grid-template-columns:1fr">
        <div class="win-item"><p class="eyebrow m mb0">Next delivery day</p><h3>${fmtD(d)}</h3><p class="muted">Delivered to your apartment community on Sunday morning.</p></div>
      </div>
    </div>`;
  }

  function cutsGrid(prods, u){
    return `<div class="cuts">${prods.map(p=>`
      <div class="cut">${safeUrl(p.image)?`<div class="cut-img" style="background-image:url('${esc(safeUrl(p.image))}')"></div>`:''}<div class="tag"><span>${esc(C.cutsTag)}</span></div>
        <h3>${esc(p.name)}</h3><div class="sub">${esc(p.tagline)}</div><p>${esc(p.desc)}</p>
        <div class="best"><b>Best for:</b> ${esc(p.bestFor)}</div>
        <div class="foot"><div class="price">${rs(p.price)}<small>PER KG</small></div></div></div>`).join('')}</div>`;
  }

  async function pageUserHome(u, profile, site, prods){
    const prof = profile || {};
    const first = (prof.name || u.name || '').trim().split(' ')[0];
    const wallet = Math.max(0, Number(prof.wallet)||0);
    const [orders, progHtml] = await Promise.all([
      Store.where('orders', 'uid', u.uid).then(a=>a.sort((x,y)=>(y.createdAt||0)-(x.createdAt||0))).catch(()=>[]),
      prof.societyKey ? progressCard(prof.societyKey) : Promise.resolve('')
    ]);
    app().innerHTML = shell(`
    <section class="page-head" style="padding-bottom:32px"><div class="wrap">
      <div class="split" style="align-items:flex-end">
        <div>
          <p class="eyebrow m">Welcome back${first?', '+esc(first):''}</p>
          <h1 style="font-size:clamp(34px,4.8vw,52px);margin-bottom:6px">Ready for <span class="it maroon">Sunday</span>?</h1>
          <p class="muted" style="margin:0">${prof.societyName?`${esc(prof.societyName)}${prof.flat?' · '+esc(prof.flat):''}`:'Complete your community & flat details in Account to start ordering.'}</p>
        </div>
        <div class="flex" style="align-items:center">
          <div class="box" style="padding:10px 16px"><span class="small muted">Wallet</span> <b class="serif" style="font-size:20px;margin-left:6px">${rs(wallet)}</b></div>
          <a class="btn btn-gold" href="#/order">Order for Sunday →</a>
          <a class="btn btn-line" href="#/account">My orders</a>
        </div>
      </div>
    </div></section>

    <section style="padding-top:16px"><div class="wrap two" style="align-items:start">
      ${windowCard(site)}
      <div>${progHtml || `<div class="cb"><p class="eyebrow">Community buying</p><h3>Pick your gated community</h3><p class="small muted">Add your apartment or villa in your account to track this weekend's community target and earn wallet credit.</p><a class="btn btn-gold btn-sm mt2" href="#/account">Set community →</a></div>`}</div>
    </div></section>

    <section id="cuts" style="padding-top:16px"><div class="wrap">
      <div class="split"><div><p class="eyebrow m">${esc(C.cutsEyebrow)}</p><h2>${esc(C.cutsTitle)} <span class="it maroon">${esc(C.cutsTitleItalic)}</span>.</h2></div>
        <p class="muted small" style="max-width:360px">${esc(C.cutsText)}</p></div>
      ${cutsGrid(prods, u)}
      <p class="weights-note">Available in ${site.weights.map(kg).join(' · ')}</p>
    </div></section>

    ${orders.length ? `<section style="padding-top:0"><div class="wrap">
      <div class="split"><div><p class="eyebrow m">Recent orders</p><h2 style="font-size:clamp(26px,3.2vw,36px)">Your Sunday <span class="it maroon">history</span></h2></div><a class="btn btn-line btn-sm" href="#/account">View all (${orders.length})</a></div>
      <div class="box mt2">${orders.slice(0,3).map(o=>`<div style="display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:12px 0;border-bottom:1px solid var(--line)">
        <div><b>${esc(o.productName)}</b> · ${kg(o.weightKg)} <span class="muted small">· ${esc(LM.fmtSunday(o.weekend))}</span></div>
        <div><span class="st st-${esc(o.status||'paid')}">${esc(o.status||'paid')}</span> <b style="margin-left:10px">${rs(o.total)}</b></div>
      </div>`).join('')}</div>
    </div></section>` : ''}`, site);
    startCountdown(site);
  }

  async function pageHome(){
    const [{site, community}, prods] = await Promise.all([LM.settings(), LM.products()]);
    const u=Store.user; const profile = null; // storefront only: customers do not sign in on the website
    const reward = community.discountMode==='per_order' ? `${rs(community.discountValue)} per order` : `${rs(community.discountValue)} per kg`;
    const cutoffTxt = site.cutoffHour>12?site.cutoffHour-12+' PM':site.cutoffHour+' AM';
    const metaR = esc(C.heroMetaRight).replace(/^([^·]+)·/,'<span class="g">$1</span>·');
    app().innerHTML = shell(`
    <section class="hero" style="--hero-img:url('${esc(safeUrl(C.heroImage)||'assets/hero-mutton.jpg')}')"><div class="wrap">
      <div class="hero-grid">
        <div class="hero-left">
          <h1>${esc(C.heroTitle1)}<br><span class="it gold">${esc(C.heroTitle2)}</span></h1>
          <p class="lead">${esc(C.heroText)}</p>
          <div class="hero-cta">${waBtn(C.heroCta2 || 'Order on WhatsApp', {cls:'btn btn-wa btn-lg', icon:18})}<a class="btn btn-ghost" href="#/#cuts">See cuts &amp; prices</a></div>
          ${windowCard(site)}
        </div>
        <div class="hero-poster"><img src="assets/hero-poster.jpg" alt="Let's Make This Sunday A Meat Sunday"></div>
      </div>
      <div class="hero-meta"><span>${metaR}</span></div>
    </div></section>

    <section id="cuts" style="padding-top:40px"><div class="wrap">
      <div class="split"><div><p class="eyebrow m">${esc(C.cutsEyebrow)}</p><h2>${esc(C.cutsTitle)} <span class="it maroon">${esc(C.cutsTitleItalic)}</span>.</h2></div>
        <p class="muted small" style="max-width:360px">${esc(C.cutsText)}</p></div>
      ${cutsGrid(prods, u)}
      <p class="weights-note">Available in ${site.weights.map(kg).join(' · ')}</p>
    </div></section>

    <section class="dark" id="fresh"><div class="wrap two">
      <div class="photo"><img src="${esc(safeUrl(C.freshImage)||'assets/butcher.jpg')}" alt="" loading="lazy"><div class="cap"><span class="eyebrow" style="display:block;margin-bottom:6px">${esc(C.freshCaptionLabel)}</span>${esc(C.freshCaption)}</div></div>
      <div><p class="eyebrow">${esc(C.freshEyebrow)}</p><h2>${esc(C.freshTitle1)} <span class="it gold">${esc(C.freshTitleItalic)}</span> ${esc(C.freshTitle2)}</h2>
        <p class="lead mt2">${esc(C.freshText)}</p>
        <ul class="promises">${[1,2,3,4].map(i=>`<li><div><b>${esc(C['fresh'+i+'t'])}</b><span>${esc(C['fresh'+i+'d'])}</span></div></li>`).join('')}</ul></div>
    </div></section>

    <section><div class="wrap">
      <div class="deliver">
        <div><p class="eyebrow m">${esc(C.delEyebrow)}</p><h2>${esc(C.delTitle1)} <span class="it maroon">${esc(C.delTitleItalic)}</span> ${esc(C.delTitle2)}</h2></div>
        <div><p class="muted" style="font-size:18px">${esc(C.delText)}</p>
          <div class="stats"><div><b>${esc((!C.delStat1 || C.delStat1==='100+') ? '300+' : C.delStat1)}</b><span>${esc(C.delStat1l)}</span></div><div><b>${esc(C.delStat2 || '4,200+')}</b><span>${esc(C.delStat2l)}</span></div><div><b>${esc(C.delStat3)}</b><span>${esc(C.delStat3l)}</span></div></div>
          <p class="quote">${esc(C.delQuote)}</p></div>
      </div></div></section>

    <section class="dark"><div class="wrap">
      <p class="eyebrow">${esc(C.tEyebrow)}</p><h2>${esc(C.tTitle1)}<br><span class="it gold">${esc(C.tTitleItalic)}</span> ${esc(C.tTitle2)}</h2>
      <div class="tests">${[1,2,3].map(i=>{const nm=String(C['t'+i+'n']||'');const init=esc(nm.trim().charAt(0).toUpperCase()||'L');return `<div class="test"><div class="test-top"><span class="q">“</span><span class="stars" aria-label="5 out of 5 stars">★★★★★</span></div><p>${esc(C['t'+i+'q'])}</p><div class="test-author"><span class="tav">${init}</span><div><b>${esc(nm)}</b><small>${esc(C['t'+i+'p'])}</small></div></div></div>`;}).join('')}</div></div></section>

    <section class="final" style="--final-img:url('${esc(safeUrl(C.finalImage)||'assets/curry.jpg')}')"><div class="wrap">
      <p class="eyebrow">${esc(C.finalEyebrow)}</p><h2>${esc(C.finalTitle1)}<br><span class="it gold">${esc(C.finalTitle2)}</span></h2>
      <p class="lead" style="margin:18px auto 0">${esc(C.finalText)}</p>
      <div class="hero-cta">${waBtn(C.heroCta2 || 'Order on WhatsApp', {cls:'btn btn-wa btn-lg', icon:18})}<a class="btn btn-ghost" href="#/community">${esc(C.finalCta2)}</a></div>
    </div></section>`, site, {announce:true, dark:true});
    if (profile && profile.societyKey){ $('#homeProgress').innerHTML = await progressCard(profile.societyKey) }
    const h = location.hash.split('#')[2]; if (h) setTimeout(()=>{ const el=document.getElementById(h); el && el.scrollIntoView() },50);
  }

  async function pageCommunities(){
    const {site}=await LM.settings();
    const dists = window.LM_DISTRICTS || ['Hyderabad', 'Ranga Reddy', 'Sangareddy', 'Medchal-Malkajgiri'];
    const all = (window.LM_SOCIETIES || []).map(([name, area, dIdx]) => ({
      name: String(name || '').trim(),
      area: String(area || '').trim(),
      district: dists[dIdx] || 'Hyderabad',
    })).filter((s) => s.name);
    const renderCards = (list) => list.length
      ? list.map((s) => `<div class="comm-card"><b>${esc(s.name)}</b><span>${esc(s.area ? `${s.area} · ${s.district}` : s.district)}</span></div>`).join('')
      : '<p class="muted">No matching communities found. Try another name or area.</p>';
    app().innerHTML = shell(`
    <section class="dark page-head" style="padding:52px 0 48px"><div class="wrap">
      <p class="eyebrow">Delivering across Hyderabad</p>
      <h1>Communities we <span class="it gold">serve</span>.</h1>
      <p class="lead mt1">Search our 4,200+ curated apartment &amp; villa communities.</p>
      <div class="comm-search-wrap mt2">
        <input class="comm-search" id="commSearch" type="search" placeholder="Search community name, area, or district (e.g. Aparna, My Home, Kokapet)…" autocomplete="off">
      </div>
    </div></section>
    <section style="padding:40px 0 64px"><div class="wrap">
      <div class="comm-bar"><span class="muted small" id="commCount">Showing 4,200+ communities</span><a class="link" href="#/community">Can't find yours? Onboard your community →</a></div>
      <div class="comm-grid" id="commGrid">${renderCards(all)}</div>
    </div></section>`, site, {dark:true});
    const inp = $('#commSearch'), grid = $('#commGrid'), count = $('#commCount');
    if (inp && grid && count) {
      inp.oninput = () => {
        const term = inp.value.trim().toLowerCase();
        const filtered = term ? all.filter((s) => s.name.toLowerCase().includes(term) || s.area.toLowerCase().includes(term) || s.district.toLowerCase().includes(term)) : all;
        count.textContent = term ? `Showing ${filtered.length.toLocaleString('en-IN')} matching communities` : 'Showing 4,200+ communities';
        grid.innerHTML = renderCards(filtered);
      };
    }
  }

  async function pageCommunity(){
    const {site}=await LM.settings();
    app().innerHTML = shell(`
    <section class="dark page-head" style="padding:56px 0 72px"><div class="wrap narrow">
      <a class="back" href="#/">← Back home</a><p class="eyebrow">${esc(C.obEyebrow)}</p>
      <h1>${esc(C.obTitle1)}<br><span class="it gold">${esc(C.obTitleItalic)}</span>.</h1>
      <p class="lead mt2">${esc(C.obText)}</p>
    </div></section>
    <section><div class="wrap narrow">
      <div class="feats">${[1,2,3].map(i=>`<div class="feat"><div class="ic">★</div><h3>${esc(C['ob'+i+'t'])}</h3><p>${esc(C['ob'+i+'d'])}</p></div>`).join('')}</div>
      <form class="form-dark mt3" id="cform" style="max-width:700px;margin-left:auto;margin-right:auto">
        <p class="eyebrow">Onboard your community</p>
        <div class="fg"><label class="l">Apartment / community name</label><div id="cpick"></div><p class="help" style="color:#9C8F7F">Not listed? Just type the name.</p></div>
        <div class="grid2"><div class="fg"><label class="l">Number of flats</label><input class="inp" name="flats" type="number" min="1" required></div>
          <div class="fg"><label class="l">Area</label><input class="inp" name="area" placeholder="e.g. Kokapet" required></div></div>
        <div class="fg"><label class="l">WhatsApp group admin (name & number)</label><input class="inp" name="admin" required></div>
        <div class="fg"><label class="l">Interested residents count (estimate)</label><input class="inp" name="interested" type="number" min="0"></div>
        <button class="btn btn-gold btn-block">Submit community interest</button>
      </form></div></section>`, site);
    let picked=null;
    await mountPicker($('#cpick'), {dark:true, placeholder:'Search or type your community name', onPick:s=>{ picked=s; const a=$('[name=area]'); if(!a.value) a.value=s.area||s.district }});
    $('#cform').onsubmit = async e=>{
      e.preventDefault(); const f=new FormData(e.target); const typed=$('#cpick input').value.trim();
      if(!typed){ toast('Please enter your community name'); return }
      await Store.add('requests', { community: picked && typed.startsWith(picked.name) ? picked.name : typed, societyKey: picked&&typed.startsWith(picked.name)?picked.key:null,
        flats:+f.get('flats'), area:f.get('area'), admin:f.get('admin'), interested:+f.get('interested')||0, status:'new', createdAt:Date.now() });
      e.target.innerHTML = `<p class="eyebrow">Thank you</p><h2>We've got it.</h2><p class="lead mt1">Our team will reach out to your WhatsApp group admin within 48 hours.</p><a class="btn btn-gold mt2" href="#/">Back home</a>`;
    };
  }

  async function pageLogin(){
    const {site}=await LM.settings();
    const after = () => { const a=sessionStorage.getItem('lm_after')||'#/order'; sessionStorage.removeItem('lm_after'); go(a) };
    if (Store.user && !Store.isAdmin()){
      const prof = await Store.get('users', Store.user.uid);
      if (prof && prof.societyKey) return after();
    }
    app().innerHTML = shell(`<section style="padding:56px 0 110px"><div class="wrap">
      <div class="box otp-wrap" style="padding:36px" id="signin"></div>
      <div id="recaptcha-box"></div></div></section>`, site);
    const box = $('#signin');
    let phone = '', resendT = null;
    const dots = n => `<div class="steps-dots">${[1,2,3].map(i=>`<i class="${i<=n?'on':''}"></i>`).join('')}</div>`;
    const head = `<div style="text-align:center"><img class="logo" src="assets/logo.png" alt="${esc(CFG.brand)}" style="margin:0 auto 14px;height:68px;width:auto"></div>`;

    async function profileStep(){
      const u = Store.user; const prof = await Store.get('users', u.uid) || {};
      if (prof.societyKey) return after();
      box.innerHTML = `${dots(3)}${head}<h2 style="font-size:30px;text-align:center">Nice <span class="it maroon">meating</span> you.</h2>
        <p class="muted" style="text-align:center">Tell us where to deliver on Sunday.</p>
        <form id="pf" class="mt2"><div class="fg"><label class="l">Your name</label><input class="inp" name="name" required value="${esc(prof.name||u.name||'')}" placeholder="Full name"></div>
        <div class="fg"><label class="l">Your community</label><div id="spick"></div><p class="help">Search from ${LM_SOCIETIES.length.toLocaleString('en-IN')} Hyderabad apartments & villas.</p></div>
        <div class="fg"><label class="l">Flat / tower number</label><input class="inp" name="flat" required placeholder="e.g. Tower B, 1204" value="${esc(prof.flat||'')}"></div>
        ${u.phone?'':`<div class="fg"><label class="l">WhatsApp number</label><input class="inp" name="phone" required pattern="[6-9][0-9]{9}" placeholder="10-digit mobile"></div>`}
        <button class="btn btn-gold btn-block">Continue to order →</button></form>`;
      let picked = null;
      await mountPicker($('#spick'), {onPick:s=>picked=s});
      $('#pf').onsubmit = async e=>{
        e.preventDefault(); const f=new FormData(e.target);
        if(!picked) return toast('Please choose your community from the list');
        const ph = u.phone ? u.phone.replace(/^\+91/,'') : String(f.get('phone')||'').trim();
        await Store.set('users', u.uid, { name:f.get('name').trim(), phone:ph, flat:f.get('flat').trim(), email:u.email||'',
          societyKey:picked.key, societyName:picked.name, societyArea:picked.area||'', district:picked.district||'', wallet:Number(prof.wallet)||0, createdAt:prof.createdAt||Date.now(), updatedAt:Date.now() });
        u.name = f.get('name').trim();
        toast('Welcome to '+CFG.brand+'!'); after();
      };
    }

    function phoneStep(){
      box.innerHTML = `${dots(1)}${head}<h2 style="font-size:30px;text-align:center">${esc(C.loginTitle)}</h2>
        <p class="muted" style="text-align:center">${esc(C.loginText)}</p>
        <form id="phf" class="mt2"><div class="phone-row"><div><label class="l">Code</label><input class="inp" value="+91" disabled></div>
          <div><label class="l">Mobile number</label><input class="inp" name="phone" inputmode="numeric" autocomplete="tel-national" maxlength="10" placeholder="98765 43210" value="${esc(phone)}" required></div></div>
          <button class="btn btn-wa btn-block mt2" id="sendb">${waIcon(18)}<span>${esc(C.loginButton)}</span></button></form>
        ${Store.mode==='mongo'?'':`<div class="or">or</div><button class="gbtn" id="gsign">${gLogo()} Continue with Google</button>`}
        <p class="small muted mt2" style="text-align:center">You'll get order updates on WhatsApp. We never share your number.</p>`;
      const gbtn=$('#gsign'); if(gbtn) gbtn.onclick = async ()=>{ try{ const u=await Store.signInGoogle(); if(u) profileStep() }catch(e){ toast(e.message) } };
      $('#phf').onsubmit = async e=>{
        e.preventDefault(); phone = String(new FormData(e.target).get('phone')).replace(/\D/g,'').slice(-10);
        if(!/^[6-9]\d{9}$/.test(phone)) return toast('Enter a valid 10-digit mobile number');
        const b=$('#sendb'); b.disabled=true; b.lastChild.textContent='Sending…';
        try{ const r = await Store.sendOtp(phone); otpStep(r) }catch(err){ toast(err.message); b.disabled=false; b.lastChild.textContent=C.loginButton }
      };
    }

    function otpStep(r){
      const via = r.channel==='sms' ? 'SMS' : 'WhatsApp';
      box.innerHTML = `${dots(2)}${head}<h2 style="font-size:30px;text-align:center">Enter the code</h2>
        <p class="muted" style="text-align:center">We sent a 6-digit code on ${via} to <b>+91 ${esc(phone.slice(0,5)+' '+phone.slice(5))}</b> · <button class="link" id="chg">change</button></p>
        ${r.demoCode?`<div class="demo-code"><b>Demo mode:</b> no WhatsApp message is sent yet. Your code is <b>${r.demoCode}</b></div>`:''}
        <form id="otf" class="mt2"><div class="otp-boxes">${[0,1,2,3,4,5].map(i=>`<input inputmode="numeric" maxlength="1" data-i="${i}" ${i===0?'autocomplete="one-time-code"':''}>`).join('')}</div>
          <button class="btn btn-dark btn-block mt2" id="verb">Verify & continue</button></form>
        <p class="small muted mt2" style="text-align:center">Didn't get it? <button class="link" id="resend" disabled>Resend in 30s</button></p>`;
      const ins = $$('.otp-boxes input');
      ins.forEach((inp,i)=>{
        inp.addEventListener('input',()=>{ const v=inp.value.replace(/\D/g,''); if(v.length>1){ v.split('').slice(0,6).forEach((c,j)=>{ if(ins[j]) ins[j].value=c }); ins[Math.min(5,v.length-1)].focus() } else { inp.value=v; if(v&&ins[i+1]) ins[i+1].focus() } if(ins.every(x=>x.value)) $('#otf').requestSubmit() });
        inp.addEventListener('keydown',e=>{ if(e.key==='Backspace'&&!inp.value&&ins[i-1]) ins[i-1].focus() });
      });
      ins[0].focus();
      $('#chg').onclick = phoneStep;
      let left=30; clearInterval(resendT); resendT=setInterval(()=>{ left--; const b=$('#resend'); if(!b){ clearInterval(resendT); return } if(left<=0){ b.disabled=false; b.textContent='Resend code'; clearInterval(resendT) } else b.textContent=`Resend in ${left}s` },1000);
      $('#resend').onclick = async ()=>{ try{ otpStep(await Store.sendOtp(phone)); toast('New code sent') }catch(e){ toast(e.message) } };
      $('#otf').onsubmit = async e=>{
        e.preventDefault(); const code = ins.map(x=>x.value).join(''); if(code.length<6) return;
        const b=$('#verb'); b.disabled=true; b.textContent='Verifying…';
        try{ await Store.verifyOtp(phone, code); clearInterval(resendT); profileStep() }
        catch(err){ toast(err.message); b.disabled=false; b.textContent='Verify & continue'; ins.forEach(x=>x.value=''); ins[0].focus() }
      };
    }

    if (Store.user && !Store.isAdmin()) profileStep(); else phoneStep();
  }

  async function requireUser(back){
    if (Store.user && !Store.isAdmin()) return true;
    sessionStorage.setItem('lm_after', back); go('#/login'); return false;
  }

  async function pageAccount(q){
    if(!await requireUser('#/account')) return;
    const u=Store.user; const {site}=await LM.settings(); const socs=await LM.societies();
    let prof = await Store.get('users',u.uid) || {};
    const setup = q.get('setup') || !prof.societyKey;
    const [orders, tx] = await Promise.all([Store.where('orders','uid',u.uid), Store.where('walletTx','uid',u.uid)]);
    orders.sort((a,b)=>b.createdAt-a.createdAt); tx.sort((a,b)=>b.createdAt-a.createdAt);
    const soc = prof.societyKey && socs.byKey[prof.societyKey];
    app().innerHTML = shell(`<section class="page-head"><div class="wrap">
      <div class="split"><div><p class="eyebrow m">My account</p><h1 style="font-size:clamp(36px,5vw,60px)">Hello, <span class="it maroon">${esc((prof.name||u.name||'').split(' ')[0]||'there')}</span>.</h1></div>
        <div class="flex"><a class="btn btn-gold" href="#/order">Reserve Sunday</a><button class="btn btn-line" id="logout">Sign out</button></div></div>
      ${setup ? `<div class="box mt3" style="border-color:var(--maroon)"><h3>Finish your profile</h3><p class="muted mt0">Pick your community so we can route your Sunday delivery and count your orders towards your community target.</p></div>`:''}
      <div class="order-grid mt3">
        <div>
          <form class="box" id="pform"><h3>Profile</h3>
            <div class="grid2"><div class="fg"><label class="l">Full name</label><input class="inp" name="name" required value="${esc(prof.name||u.name||'')}"></div>
              <div class="fg"><label class="l">WhatsApp number</label><input class="inp" name="phone" required pattern="[0-9+ ]{10,15}" placeholder="98xxxxxxxx" value="${esc(prof.phone||'')}"></div></div>
            <div class="fg"><label class="l">Your community</label><div id="ppick"></div></div>
            <div class="fg"><label class="l">Flat / tower number</label><input class="inp" name="flat" required placeholder="e.g. Tower B, 1204" value="${esc(prof.flat||'')}"></div>
            <p class="small muted">Signed in ${u.provider==='phone'?'with WhatsApp number '+esc(u.phone):'with Google as '+esc(u.email)}</p>
            <button class="btn btn-dark">Save profile</button></form>
          <div class="box mt2"><h3>My orders</h3>${orders.length ? `<div style="overflow:auto"><table class="tbl"><tr><th>Sunday</th><th>Cut</th><th>Weight</th><th>Paid</th><th>Status</th></tr>
            ${orders.map(o=>`<tr><td>${esc(LM.fmtSunday(o.weekend))}<br><small class="muted">${esc(o.slot)}</small></td><td>${esc(o.productName)}</td><td>${kg(o.weightKg)}</td><td>${rs(o.total)}${o.walletUsed?`<br><small class="muted">+${rs(o.walletUsed)} wallet</small>`:''}${o.communityCredit?`<br><small style="color:var(--ok)">earned ${rs(o.communityCredit)}</small>`:''}</td><td><span class="badge ${esc(o.status)}">${esc(o.status.replace(/_/g,' '))}</span></td></tr>`).join('')}</table></div>` : `<p class="muted">No orders yet. <a href="#/order">Reserve your first Sunday →</a></p>`}</div>
        </div>
        <div>
          <div class="box"><p class="eyebrow m mb0">Wallet credit</p><div class="big mt1">${rs(prof.wallet||0)}</div><p class="small muted">Applied automatically to your next order.</p>
            ${tx.length?`<table class="tbl mt1">${tx.slice(0,8).map(t=>`<tr><td><small>${esc(t.reason)}</small><br><small class="muted">${new Date(t.createdAt).toLocaleDateString('en-IN')}</small></td><td style="text-align:right;color:${t.amount>0?'var(--ok)':'var(--ink)'}">${t.amount>0?'+':''}${rs(t.amount)}</td></tr>`).join('')}</table>`:''}</div>
          <div class="mt2" id="accProgress">${soc ? '' : ''}</div>
        </div>
      </div></div></section>`, site);
    let picked = soc || null;
    await mountPicker($('#ppick'), {value:prof.societyKey, onPick:s=>picked=s});
    if (soc) $('#accProgress').innerHTML = await progressCard(soc.key);
    $('#logout').onclick = async()=>{ await Store.signOut(); sessionStorage.removeItem('lm_after'); go('#/') };
    $('#pform').onsubmit = async e=>{
      e.preventDefault(); const f=new FormData(e.target);
      if(!picked){ toast('Please choose your community from the list'); return }
      await Store.set('users', u.uid, { name:f.get('name').trim(), phone:f.get('phone').trim(), flat:f.get('flat').trim(), email:u.email,
        societyKey:picked.key, societyName:picked.name, societyArea:picked.area||'', district:picked.district||'', wallet: Number(prof.wallet)||0, updatedAt:Date.now(), createdAt: prof.createdAt||Date.now() });
      toast('Profile saved');
      const after = sessionStorage.getItem('lm_after'); if(setup && after){ sessionStorage.removeItem('lm_after'); return go(after) }
      route();
    };
  }

  async function pageOrder(q){
    if(!await requireUser('#/order'+(location.hash.includes('?')?'?'+location.hash.split('?')[1]:''))) return;
    const u=Store.user;
    const [{site, community}, prods, socs] = await Promise.all([LM.settings(), LM.products(), LM.societies()]);
    const prof = await Store.get('users',u.uid) || {};
    if(!prof.societyKey){ sessionStorage.setItem('lm_after','#/order'); return go('#/login') }
    const wk = LM.weekendKey(site);
    const st = { p: (prods.find(p=>p.id===q.get('p'))||prods[0]||{}).id, w: site.weights.includes(1)?1:site.weights[0], slot: site.slots[0],
                 soc: socs.byKey[q.get('c')] || socs.byKey[prof.societyKey] || null };
    app().innerHTML = shell(`<section class="page-head" style="padding-bottom:90px"><div class="wrap">
      <div style="display:flex;justify-content:flex-end;margin-bottom:10px"><button type="button" class="btn btn-line btn-sm" id="oSignout">Sign out</button></div>
      <div class="split"><div><h1 style="font-size:clamp(40px,6vw,72px)">Reserve your <span class="it maroon">Sunday</span>.</h1><p class="lead">Prepaid, fresh-cut, community-delivered. For <b>${esc(LM.fmtSunday(wk))}</b>.</p></div>
        <div><div class="count-label" style="margin-top:0"><span class="dot"></span>Orders close Saturday ${site.cutoffHour>12?site.cutoffHour-12+' PM':site.cutoffHour+' AM'}</div>${countdownHTML('cd3','mini-count')}</div></div>
      ${site.ordersOpen===false ? `<div class="box mt3"><h3>Orders are paused this week</h3><p class="muted">Please check back soon or message us on WhatsApp.</p></div>` : `
      <div class="order-grid mt3"><div>
        <div class="fg"><label class="l">Choose your cut</label><div class="opts" id="cutOpts">${prods.map(p=>`<button type="button" class="opt" data-p="${esc(p.id)}"><b>${esc(p.name)}</b><small>${rs(p.price)}/kg</small></button>`).join('')}</div></div>
        <div class="fg mt3"><label class="l">Weight</label><div class="pills" id="wOpts">${site.weights.map(w=>`<button type="button" class="pill-btn" data-w="${w}">${kg(w)}</button>`).join('')}</div></div>
        <div class="fg mt3"><label class="l">Your community</label><div id="opick"></div></div>
        <div id="orderProgress" class="fg"></div>
        <div class="fg mt2"><label class="l">Sunday delivery slot</label><div class="slots" id="sOpts">${site.slots.map(s=>`<button type="button" class="slot" data-s="${esc(s)}">${esc(s)}</button>`).join('')}</div></div>
        <div class="grid2 mt3"><div class="fg"><label class="l">Your name</label><input class="inp" id="oname" value="${esc(prof.name||u.name||'')}"></div>
          <div class="fg"><label class="l">WhatsApp number</label><input class="inp" id="ophone" value="${esc(prof.phone||'')}"></div></div>
        <div class="fg"><label class="l">Flat / tower number</label><input class="inp" id="oflat" value="${esc(prof.flat||'')}"></div>
      </div>
      <div class="summary"><div class="sum" id="sum"></div></div></div>`}
    </div></section>`, site);
    startCountdown(site);
    $('#oSignout').onclick = async()=>{ await Store.signOut(); sessionStorage.removeItem('lm_after'); go('#/') };
    if (site.ordersOpen===false) return;
    const wallet = Number(prof.wallet)||0;
    const draw = async ()=>{
      $$('#cutOpts .opt').forEach(b=>b.classList.toggle('sel', b.dataset.p===st.p));
      $$('#wOpts .pill-btn').forEach(b=>b.classList.toggle('sel', +b.dataset.w===st.w));
      $$('#sOpts .slot').forEach(b=>b.classList.toggle('sel', b.dataset.s===st.slot));
      const p = prods.find(x=>x.id===st.p); const sub = Math.round(p.price*st.w); const use = Math.min(wallet, sub);
      const t = st.soc ? LM.targetFor(st.soc, community) : null;
      const est = t && t.enabled ? LM.creditFor({weightKg:st.w}, t, community) : 0;
      $('#sum').innerHTML = `<p class="eyebrow">Order summary</p>
        <div class="r"><span>${esc(p.name)}</span><b>${kg(st.w)}</b></div>
        <div class="r"><span>Community</span><b>${esc(st.soc?st.soc.name:'—')}</b></div>
        <div class="r"><span>Slot</span><b>${esc(st.slot)}</b></div>
        <div class="r"><span>Subtotal</span><b>${rs(sub)}</b></div>
        ${use?`<div class="r credit"><span>Wallet credit</span><b class="credit">− ${rs(use)}</b></div>`:''}
        <hr><div class="tot"><span>Total · prepaid</span><b>${rs(sub-use)}</b></div>
        ${est?`<p class="small credit mt1 mb0">If ${esc(st.soc.name)} hits ${t.targetKg} kg, you earn ${rs(est)} back.</p>`:''}
        <button class="btn btn-gold btn-block mt2" id="pay">Pay ${rs(sub-use)} & Reserve</button>
        <p class="fine">${Store.mode==='demo'?'Demo payment — no money is charged.':'Secure prepaid checkout'} · WhatsApp confirmation on success</p>`;
      $('#pay').onclick = pay;
    };
    const drawProgress = async ()=>{ $('#orderProgress').innerHTML = st.soc ? await progressCard(st.soc.key, {light:true, share:false}) : '' };
    $('#cutOpts').onclick=e=>{ const b=e.target.closest('.opt'); if(b){ st.p=b.dataset.p; draw() } };
    $('#wOpts').onclick=e=>{ const b=e.target.closest('.pill-btn'); if(b){ st.w=+b.dataset.w; draw() } };
    $('#sOpts').onclick=e=>{ const b=e.target.closest('.slot'); if(b){ st.slot=b.dataset.s; draw() } };
    await mountPicker($('#opick'), {value: st.soc&&st.soc.key, onPick:s=>{ st.soc=s; draw(); drawProgress() }});
    draw(); drawProgress();
    async function pay(){
      const name=$('#oname').value.trim(), phone=$('#ophone').value.trim(), flat=$('#oflat').value.trim();
      if(!st.soc) return toast('Please pick your community');
      if(!name||!/^[0-9+ ]{10,15}$/.test(phone)||!flat) return toast('Please fill name, a valid WhatsApp number and flat');
      const p=prods.find(x=>x.id===st.p); const btn=$('#pay'); btn.disabled=true; btn.textContent='Processing…';
      try{
        const o = await LM.placeOrder({ productId:p.id, productName:p.name, pricePerKg:p.price, weightKg:st.w, slot:st.slot, weekend:LM.weekendKey(site),
          societyKey:st.soc.key, societyName:st.soc.name, name, phone, flat });
        await Store.set('users', u.uid, { name, phone, flat });
        const card = await progressCard(st.soc.key);
        await route();
        modal(`<p class="eyebrow m">Order confirmed</p><h3 style="font-size:32px">See you Sunday, ${esc(name.split(' ')[0])}!</h3>
          <p class="muted">Order <b>#${esc(o.id.slice(-6).toUpperCase())}</b> · ${esc(p.name)} · ${kg(st.w)} · ${esc(st.slot)}, ${esc(LM.fmtSunday(o.weekend))}. ${o.status==='paid'?'Paid':'Amount due'} ${rs(o.total)}${o.walletUsed?` (+${rs(o.walletUsed)} wallet)`:''}.</p>${o.status==='paid'?'':'<p class="muted small">Your order is reserved. It is confirmed once your payment is received.</p>'}
          <div class="mt2">${card}</div><div class="flex mt2"><a class="btn btn-dark" href="#/account" data-close>My orders</a><button class="btn btn-line" data-close>Close</button></div>`, true);
        $$('[data-close]', modal.last).forEach(b=>b.addEventListener('click',()=>modal.last&&modal.last._resolve(null)));
      }catch(e){ toast(e.message); btn.disabled=false; btn.textContent='Try again' }
    }
  }

  /* ================= ROUTER ================= */
  // Old links (#/order, #/login, #/account, shared community links) now lead to WhatsApp. The website has no checkout.
  async function pageOrderOnWhatsApp(q){
    const [{site}, prods, socs] = await Promise.all([LM.settings(), LM.products(), LM.societies()]);
    const p = prods.find(x=>x.id===q.get('p')), soc = socs.byKey && socs.byKey[q.get('c')];
    let text = WA_GENERAL;
    if (p) text = waProductMsg(p);
    else if (soc) text = `Hi Let's Meat! I visited your website and would like to order for my community, ${soc.name}.`;
    app().innerHTML = shell(`<section class="page-head"><div class="wrap narrow" style="text-align:center">
      <p class="eyebrow m">Order on WhatsApp</p>
      <h1 style="font-size:clamp(34px,5vw,56px)">We take orders <span class="it maroon">on WhatsApp</span></h1>
      <p class="lead mt2">${p?`Ready for ${esc(p.name)}? `:''}Message us your cut, quantity and apartment community. We confirm everything with you personally, then deliver fresh on Sunday morning.</p>
      <div class="hero-cta" style="justify-content:center">${waBtn('Open WhatsApp',{cls:'btn btn-wa btn-lg',icon:20,text})}<a class="btn btn-line" href="#/#cuts">See cuts &amp; prices</a></div>
    </div></section>`, site);
  }

  function go(h){ if(location.hash===h) route(); else location.hash=h }
  window.LM_go = go;
  async function route(){
    clearTimers(); $$('.modal-bg').forEach(m=>m._resolve?m._resolve(null):m.remove());
    const h = location.hash.replace(/^#/,'') || '/';
    const [path, qs] = h.split('?'); const q = new URLSearchParams(qs||'');
    const parts = path.split('#')[0].split('/').filter(Boolean);
    document.body.classList.remove('is-admin');
    try{
      [C, SITE] = await Promise.all([LM.content(), LM.settings().then(x=>x.site)]);
      if (parts[0]==='admin') { LM.clearBootCache && LM.clearBootCache(); await window.LM_Admin.render(parts[1]||'dashboard', q); }
      else if (parts[0]==='procurement') { LM.clearBootCache && LM.clearBootCache(); await window.LM_Admin.renderProcurement(q); }
      else if (parts[0]==='order' || parts[0]==='login' || parts[0]==='account') await pageOrderOnWhatsApp(q);
      else if (parts[0]==='communities') await pageCommunities();
      else if (parts[0]==='community') await pageCommunity();
      else await pageHome();
      if (!path.includes('#')) window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    }catch(e){ console.error(e); app().innerHTML = `<div class="wrap" style="padding:80px 24px"><h2>Something went wrong</h2><p class="muted">${esc(e.message)}</p><a class="btn btn-dark" href="#/">Home</a></div>` }
  }
  window.LM_route = route;

  let lastScrollY = window.scrollY || 0;
  window.addEventListener('scroll', () => {
    const navEl = document.querySelector('header.nav');
    if (!navEl) return;
    const y = window.scrollY || 0;
    navEl.classList.toggle('scrolled', y > 20);
    if (y <= 120 || y < lastScrollY) {
      navEl.classList.remove('nav-hidden');
    } else if (y > lastScrollY && !document.getElementById('navlinks')?.classList.contains('open')) {
      navEl.classList.add('nav-hidden');
    }
    lastScrollY = y;
  }, { passive: true });

  async function seedDemo(){
    if (Store.mode!=='demo' || await Store.get('settings','seeded')) return;
    for (const p of LM.DEFAULTS.products) await Store.set('products', p.id, p, false);
    for (const p of LM.DEFAULTS.posts) await Store.set('posts', p.id, p, false);
    const {site} = await LM.settings(); const wk = LM.weekendKey(site); const socs = await LM.societies();
    const demo = [['Aparna Sarovar Zenith',[2,1,2,1,5,1,2,0.5,1,2,1,2,1,1.5]],['My Home Tridasa',[2,2,1,5,1,2,1,2,1,2,5,1,2,1,2,1]],['Prestige High Fields Ph II',[1,2,1,2,0.5,1,2,1]],['Rajapushpa Provincia',[2,5,1,2,1,2,5,1,2,1,2]]];
    const names=['Ravi K','Priya S','Suresh M','Lakshmi P','Arjun R','Divya T','Kiran B','Meera N','Sanjay V','Pooja G','Rahul D','Swathi C','Naveen J','Anitha L','Harish Y','Kavya E'];
    const prods=LM.DEFAULTS.products; let i=0;
    for (const [n,ws] of demo){ const s=socs.find(x=>x.name.toLowerCase()===n.toLowerCase()); if(!s) continue;
      for (const w of ws){ const p=prods[i%prods.length]; const nm=names[i%names.length]; const id='demo'+(i++); const uid='demo_u'+i;
        await Store.set('users',uid,{name:nm,email:nm.split(' ')[0].toLowerCase()+i+'@example.com',phone:'98480'+String(10000+i).slice(-5),societyKey:s.key,societyName:s.name,flat:'Tower '+'ABCD'[i%4]+' '+(100+i*7),wallet:0,createdAt:Date.now()-i*36e5},false);
        await Store.set('orders',id,{uid,email:'',name:nm,phone:'98480'+String(10000+i).slice(-5),flat:'Tower '+'ABCD'[i%4]+' '+(100+i*7),productId:p.id,productName:p.name,pricePerKg:p.price,weightKg:w,slot:site.slots[i%3],weekend:wk,societyKey:s.key,societyName:s.name,subtotal:p.price*w,walletUsed:0,total:p.price*w,status:'paid',payment:{method:'demo'},createdAt:Date.now()-i*36e5},false);
        await Store.incr('progress',wk+'_'+s.key,'kg',w); await Store.incr('progress',wk+'_'+s.key,'orders',1);
      } }
    await Store.set('settings','seeded',{at:Date.now()});
  }

  window.addEventListener('hashchange', route);
  const boot = async()=>{
    const hasBootstrap = Store.mode === 'mongo' && typeof Store.bootstrap === 'function';
    if (hasBootstrap) {
      const renderedFromCache = !location.hash.startsWith('#/admin') && LM.hydrateFromCache();
      if (renderedFromCache) {
        const prevSnap = localStorage.getItem('lm_boot_v1') || '';
        await route();
        Store.bootstrap().then((data) => {
          LM.applyBoot(data, true);
          const nextSnap = localStorage.getItem('lm_boot_v1') || '';
          if (!location.hash.startsWith('#/admin') && nextSnap !== prevSnap) route();
        }).catch(() => {});
      } else {
        try {
          const data = await Store.bootstrap();
          LM.applyBoot(data, true);
        } catch(e) {
          app().innerHTML=`<div class="wrap" style="padding:80px 24px"><h2>Could not connect</h2><p class="muted">${esc(e.message)}</p></div>`;
          return;
        }
        await route();
      }
    } else {
      try{ await Store.init() }catch(e){ app().innerHTML=`<div class="wrap" style="padding:80px 24px"><h2>Could not connect</h2><p class="muted">${esc(e.message)}</p></div>`; return }
      await seedDemo();
      await route();
    }
    let last = Store.user ? Store.user.uid : null;
    Store.onAuth(u=>{ const id=u?u.uid:null; if(id!==last){ last=id; if(!u){ sessionStorage.removeItem('lm_after'); if(location.hash.startsWith('#/admin')) route(); else go('#/') } } });
  };
  if (document.readyState==='loading') document.addEventListener('DOMContentLoaded', boot); else setTimeout(boot,0);
})();
