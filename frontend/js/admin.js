/* Let's Meat — admin panel (/admin) */
(function(){
  const CFG = window.LM_CONFIG;
  const $ = (s,el=document)=>el.querySelector(s), $$=(s,el=document)=>[...el.querySelectorAll(s)];
  const { esc, rs, kg, toast, modal, ask, askFields } = window.LM_UI;
  const app = () => $('#app');
  const STATUSES = ['paid','confirmed','out_for_delivery','delivered','cancelled'];
  // Per-order dropdown and filter also offer 'pending_payment'. STATUSES stays unchanged because the bulk-update list uses STATUSES.slice(1,4).
  const ORDER_STATUSES = ['pending_payment', ...STATUSES];
  const TABS = [
    ['dashboard','◎','Dashboard'],['whatsapp','☎','WhatsApp inbox'],['content','✦','Website content'],['orders','▤','Orders'],['payments','₹','Payments'],['community','◉','Community buying'],['products','◆','Cuts & prices'],
    ['societies','▦','Societies'],['customers','☺','Customers'],['settings','⚙','Site settings'],['security','🔒','Password']
  ];
  const ago = t => new Date(t).toLocaleString('en-IN',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
  const csv = (rows, name) => {
    const s = rows.map(r=>r.map(v=>`"${String(v??'').replace(/"/g,'""')}"`).join(',')).join('\n');
    const a=document.createElement('a'); a.href=URL.createObjectURL(new Blob(['\ufeff'+s],{type:'text/csv;charset=utf-8'})); a.download=name; a.click();
  };

  async function login(){
    document.body.classList.add('is-admin');
    app().innerHTML = `<div class="center-card"><div class="modal">
      <div class="brand" style="margin-bottom:22px"><img class="logo" src="assets/logo.png" alt="${esc(CFG.brand)}"><span><b>${esc(CFG.brand)} Admin</b><small>Restricted access</small></span></div>
      <form id="al"><div class="fg"><label class="l">Admin email</label><input class="inp" name="email" type="email" required value="" placeholder="admin email"></div>
      <div class="fg"><label class="l">Password</label><input class="inp" name="pw" type="password" required></div>
      <p class="err hide" id="aerr"></p><button class="btn btn-dark btn-block">Sign in</button></form>
      <p class="small muted mt2"><a href="#/">← Back to site</a></p></div></div>`;
    $('#al').onsubmit = async e=>{
      e.preventDefault(); const f=new FormData(e.target);
      try{ await Store.signInAdmin(f.get('email'), f.get('pw')); window.LM_route() }
      catch(err){ const x=$('#aerr'); x.textContent=err.message; x.classList.remove('hide') }
    };
  }

  function layout(tab, inner){
    document.body.classList.add('is-admin');
    app().innerHTML = `<div class="admin"><aside class="side">
      <a class="brand" href="#/" style="padding:0;background:none"><img class="logo" src="assets/logo.png" alt="${esc(CFG.brand)}"><span><b>${esc(CFG.brand)}</b><small>Admin</small></span></a>
      ${TABS.map(([k,i,n])=>`<a href="#/admin/${k}" class="${k===tab?'on':''}"><span>${i}</span>${n}</a>`).join('')}
      <a href="#/" target="_blank">↗ View site</a>
      <div class="who">${esc(Store.user.email)}<br>${Store.mode==='demo'?'Demo mode':Store.mode==='mongo'?'Live (MongoDB)':'Live (Firebase)'}<br><button class="link mt1" id="aout" style="color:var(--gold)">Sign out</button></div>
    </aside><main class="main" id="amain">${inner}</main></div>`;
    $('#aout').onclick = async()=>{ await Store.signOut(); location.hash='#/admin' };
  }

  /* ---------- Dashboard ---------- */
  async function dashboard(){
    const {site, community} = await LM.settings(); const wk = LM.weekendKey(site);
    const [orders, socs, users] = await Promise.all([Store.list('orders'), LM.societies(), Store.list('users')]);
    const liveOrders = orders.filter(o=>o.status!=='cancelled');
    const wo = liveOrders.filter(o=>o.weekend===wk);
    const kgT = wo.reduce((s,o)=>s+Number(o.weightKg),0), unpaid = wo.filter(o=>o.status==='pending_payment'), rev = wo.filter(o=>o.status!=='pending_payment').reduce((s,o)=>s+Number(o.total)+Number(o.walletUsed||0),0);
    const totalMuttonKg = liveOrders.reduce((s,o)=>s+Number(o.weightKg),0);
    const totalRev = liveOrders.filter(o=>o.status!=='pending_payment').reduce((s,o)=>s+Number(o.total)+Number(o.walletUsed||0),0);
    const orderCountByUid = {};
    liveOrders.forEach(o=>{ if(o.uid) orderCountByUid[o.uid]=(orderCountByUid[o.uid]||0)+1; });
    const newUsers = users.filter(u=>(orderCountByUid[u.id]||0)<=1).length;
    const bySoc = {}; wo.forEach(o=>{ const b=bySoc[o.societyKey]=bySoc[o.societyKey]||{name:o.societyName,kg:0,n:0}; b.kg+=Number(o.weightKg); b.n++ });
    const byCut = {}; wo.forEach(o=>{ const c=byCut[o.productName]=byCut[o.productName]||{kg:0,n:0}; c.kg+=Number(o.weightKg); c.n++; });
    const rows = Object.entries(bySoc).map(([k,v])=>({k,...v,t:LM.targetFor(socs.byKey[k]||{},community)})).sort((a,b)=>b.kg-a.kg);
    return `<h2>Dashboard</h2><p class="sub">Delivery Sunday <b>${esc(LM.fmtSunday(wk))}</b> · orders close ${LM.nextCutoff(site).toLocaleString('en-IN',{weekday:'short',hour:'numeric',minute:'2-digit'})}</p>
      <div class="kpis">
        <div class="kpi"><span>Orders this weekend</span><b>${wo.length}</b>${unpaid.length?`<small class="muted">${unpaid.length} awaiting payment</small>`:''}</div>
        <div class="kpi"><span>Total orders</span><b>${liveOrders.length}</b></div>
        <div class="kpi"><span>Mutton to procure</span><b>${kg(kgT)}</b></div>
        <div class="kpi"><span>Total mutton sale</span><b>${kg(totalMuttonKg)}</b></div>
        <div class="kpi"><span>Revenue (gross)</span><b>${rs(rev)}</b></div>
        <div class="kpi"><span>Total revenue</span><b>${rs(totalRev)}</b></div>
        <div class="kpi"><span>Total users</span><b>${users.length}</b></div>
        <div class="kpi"><span>New users</span><b>${newUsers}</b><small class="muted">First-time / ≤1 order</small></div>
      </div>
      <div class="panel"><h3>Procurement sheet — by cut</h3>${Object.keys(byCut).length?`<table class="tbl"><tr><th>Cut</th><th>Orders</th><th>Total weight</th></tr>${Object.entries(byCut).map(([n,c])=>`<tr><td>${esc(n)}</td><td>${c.n}</td><td>${kg(c.kg)}</td></tr>`).join('')}</table>`:'<p class="muted">No orders yet for this Sunday.</p>'}</div>
      <div class="panel"><h3>Community targets this weekend</h3>${rows.length?`<table class="tbl"><tr><th>Community</th><th>Orders</th><th>Kg / target</th><th>Progress</th></tr>
        ${rows.map(r=>{const pct=Math.min(100,Math.round(r.kg/r.t.targetKg*100));return `<tr><td>${esc(r.name)}</td><td>${r.n}</td><td>${kg(r.kg)} / ${r.t.targetKg} kg</td><td style="min-width:180px"><div class="bar" style="background:#EEE5D6;margin:4px 0"><i style="width:${pct}%"></i></div><small>${pct}%${pct>=100?' · target hit ✓':''}</small></td></tr>`}).join('')}</table>`:'<p class="muted">No community orders yet.</p>'}
        <a class="btn btn-dark btn-sm mt1" href="#/admin/community">Settle weekend & credit wallets →</a></div>`;
  }

  /* ---------- WhatsApp helpers ---------- */
  const SOURCE_LABEL = { whatsapp:'WhatsApp', website:'Website', phone:'Phone', other:'Other' };
  const srcBadge = o => `<span class="badge">${esc(SOURCE_LABEL[o.source]||'Website')}</span>`;
  const payStatus = o => (o.payment && o.payment.status) || (o.status==='pending_payment' ? 'pending' : 'paid');
  const PAY_STATUSES = ['pending','paid','cod'];
  const nextSunday = () => { const d=new Date(); d.setHours(0,0,0,0); d.setDate(d.getDate()+((7-d.getDay())%7||7)); return LM.ymd(d) };

  // Form for recording a CONFIRMED order (after confirming it with the customer on WhatsApp). The server sets the price.
  async function addOrderModal(pre={}){
    const prods = await LM.products(true);
    let picked = null;
    const p = window.LM_UI.modal(`<h3>Add confirmed order</h3><p class="small muted mt0">Record an order you have confirmed with the customer. The price comes from Cuts &amp; prices unless you override it.</p>
      <form id="aof" class="mt2">
        <div class="grid2"><div class="fg"><label class="l">Customer phone (10 digits)</label><input class="inp" name="phone" inputmode="numeric" required value="${esc(pre.phone||'')}"></div>
          <div class="fg"><label class="l">Customer name</label><input class="inp" name="name" required value="${esc(pre.name||'')}"></div></div>
        <div class="fg"><label class="l">Apartment / community</label><div id="aocomm"></div></div>
        <div class="grid2"><div class="fg"><label class="l">Flat / door no.</label><input class="inp" name="flat" value="${esc(pre.flat||'')}"></div>
          <div class="fg"><label class="l">Delivery date</label><input class="inp" name="weekend" type="date" required value="${esc(nextSunday())}"></div></div>
        <div class="grid2"><div class="fg"><label class="l">Cut</label><select class="inp" name="productId">${prods.map(x=>`<option value="${esc(x.id)}" data-price="${esc(x.price)}">${esc(x.name)} — ${rs(x.price)}/kg</option>`).join('')}</select></div>
          <div class="fg"><label class="l">Weight (kg)</label><input class="inp" name="weightKg" type="number" min="0.25" max="100" step="0.25" required value="1"></div></div>
        <div class="grid2"><div class="fg"><label class="l">Price per kg (leave to use list price)</label><input class="inp" name="pricePerKg" type="number" min="1" step="1" placeholder="list price"></div>
          <div class="fg"><label class="l">Payment</label><select class="inp" name="paymentStatus"><option value="pending">Pending</option><option value="paid">Paid</option><option value="cod">Cash on delivery</option></select></div></div>
        <div class="fg"><label class="l">Notes (optional)</label><input class="inp" name="notes" placeholder="e.g. No bones, call at gate"></div>
        <p class="err hide" id="aoerr"></p>
        <div class="flex"><button class="btn btn-dark" id="aosave">Save order</button><button type="button" class="btn btn-line" id="aono">Cancel</button></div>
      </form>`);
    const bg = window.LM_UI.modal.last;
    await window.LM_mountPicker($('#aocomm',bg), { placeholder:'Search the apartment / community', onPick:s=>{ picked=s } });
    $('#aono',bg).onclick = ()=>bg._resolve(null);
    $('#aof',bg).onsubmit = async e=>{
      e.preventDefault(); const f=new FormData(e.target); const err=$('#aoerr',bg); err.classList.add('hide');
      if(!picked){ err.textContent='Pick the community from the list.'; err.classList.remove('hide'); return }
      const btn=$('#aosave',bg); btn.disabled=true;
      try{
        const o = await Store.adminCreateOrder({ phone:f.get('phone'), name:f.get('name'), flat:f.get('flat'), societyKey:picked.key, weekend:f.get('weekend'), productId:f.get('productId'),
          weightKg:Number(f.get('weightKg')), pricePerKg:f.get('pricePerKg'), paymentStatus:f.get('paymentStatus'), notes:f.get('notes'), source:'whatsapp' });
        bg._resolve(o);
      }catch(ex){ err.textContent=ex.message; err.classList.remove('hide'); btn.disabled=false }
    };
    const created = await p;
    if(created){ toast(`Order ${created.id.slice(-6).toUpperCase()} saved`); window.LM_route() }
  }

  // Community-wise Sunday packing report: per community, totals by cut, then every customer line.
  function packingReport(list, wk){
    const live = list.filter(o=>o.status!=='cancelled');
    const byComm = {}; live.forEach(o=>{ (byComm[o.societyName||'(no community)'] = byComm[o.societyName||'(no community)'] || []).push(o) });
    const rows = [[`Let's Meat packing report`, wk==='all'?'All Sundays':LM.fmtSunday(wk)], []];
    const tot = {}; let totKg = 0;
    Object.keys(byComm).sort((a,b)=>a.localeCompare(b)).forEach(name=>{
      const L = byComm[name]; const kgSum = L.reduce((s,o)=>s+Number(o.weightKg),0); totKg += kgSum;
      rows.push([`COMMUNITY: ${name}`, `${L.length} orders`, `${kgSum} kg`]);
      const byCut = {}; L.forEach(o=>{ byCut[o.productName]=(byCut[o.productName]||0)+Number(o.weightKg); tot[o.productName]=(tot[o.productName]||0)+Number(o.weightKg) });
      Object.entries(byCut).forEach(([c,k])=>rows.push(['', 'Total '+c, `${k} kg`]));
      rows.push(['Flat','Customer','Phone','Cut','Kg','Notes','Payment','Status','Order #']);
      L.sort((a,b)=>String(a.flat).localeCompare(String(b.flat),undefined,{numeric:true})).forEach(o=>rows.push([o.flat,o.name,o.phone,o.productName,o.weightKg,o.notes||'',payStatus(o),o.status,o.id.slice(-6).toUpperCase()]));
      rows.push([]);
    });
    rows.push(['PROCUREMENT TOTAL', `${totKg} kg`]); Object.entries(tot).forEach(([c,k])=>rows.push(['', c, `${k} kg`]));
    csv(rows, `packing-report-${wk}.csv`);
  }

  /* ---------- WhatsApp inbox ---------- */
  async function whatsapp(q){
    const c = (q.get('c')||'').replace(/\D/g,''); const term=(q.get('q')||'').toLowerCase();
    const convs = (await Store.list('whatsappConversations')).sort((a,b)=>(b.lastMessageAt||0)-(a.lastMessageAt||0));
    const list = convs.filter(x=>!term||[x.name,x.phone,x.lastMessagePreview].join(' ').toLowerCase().includes(term));
    setTimeout(()=>{ const sq=$('#waq'); if(sq) sq.onkeydown=e=>{ if(e.key==='Enter') location.hash='#/admin/whatsapp?'+new URLSearchParams({q:sq.value,...(c?{c}:{})}) } });
    let thread = '';
    if(c){
      const conv = convs.find(x=>x.id===c) || {id:c, phone:c};
      const [msgs, user] = await Promise.all([Store.where('whatsappMessages','phone',c), Store.get('users','p_'+c).catch(()=>null)]);
      msgs.sort((a,b)=>(a.receivedAt||0)-(b.receivedAt||0));
      if(conv.unread) Store.set('whatsappConversations', c, {unread:0}).catch(()=>{});
      const who = (user&&user.name) || conv.name || (user&&user.waProfileName) || '+'+c;
      setTimeout(()=>{
        const h=$('#wahand'); if(h) h.onclick=async()=>{ await Store.set('whatsappConversations', c, {handover:!conv.handover, ...(conv.handover?{lastEchoAt:0,lastAdminReplyAt:0}:{})}); toast(conv.handover?'Automation allowed again':'Automatic replies paused for this customer'); window.LM_route() };
        const o=$('#waorder'); if(o) o.onclick=()=>addOrderModal({phone:/^\d{10,15}$/.test(c)?c.slice(-10):'', name:(user&&user.name)||conv.name||(user&&user.waProfileName)||'', flat:(user&&user.flat)||''});
        const rf=$('#wareply'); if(rf) rf.onsubmit=async(e)=>{
          e.preventDefault();
          const inp=$('#wareplytxt'), btn=$('#wareplybtn');
          const text=(inp.value||'').trim();
          if(!text) return;
          btn.disabled=true; btn.textContent='Sending…';
          try{
            await Store.replyWhatsapp(c, text);
            toast('Sent on WhatsApp');
            window.LM_route();
          }catch(err){
            toast(err.message);
            btn.disabled=false; btn.textContent='Send';
          }
        };
        const box=$('#wathread'); if(box) box.scrollTop=box.scrollHeight;
      });
      thread = `<div class="panel" style="flex:1;min-width:300px">
        <div class="flex" style="justify-content:space-between;align-items:center"><div><h3 style="margin:0">${esc(who)}</h3><small class="muted">${/^\d{10,15}$/.test(c)?'+'+esc(c):'phone hidden'}${user&&user.societyName?' · '+esc(user.societyName):''}${user&&user.flat?' · '+esc(user.flat):''}</small></div>
          <div class="flex">${/^\d{10,15}$/.test(c)?`<a class="btn btn-wa btn-sm" target="_blank" rel="noopener" href="https://wa.me/${esc(c)}">${window.LM_waIcon?window.LM_waIcon(16):''}<span>Reply in WhatsApp</span></a>`:'<span class="small" style="color:var(--maroon)">This customer\'s phone number is hidden (WhatsApp username). Reply from the WhatsApp Business app and ask for their number before recording an order.</span>'}
            <button class="btn btn-dark btn-sm" id="waorder">＋ Add confirmed order</button>
            <button class="btn btn-line btn-sm" id="wahand">${conv.handover?'Resume automation':'Pause auto-replies'}</button></div></div>
        ${conv.handover?'<p class="small" style="color:var(--maroon)">Human handover is on: no automatic replies are sent to this customer.</p>':''}
        <div id="wathread" style="max-height:460px;overflow:auto;background:#F6EFE3;border-radius:14px;padding:14px;margin-top:12px;display:flex;flex-direction:column;gap:8px">
          ${msgs.map(m=>`<div style="align-self:${m.direction==='out'?'flex-end':'flex-start'};max-width:78%;background:${m.direction==='out'?'#DCF8C6':'#fff'};border-radius:12px;padding:8px 12px;box-shadow:0 1px 2px rgba(0,0,0,.08)"><div style="white-space:pre-wrap;word-break:break-word">${esc(m.text||'['+m.type+']')}</div><small class="muted">${m.direction==='out'?(m.via==='auto_reply'?'Bot · ':m.via==='admin_web'?'You (Admin) · ':'You (Business app) · '):''}${ago(m.receivedAt)}</small></div>`).join('') || '<p class="muted">No messages stored yet.</p>'}
        </div>
        ${/^\d{10,15}$/.test(c)?`<form id="wareply" class="flex mt2" style="gap:8px"><input class="inp" id="wareplytxt" placeholder="Type a WhatsApp reply…" maxlength="2000" style="flex:1" required><button class="btn btn-wa" id="wareplybtn" type="submit">Send</button></form>`:''}
        <p class="small muted mt1">Sending a reply from here pauses the bot for this customer automatically (click “Resume automation” above to re-enable).</p></div>`;
    }
    return `<h2>WhatsApp inbox</h2><p class="sub">${convs.length} conversations · ${convs.reduce((s,x)=>s+(x.unread||0),0)} unread. Opening a chat does not create an order; use “Add confirmed order” once you have confirmed it.</p>
      <div class="flex" style="align-items:flex-start;gap:16px;flex-wrap:wrap">
        <div class="panel" style="width:340px;max-width:100%"><div class="toolbar"><input class="inp" id="waq" placeholder="Search (Enter)" value="${esc(term)}"></div>
          ${list.map(x=>`<a href="#/admin/whatsapp?c=${esc(x.id)}" style="display:block;padding:10px 6px;border-bottom:1px solid var(--line);text-decoration:none;color:inherit;${x.id===c?'background:#FFF6E6;':''}">
            <div class="flex" style="justify-content:space-between"><b>${esc(x.name||'+'+x.id)}</b>${x.unread?`<span class="badge" style="background:#25D366;color:#0B3B1F">${x.unread}</span>`:''}</div>
            <small class="muted">${esc(x.lastMessagePreview||'')}</small><br><small class="muted">${x.lastMessageAt?ago(x.lastMessageAt):''}${x.handover?' · handover':''}</small></a>`).join('') || '<p class="muted">No conversations yet. They appear here when customers message your WhatsApp number and the Meta webhook is connected.</p>'}</div>
        ${thread || '<div class="panel" style="flex:1;min-width:280px"><p class="muted">Select a conversation.</p></div>'}
      </div>`;
  }

  /* ---------- Orders ---------- */
  async function orders(q){
    const {site}=await LM.settings(); const isDone = s => s==='delivered' || s==='cancelled';
    const all=(await Store.list('orders')).sort((a,b)=>(isDone(a.status)-isDone(b.status))||((b.createdAt||0)-(a.createdAt||0)));
    const weeks=[...new Set(all.map(o=>o.weekend))].sort().reverse(); const cur=LM.weekendKey(site); if(!weeks.includes(cur)) weeks.unshift(cur);
    const wk=q.get('w')||cur, st=q.get('s')||'', term=(q.get('q')||'').toLowerCase();
    const list=all.filter(o=>(wk==='all'||o.weekend===wk)&&(!st||o.status===st)&&(!term||[o.name,o.phone,o.societyName,o.flat,o.email,o.id].join(' ').toLowerCase().includes(term)));
    setTimeout(()=>{
      const upd=()=>{ const p=new URLSearchParams({w:$('#fw').value,s:$('#fs').value,q:$('#fq').value}); location.hash='#/admin/orders?'+p };
      $('#fw').onchange=upd; $('#fs').onchange=upd; $('#fq').onkeydown=e=>{ if(e.key==='Enter') upd() };
      $('#exp').onclick=()=>csv([['Order','Sunday','Name','Phone','Email','Community','Flat','District','Cut','Kg','Price/kg','Subtotal','Amount','Status','Placed','Source','Payment status','Notes']]
        .concat(list.map(o=>[o.id,o.weekend,o.name,o.phone,o.email,o.societyName,o.flat,o.district||'',o.productName,o.weightKg,o.pricePerKg,o.subtotal,o.total,o.status,new Date(o.createdAt).toISOString(),o.source||'website',payStatus(o),o.notes||''])), `orders-${wk}.csv`);
      $$('[data-st]').forEach(s=>s.onchange=async()=>{ await Store.set('orders',s.dataset.st,{status:s.value}); toast('Status updated'); window.LM_route() });
      $$('[data-pay]').forEach(s=>s.onchange=async()=>{
        const o=all.find(x=>x.id===s.dataset.pay);
        const nextStatus = (s.value==='paid' && o.status==='pending_payment') ? 'confirmed' : o.status;
        await Store.set('orders',o.id,{status:nextStatus, payment:{...(o.payment||{}),status:s.value}});
        toast(s.value==='paid' ? 'Marked paid & sent to procurement' : 'Payment status updated');
        window.LM_route();
      });
      $('#addord').onclick=()=>addOrderModal();
      $('#pack').onclick=()=>packingReport(list, wk);
      $('#bulk').onclick=async()=>{ const v=$('#bulkst').value; for(const o of list) if(o.status!=='cancelled' && o.status!=='pending_payment') await Store.set('orders',o.id,{status:v}); toast(`${list.length} orders → ${v}`); window.LM_route() };
    });
    return `<h2>Orders</h2><p class="sub">${list.length} orders · ${kg(list.reduce((s,o)=>s+Number(o.weightKg),0))}</p>
      <div class="panel"><div class="toolbar">
        <select class="inp" id="fw"><option value="all">All Sundays</option>${weeks.map(w=>`<option value="${w}" ${w===wk?'selected':''}>${LM.fmtSunday(w)}${w===cur?' (upcoming)':''}</option>`).join('')}</select>
        <select class="inp" id="fs"><option value="">All statuses</option>${ORDER_STATUSES.map(s=>`<option ${s===st?'selected':''}>${s}</option>`).join('')}</select>
        <input class="inp" id="fq" placeholder="Search name, phone, community… (Enter)" value="${esc(term)}">
        <button class="btn btn-line btn-sm" id="exp">Export CSV</button>
        <button class="btn btn-line btn-sm" id="pack" title="Totals by community and cut, plus every customer line">Community packing report</button>
        <button class="btn btn-dark btn-sm" id="addord">＋ Add confirmed order</button></div>
        <div class="toolbar"><span class="small muted">Mark all shown as</span><select class="inp" id="bulkst">${STATUSES.slice(1,4).map(s=>`<option>${s}</option>`).join('')}</select><button class="btn btn-dark btn-sm" id="bulk">Apply</button></div>
        <table class="tbl"><tr><th>#</th><th>Customer</th><th>Community / flat</th><th>Order</th><th>Amount</th><th>Payment</th><th>Status</th></tr>
        ${list.map(o=>`<tr><td><b>${esc(o.id.slice(-6).toUpperCase())}</b> ${srcBadge(o)}<br><small class="muted">${ago(o.createdAt)}</small></td>
          <td>${esc(o.name)}<br><small><a href="https://wa.me/91${esc(String(o.phone).replace(/\D/g,'').slice(-10))}" target="_blank">${esc(o.phone)}</a></small></td>
          <td>${esc(o.societyName)}<br><small class="muted">${esc([o.flat, o.district].filter(Boolean).join(', '))}</small></td>
          <td>${esc(o.productName)} · ${kg(o.weightKg)}<br><small class="muted">Sunday before 8 AM</small></td>
          <td>${rs(o.total)}</td>
          <td><span class="badge" style="font-weight:600;${payStatus(o)==='paid'?'background:#E6F6EC;color:#146C2E':'background:#FDECEC;color:#B3261E'}">${payStatus(o)==='paid'?'Paid':'Not Paid'}</span></td>
          <td><select class="inp" data-st="${esc(o.id)}" style="padding:6px 10px">${ORDER_STATUSES.map(s=>`<option ${s===o.status?'selected':''}>${s}</option>`).join('')}</select></td></tr>`).join('') || '<tr><td colspan="7" class="muted">No orders.</td></tr>'}</table></div>`;
  }

  /* ---------- Community buying ---------- */
  async function community(){
    const {site, community:c}=await LM.settings(); const socs=await LM.societies(); const cur=LM.weekendKey(site);
    const overrides=(await Store.list('communityOverrides')).filter(o=>!o.hidden && (o.targetKg||o.discountValue!=null||o.enabled===false));
    const setts=(await Store.list('settlements')).sort((a,b)=>b.settledAt-a.settledAt);
    const orders=await Store.list('orders'); const weeks=[...new Set(orders.map(o=>o.weekend))].sort().reverse();
    setTimeout(()=>{
      $('#cform').onsubmit=async e=>{ e.preventDefault(); const f=new FormData(e.target);
        await Store.set('settings','community',{ enabled:f.get('enabled')==='on', defaultTargetKg:+f.get('target'), discountMode:f.get('mode'), discountValue:+f.get('value'), maxCreditPerOrder:+f.get('cap')||0, message:f.get('message') });
        toast('Community buying settings saved') };
      let pick=null;
      window.LM_mountPicker($('#ovpick'),{onPick:s=>{ pick=s; const o=s.ov||{}; $('#ovt').value=o.targetKg||''; $('#ovv').value=o.discountValue??''; $('#ovm').value=o.discountMode||''; $('#ove').checked=o.enabled!==false }});
      $('#ovsave').onclick=async()=>{ if(!pick) return toast('Pick a community');
        await Store.set('communityOverrides',pick.key,{ name:pick.name, targetKg:+$('#ovt').value||null, discountValue:$('#ovv').value===''?null:+$('#ovv').value, discountMode:$('#ovm').value||null, enabled:$('#ove').checked });
        LM.invalidateSocieties(); toast('Saved for '+pick.name); window.LM_route() };
      $$('[data-ovdel]').forEach(b=>b.onclick=async()=>{ await Store.set('communityOverrides',b.dataset.ovdel,{targetKg:null,discountValue:null,discountMode:null,enabled:true}); LM.invalidateSocieties(); window.LM_route() });
      $('#settle').onclick=async()=>{
        const wk=$('#swk').value; if(!await ask(`Settle ${LM.fmtSunday(wk)}? Communities that hit their target will get wallet credit. Already-credited orders are skipped.`,'Settle & credit')) return;
        $('#settle').disabled=true; const rep=await LM.settleWeekend(wk);
        modal(`<h3>Weekend settled</h3><table class="tbl mt1"><tr><th>Community</th><th>Kg / target</th><th>Credited</th></tr>${rep.map(r=>`<tr><td>${esc(r.name)}</td><td>${kg(r.kg)} / ${r.target}</td><td>${r.hit?`<span style="color:var(--ok)">${rs(r.credited)} to ${r.buyers} buyers</span>`:'<span class="muted">target missed</span>'}</td></tr>`).join('')||'<tr><td colspan=3>No orders that weekend.</td></tr>'}</table><button class="btn btn-dark mt2" data-close>Done</button>`,true);
        $('[data-close]',modal.last).onclick=()=>{ modal.last._resolve(); window.LM_route() };
      };
    });
    return `<h2>Community buying</h2><p class="sub">Set weekend targets and the discount. When a community crosses its target, every buyer that weekend gets wallet credit, used automatically on their next order.</p>
      <form class="panel" id="cform"><h3>Global rule</h3>
        <label class="switch mb0"><input type="checkbox" name="enabled" ${c.enabled?'checked':''}> Community buying is ON</label>
        <div class="grid2 mt2"><div class="fg"><label class="l">Default target per community (kg / weekend)</label><input class="inp" name="target" type="number" min="1" step="0.5" value="${c.defaultTargetKg}"></div>
          <div class="fg"><label class="l">Reward type</label><select class="inp" name="mode"><option value="per_kg" ${c.discountMode==='per_kg'?'selected':''}>₹ credit per kg bought</option><option value="per_order" ${c.discountMode==='per_order'?'selected':''}>Flat ₹ credit per order</option></select></div>
          <div class="fg"><label class="l">Reward amount (₹)</label><input class="inp" name="value" type="number" min="0" value="${c.discountValue}"><p class="help">e.g. 100, 200 or 300</p></div>
          <div class="fg"><label class="l">Max credit per order (₹, 0 = no cap)</label><input class="inp" name="cap" type="number" min="0" value="${c.maxCreditPerOrder||0}"></div></div>
        <div class="fg"><label class="l">Message shown to customers</label><textarea class="inp" name="message">${esc(c.message)}</textarea></div>
        <button class="btn btn-dark">Save rule</button></form>
      <div class="panel"><h3>Per-community override</h3><p class="small muted mt0">Bigger societies can have bigger targets or a different reward.</p>
        <div class="fg"><div id="ovpick"></div></div>
        <div class="grid2"><div class="fg"><label class="l">Target kg (blank = default)</label><input class="inp" id="ovt" type="number" min="1" step="0.5"></div>
          <div class="fg"><label class="l">Reward ₹ (blank = default)</label><input class="inp" id="ovv" type="number" min="0"></div>
          <div class="fg"><label class="l">Reward type</label><select class="inp" id="ovm"><option value="">Default</option><option value="per_kg">Per kg</option><option value="per_order">Per order</option></select></div>
          <div class="fg"><label class="switch" style="margin-top:30px"><input type="checkbox" id="ove" checked> Enabled for this community</label></div></div>
        <button class="btn btn-dark btn-sm" id="ovsave" type="button">Save override</button>
        ${overrides.length?`<table class="tbl mt2"><tr><th>Community</th><th>Target</th><th>Reward</th><th></th></tr>${overrides.map(o=>`<tr><td>${esc(o.name||o.id)}</td><td>${o.targetKg||'default'}${o.targetKg?' kg':''}</td><td>${o.enabled===false?'Disabled':(o.discountValue!=null?rs(o.discountValue)+(o.discountMode==='per_order'?'/order':o.discountMode==='per_kg'?'/kg':''):'default')}</td><td><button class="link" data-ovdel="${esc(o.id)}">reset</button></td></tr>`).join('')}</table>`:''}</div>
      <div class="panel"><h3>Settle a weekend</h3><p class="small muted mt0">Run this after Saturday ${site.cutoffHour>12?site.cutoffHour-12+' PM':site.cutoffHour+' AM'} cutoff (or after delivery). Safe to run more than once — no order is credited twice.</p>
        <div class="toolbar"><select class="inp" id="swk">${(weeks.length?weeks:[cur]).map(w=>`<option value="${w}">${LM.fmtSunday(w)}${w===cur?' (upcoming)':''}</option>`).join('')}</select><button class="btn btn-gold btn-sm" id="settle">Settle & credit wallets</button></div>
        ${setts.length?`<table class="tbl"><tr><th>Sunday</th><th>Community</th><th>Kg / target</th><th>Result</th></tr>${setts.slice(0,40).map(s=>`<tr><td>${LM.fmtSunday(s.weekend)}</td><td>${esc(s.societyName)}</td><td>${kg(s.kg)} / ${s.targetKg}</td><td>${s.hit?`<span style="color:var(--ok)">Hit · ${rs(s.credited)} credited</span>`:'<span class="muted">Missed</span>'}</td></tr>`).join('')}</table>`:''}</div>`;
  }

  /* ---------- Products ---------- */
  async function products(){
    const list=await LM.products(true); const {site}=await LM.settings();
    setTimeout(()=>{
      $$('form[data-pid]').forEach(f=>f.onsubmit=async e=>{ e.preventDefault(); const d=new FormData(f);
        await Store.set('products',f.dataset.pid,{ name:d.get('name'), tagline:d.get('tagline'), desc:d.get('desc'), bestFor:d.get('bestFor'), price:+d.get('price'), sort:+d.get('sort')||0, active:d.get('active')==='on' }); toast('Saved '+d.get('name')) });
      const ensure=async()=>{ for(const p of list) if(!(await Store.get('products',p.id))) await Store.set('products',p.id,p,false) };
      $$('[data-pimg]').forEach(inp=>inp.onchange=async()=>{ const f=inp.files[0]; if(!f) return; try{ toast('Uploading…'); await ensure(); const data=await fileToDataURL(f,1000); await Store.set('products',inp.dataset.pimg,{image:data}); toast('Photo saved'); window.LM_route() }catch(e){ toast(e.message) } });
      $$('[data-pimgdel]').forEach(b=>b.onclick=async()=>{ await Store.set('products',b.dataset.pimgdel,{image:''}); window.LM_route() });
      $$('[data-pdel]').forEach(b=>b.onclick=async()=>{ if(await ask('Delete this cut?','Delete')){ await Store.del('products',b.dataset.pdel); window.LM_route() } });
      $('#padd').onclick=async()=>{ for(const p of list) if(!(await Store.get('products',p.id))) await Store.set('products',p.id,p,false);
        const id='cut'+Date.now().toString(36); await Store.set('products',id,{name:'New cut',tagline:'',desc:'',bestFor:'',price:900,active:false,sort:list.length+1}); window.LM_route() };
      $('#wform').onsubmit=async e=>{ e.preventDefault(); const d=new FormData(e.target);
        const weights=d.get('weights').split(',').map(x=>parseFloat(x)).filter(x=>x>0);
        if(!weights.length) return toast('Add at least one weight');
        await Store.set('settings','site',{weights}); toast('Weights saved') };
    });
    return `<h2>Cuts & prices</h2><p class="sub">Changes show on the website and order page immediately.</p>
      ${list.map(p=>`<form class="panel" data-pid="${esc(p.id)}"><div class="flex between"><h3 class="mb0">${esc(p.name)}</h3><label class="switch"><input type="checkbox" name="active" ${p.active!==false?'checked':''}> Visible</label></div>
        <div class="grid2 mt2"><div class="fg"><label class="l">Name</label><input class="inp" name="name" value="${esc(p.name)}" required></div><div class="fg"><label class="l">Price per kg (₹)</label><input class="inp" name="price" type="number" min="1" value="${p.price}" required></div>
          <div class="fg"><label class="l">Tagline</label><input class="inp" name="tagline" value="${esc(p.tagline)}"></div><div class="fg"><label class="l">Display order</label><input class="inp" name="sort" type="number" value="${p.sort||0}"></div></div>
        <div class="fg"><label class="l">Description</label><input class="inp" name="desc" value="${esc(p.desc)}"></div><div class="fg"><label class="l">Best for</label><input class="inp" name="bestFor" value="${esc(p.bestFor)}"></div>
        <div class="fg"><label class="l">Photo (optional)</label><div class="img-field">${p.image?`<img src="${esc(p.image)}" alt="">`:'<span class="small muted">No photo — card shows text only</span>'}<label class="btn btn-line btn-sm" style="cursor:pointer">Upload photo<input type="file" accept="image/*" class="hide" data-pimg="${esc(p.id)}"></label>${p.image?`<button type="button" class="link" data-pimgdel="${esc(p.id)}">remove photo</button>`:''}</div></div>
        <div class="flex"><button class="btn btn-dark btn-sm">Save</button><button type="button" class="link" data-pdel="${esc(p.id)}">Delete</button></div></form>`).join('')}
      <button class="btn btn-line" id="padd">+ Add a cut</button>
      <form class="panel mt3" id="wform"><h3>Available weights</h3><p class="small muted">All orders are delivered Sunday before 8 AM.</p><div class="fg"><label class="l">Weights in kg (comma separated)</label><input class="inp" name="weights" value="${site.weights.join(', ')}"></div><button class="btn btn-dark btn-sm">Save</button></form>`;
  }

  /* ---------- Societies ---------- */
  async function societies(q){
    const socs=await LM.societies(true); const term=(q.get('q')||'').toLowerCase(), dist=q.get('d')||'';
    const hidden=(await Store.list('communityOverrides')).filter(o=>o.hidden);
    const list=socs.filter(s=>(!dist||s.district===dist)&&(!term||(s.name+' '+s.area).toLowerCase().includes(term)));
    const D=window.LM_DISTRICTS;
    setTimeout(()=>{
      const upd=()=>{ location.hash='#/admin/societies?'+new URLSearchParams({q:$('#sq').value,d:$('#sd').value}) };
      $('#sq').onkeydown=e=>{ if(e.key==='Enter') upd() }; $('#sd').onchange=upd;
      $('#sadd').onsubmit=async e=>{ e.preventDefault(); const f=new FormData(e.target); const name=f.get('name').trim(); if(!name) return;
        await Store.set('customSocieties','c'+Date.now().toString(36),{name, area:f.get('area').trim(), district:f.get('district'), units:+f.get('units')||null, createdAt:Date.now()});
        LM.invalidateSocieties(); toast('Added '+name); window.LM_route() };
      $$('[data-hide]').forEach(b=>b.onclick=async()=>{ const s=socs.byKey[b.dataset.hide]; if(!await ask('Hide "'+s.name+'" from the customer dropdown?','Hide')) return;
        if(s.custom) await Store.del('customSocieties',s.key); else await Store.set('communityOverrides',s.key,{hidden:true,name:s.name}); LM.invalidateSocieties(); window.LM_route() });
      $$('[data-unhide]').forEach(b=>b.onclick=async()=>{ await Store.set('communityOverrides',b.dataset.unhide,{hidden:false}); LM.invalidateSocieties(); window.LM_route() });
      $('#simp').onchange=async e=>{ const file=e.target.files[0]; if(!file) return; const text=await file.text();
        const rows=parseCSV(text); if(!rows.length) return toast('Empty file');
        const head=rows[0].map(h=>h.toLowerCase()); const ni=head.findIndex(h=>h.includes('project name')||h==='name'), di=head.findIndex(h=>h.includes('district')), li=head.findIndex(h=>h.includes('location')||h==='area'), ui=head.findIndex(h=>h.includes('no.of')||h.includes('units'));
        if(ni<0) return toast('Need a "Project Name" or "Name" column');
        const have=new Set(socs.map(s=>s.name.toLowerCase()+'|'+s.district)); let n=0;
        for(const r of rows.slice(1)){ const name=(r[ni]||'').trim(); if(!name) continue; const district=(r[di]||'').trim();
          let area=(r[li]||'').trim(); const m=area.match(/ at ([^,;]+)/i); if(m) area=m[1].trim(); if(/^(hyderabad|ranga reddy|sangareddy|medchal)/i.test(area)) area='';
          const k=name.toLowerCase()+'|'+district; if(have.has(k)) continue; have.add(k);
          await Store.set('customSocieties','c'+Date.now().toString(36)+n,{name,area,district,units:parseInt(r[ui])||null,createdAt:Date.now()}); n++; }
        LM.invalidateSocieties(); toast(n+' new societies imported'); window.LM_route() };
    });
    return `<h2>Societies</h2><p class="sub">${socs.length.toLocaleString('en-IN')} communities in the customer dropdown (from your RERA sheet + ones you add).</p>
      <form class="panel" id="sadd"><h3>Add a community</h3><div class="grid2"><div class="fg"><label class="l">Name</label><input class="inp" name="name" required></div><div class="fg"><label class="l">Area / locality</label><input class="inp" name="area"></div>
        <div class="fg"><label class="l">District</label><select class="inp" name="district">${D.map(d=>`<option>${d}</option>`).join('')}</select></div><div class="fg"><label class="l">No. of flats / villas</label><input class="inp" name="units" type="number"></div></div>
        <div class="flex"><button class="btn btn-dark btn-sm">Add</button><label class="btn btn-line btn-sm" style="cursor:pointer">Import CSV (RERA format)<input type="file" id="simp" accept=".csv,text/csv" class="hide"></label><span class="small muted">Save your Excel as CSV with columns Project Name, District, Location.</span></div></form>
      <div class="panel"><div class="toolbar"><input class="inp" id="sq" placeholder="Search (Enter)" value="${esc(term)}"><select class="inp" id="sd"><option value="">All districts</option>${D.map(d=>`<option ${d===dist?'selected':''}>${d}</option>`).join('')}</select><span class="small muted">${list.length.toLocaleString('en-IN')} shown</span></div>
        <table class="tbl"><tr><th>Name</th><th>Area</th><th>District</th><th>Target</th><th></th></tr>
        ${list.slice(0,200).map(s=>`<tr><td>${esc(s.name)}${s.custom?' <span class="badge">added</span>':''}</td><td>${esc(s.area)}</td><td>${esc(s.district)}</td><td>${s.ov&&s.ov.targetKg?s.ov.targetKg+' kg':'<span class="muted">default</span>'}</td><td><button class="link" data-hide="${esc(s.key)}">hide</button></td></tr>`).join('')}</table>
        ${list.length>200?`<p class="small muted">Showing first 200 — search to narrow.</p>`:''}</div>
      ${hidden.length?`<div class="panel"><h3>Hidden communities</h3><table class="tbl">${hidden.map(h=>`<tr><td>${esc(h.name||h.id)}</td><td><button class="link" data-unhide="${esc(h.id)}">show again</button></td></tr>`).join('')}</table></div>`:''}`;
  }
  function parseCSV(t){ const rows=[]; let r=[],f='',q=false; for(let i=0;i<t.length;i++){ const c=t[i];
    if(q){ if(c=='"'){ if(t[i+1]=='"'){f+='"';i++} else q=false } else f+=c }
    else if(c=='"') q=true; else if(c==','||c=='\t'){ r.push(f); f='' } else if(c=='\n'){ r.push(f); rows.push(r); r=[]; f='' } else if(c!='\r') f+=c }
    if(f||r.length){ r.push(f); rows.push(r) } return rows }

  /* ---------- Requests ---------- */
  async function requests(){
    const list=(await Store.list('requests')).sort((a,b)=>b.createdAt-a.createdAt);
    setTimeout(()=>$$('[data-rq]').forEach(s=>s.onchange=async()=>{ await Store.set('requests',s.dataset.rq,{status:s.value}); toast('Updated') }));
    return `<h2>Community requests</h2><p class="sub">Submissions from the "Bring Let's Meat to your community" form.</p>
      <div class="panel"><table class="tbl"><tr><th>When</th><th>Community</th><th>Flats</th><th>Area</th><th>WhatsApp admin</th><th>Interested</th><th>Status</th></tr>
      ${list.map(r=>`<tr><td>${ago(r.createdAt)}</td><td>${esc(r.community)}</td><td>${r.flats||''}</td><td>${esc(r.area)}</td><td>${esc(r.admin)}</td><td>${r.interested||''}</td>
        <td><select class="inp" data-rq="${esc(r.id)}" style="padding:6px 10px">${['new','contacted','onboarded','rejected'].map(s=>`<option ${s===r.status?'selected':''}>${s}</option>`).join('')}</select></td></tr>`).join('')||'<tr><td colspan=7 class="muted">No requests yet.</td></tr>'}</table></div>`;
  }

  /* ---------- Customers ---------- */
  async function customers(q){
    const term=(q.get('q')||'').toLowerCase();
    const list=(await Store.list('users')).filter(u=>!term||[u.name,u.email,u.phone,u.societyName,u.flat,u.district].join(' ').toLowerCase().includes(term)).sort((a,b)=>(b.createdAt||0)-(a.createdAt||0));
    setTimeout(()=>{
      $('#cq').onkeydown=e=>{ if(e.key==='Enter') location.hash='#/admin/customers?q='+encodeURIComponent($('#cq').value) };
      $('#cexp').onclick=()=>csv([['Name','Email','Phone','Community','Flat','District']].concat(list.map(u=>[u.name,u.email,u.phone,u.societyName,u.flat,u.district||''])),'customers.csv');
    });
    return `<h2>Customers</h2><p class="sub">${list.length} registered customers</p>
      <div class="panel"><div class="toolbar"><input class="inp" id="cq" placeholder="Search name, phone, community… (Enter)" value="${esc(term)}"><button class="btn btn-line btn-sm" id="cexp">Export CSV</button></div>
      <table class="tbl"><tr><th>Name</th><th>Contact</th><th>Community / Address</th><th>Status</th></tr>
      ${list.map(u=>`<tr><td><b>${esc(u.name||u.waProfileName||'Customer')}</b>${u.source==='whatsapp'?' <span class="badge">WhatsApp</span>':''}</td><td>${u.email?`${esc(u.email)}<br>`:''}<small>${esc(u.phone||'')}</small></td><td>${esc(u.societyName||'—')}<br><small class="muted">${esc([u.flat,u.district].filter(Boolean).join(', '))}</small></td><td>${u.blocked?'<span class="badge cancelled">Blocked</span>':'<span class="badge confirmed">Active</span>'}</td></tr>`).join('')||'<tr><td colspan=4 class="muted">No customers yet.</td></tr>'}</table></div>`;
  }

  /* ---------- Blog ---------- */
  async function blog(q){
    const posts=await LM.posts(true); const editId=q.get('edit'); const p=editId==='new'?{title:'',excerpt:'',body:'',cover:'',published:false}:posts.find(x=>x.id===editId);
    setTimeout(()=>{
      if(p){ $('#bform').onsubmit=async e=>{ e.preventDefault(); const f=new FormData(e.target);
        // make sure demo seed posts exist as real docs before editing
        for(const x of posts) if(!(await Store.get('posts',x.id))) await Store.set('posts',x.id,x,false);
        const title=f.get('title').trim(); const slug=(f.get('slug').trim()||title).toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
        const id=editId==='new'?slug+'-'+Date.now().toString(36).slice(-4):editId;
        await Store.set('posts',id,{title,slug,excerpt:f.get('excerpt'),body:f.get('body'),cover:f.get('cover'),published:f.get('published')==='on',createdAt:p.createdAt||Date.now(),updatedAt:Date.now()});
        await Store.set('settings','seeded',{at:Date.now()}); toast('Post saved'); location.hash='#/admin/blog' };
        const del=$('#bdel'); del&&(del.onclick=async()=>{ if(await ask('Delete this post?','Delete')){ await Store.del('posts',editId); location.hash='#/admin/blog' } }); }
    });
    if(p) return `<h2>${editId==='new'?'New post':'Edit post'}</h2><p class="sub"><a href="#/admin/blog">← all posts</a></p>
      <form class="panel" id="bform"><div class="fg"><label class="l">Title</label><input class="inp" name="title" required value="${esc(p.title)}"></div>
        <div class="grid2"><div class="fg"><label class="l">URL slug (optional)</label><input class="inp" name="slug" value="${esc(p.slug||'')}"></div><div class="fg"><label class="l">Cover image URL</label><input class="inp" name="cover" value="${esc(p.cover||'')}" placeholder="assets/curry.jpg or https://…"></div></div>
        <div class="fg"><label class="l">Short summary</label><input class="inp" name="excerpt" value="${esc(p.excerpt)}"></div>
        <div class="fg"><label class="l">Post (blank line = new paragraph)</label><textarea class="inp" name="body" style="min-height:280px">${esc(p.body)}</textarea></div>
        <label class="switch"><input type="checkbox" name="published" ${p.published?'checked':''}> Published</label>
        <div class="flex mt2"><button class="btn btn-dark">Save</button>${editId!=='new'?'<button type="button" class="link" id="bdel">Delete</button>':''}</div></form>`;
    return `<h2>Blog</h2><p class="sub">Posts appear on the home page and in the Journal.</p><a class="btn btn-gold btn-sm" href="#/admin/blog?edit=new">+ New post</a>
      <div class="panel mt2"><table class="tbl"><tr><th>Title</th><th>Date</th><th>Status</th><th></th></tr>${posts.map(x=>`<tr><td>${esc(x.title)}</td><td>${new Date(x.createdAt||Date.now()).toLocaleDateString('en-IN')}</td><td>${x.published?'<span class="badge delivered">published</span>':'<span class="badge">draft</span>'}</td><td><a class="link" href="#/admin/blog?edit=${esc(x.id)}">edit</a></td></tr>`).join('')}</table></div>`;
  }

  /* ---------- Image upload helper: resize in browser, store in Firestore 'media' ---------- */
  async function fileToDataURL(file, max=1600){
    const img = await new Promise((res,rej)=>{ const i=new Image(); i.onload=()=>res(i); i.onerror=()=>rej(new Error('Not an image')); i.src=URL.createObjectURL(file) });
    let w=img.naturalWidth, h=img.naturalHeight; const r=Math.min(1, max/Math.max(w,h)); w=Math.round(w*r); h=Math.round(h*r);
    const c=document.createElement('canvas'); c.width=w; c.height=h; c.getContext('2d').drawImage(img,0,0,w,h);
    let q=.82, url=c.toDataURL('image/jpeg',q);
    while (url.length > 900000 && q > .4){ q-=.1; url=c.toDataURL('image/jpeg',q) }
    if (url.length > 900000) throw new Error('Image too large even after compressing. Try a smaller photo.');
    return url;
  }
  async function saveImage(key, file){
    const data = await fileToDataURL(file);
    await Store.set('media', key, { data, updatedAt: Date.now() }, false);
    return 'media:'+key+'?'+Date.now();
  }
  window.LM_saveImage = saveImage;

  /* ---------- Website content ---------- */
  async function content(){
    const saved = await Store.get('settings','content') || {};
    const C = await LM.content(true);
    const schema = window.LM_CONTENT_SCHEMA;
    setTimeout(()=>{
      $$('.cgroup form').forEach(f=>f.onsubmit=async e=>{
        e.preventDefault(); const d={};
        $$('[data-ck]',f).forEach(inp=>{ d[inp.dataset.ck]=inp.value });
        await Store.set('settings','content',d); LM.invalidateContent(); toast('Saved — live on the website');
      });
      $$('[data-img]').forEach(inp=>inp.onchange=async()=>{
        const key=inp.dataset.img, file=inp.files[0]; if(!file) return;
        try{ toast('Uploading…'); const ref=await saveImage('content_'+key, file); await Store.set('settings','content',{[key]:ref}); LM.invalidateContent();
          const c=await LM.content(true); $('#prev_'+key).src=c[key]; toast('Image updated') }catch(err){ toast(err.message) }
      });
      $$('[data-imgreset]').forEach(b=>b.onclick=async()=>{ const key=b.dataset.imgreset; await Store.set('settings','content',{[key]:LM.contentDefaults()[key]}); LM.invalidateContent(); $('#prev_'+key).src=LM.contentDefaults()[key]; toast('Back to original image') });
      $$('[data-greset]').forEach(b=>b.onclick=async()=>{ if(!await ask('Reset every text in "'+b.dataset.greset+'" to the original wording?','Reset')) return;
        const g=schema.find(x=>x.group===b.dataset.greset); const d={}; g.fields.forEach(([k,,t,v])=>{ if(t!=='image') d[k]=v }); await Store.set('settings','content',d); LM.invalidateContent(); window.LM_route() });
    });
    const field = ([k,label,type]) => type==='image'
      ? `<div class="fg"><label class="l">${esc(label)}</label><div class="img-field"><img id="prev_${k}" src="${esc(C[k])}" alt=""><label class="btn btn-line btn-sm" style="cursor:pointer">Upload new image<input type="file" accept="image/*" class="hide" data-img="${k}"></label>${saved[k]&&saved[k]!==LM.contentDefaults()[k]?`<button type="button" class="link" data-imgreset="${k}">use original</button>`:''}</div></div>`
      : type==='textarea'
        ? `<div class="fg"><label class="l">${esc(label)}</label><textarea class="inp" data-ck="${k}" style="min-height:90px">${esc(C[k])}</textarea></div>`
        : `<div class="fg"><label class="l">${esc(label)}</label><input class="inp" data-ck="${k}" value="${esc(C[k])}"></div>`;
    return `<h2>Website content</h2><p class="sub">Edit any text or photo customers see. Changes go live as soon as you press Save. Cut names, prices and photos are under <a href="#/admin/products">Cuts & prices</a>; blog posts under <a href="#/admin/blog">Blog</a>.</p>
      ${schema.map((g,i)=>`<details class="panel cgroup" ${i===0?'open':''}><summary>${esc(g.group)}</summary>
        <form class="mt2">${g.fields.map(field).join('')}
          <div class="flex"><button class="btn btn-dark btn-sm">Save ${esc(g.group.toLowerCase())}</button><button type="button" class="link" data-greset="${esc(g.group)}">reset wording</button><a class="link" href="#/" target="_blank">preview site ↗</a></div></form></details>`).join('')}`;
  }

  /* ---------- Settings ---------- */
  async function settings(){
    const {site}=await LM.settings();
    setTimeout(()=>{
      $('#sform').onsubmit=async e=>{ e.preventDefault(); const f=new FormData(e.target);
        await Store.set('settings','site',{ openDay:+f.get('openDay'), openHour:+f.get('openHour'), cutoffDay:+f.get('cutoffDay'), cutoffHour:+f.get('cutoffHour'), ordersOpen:f.get('ordersOpen')==='on' }); toast('Settings saved') };
      const r=$('#reset'); r&&(r.onclick=async()=>{ if(await ask('Erase ALL demo data in this browser?','Erase')){ await Store.resetDemo(); location.reload() } });
    });
    const days=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
    const opt=(sel)=>days.map((d,i)=>`<option value="${i}" ${i===sel?'selected':''}>${d}</option>`).join('');
    return `<h2>Site settings</h2><p class="sub">Order window, WhatsApp number and ordering switch. All website text and photos are in <a href="#/admin/content">Website content</a>.</p>
      <form class="panel" id="sform">
        <label class="switch"><input type="checkbox" name="ordersOpen" ${site.ordersOpen!==false?'checked':''}> Accepting orders</label>
        <h3 class="mt2">Order window</h3>
        <p class="small muted mt0">Ordering is now run manually over WhatsApp. These times are no longer shown on the website and nothing is blocked automatically.</p>
        <div class="grid2"><div class="fg"><label class="l">Orders open on</label><select class="inp" name="openDay">${opt(site.openDay??5)}</select></div>
          <div class="fg"><label class="l">Opening hour (0–23)</label><input class="inp" name="openHour" type="number" min="0" max="23" value="${site.openHour??6}"></div>
          <div class="fg"><label class="l">Orders close on</label><select class="inp" name="cutoffDay">${opt(site.cutoffDay)}</select></div>
          <div class="fg"><label class="l">Closing hour (0–23)</label><input class="inp" name="cutoffHour" type="number" min="0" max="23" value="${site.cutoffHour}"></div></div>
        <h3 class="mt2">WhatsApp</h3>
        <div class="fg"><label class="l">Business WhatsApp number (91 + 10 digits)</label><input class="inp" value="${esc(CFG.whatsappNumber)}" readonly><p class="help">Official number used by every "Order on WhatsApp" button. It is set in <code>frontend/js/config.js</code>.</p></div>
        <button class="btn btn-dark">Save settings</button></form>
      ${Store.mode==='demo'?`<div class="panel"><h3>Demo data</h3><p class="small muted">Wipes orders, customers and settings stored in this browser.</p><button class="btn btn-line btn-sm" id="reset">Reset demo data</button></div>`:''}`;
  }

  async function security(){
    const procInfo = await Store.getProcurementAccount().catch(()=>({}));
    setTimeout(()=>{
      $('#pwf').onsubmit=async e=>{ e.preventDefault(); const f=new FormData(e.target);
        if(f.get('n1')!==f.get('n2')) return toast('New passwords do not match'); if(f.get('n1').length<10) return toast('Use at least 10 characters');
        try{ await Store.changeAdminPassword(f.get('old'),f.get('n1')); toast('Password changed'); e.target.reset() }catch(err){ toast(err.message) } };
      $('#procf').onsubmit=async e=>{ e.preventDefault(); const f=new FormData(e.target);
        try{ await Store.setProcurementAccount(f.get('email'),f.get('pw')); toast('Procurement login saved'); window.LM_route() }catch(err){ toast(err.message) } };
    });
    return `<h2>Admin & team passwords</h2><p class="sub">Signed in as <b>${esc(Store.user?.email || CFG.adminEmail)}</b>.</p>
      <div class="grid2" style="align-items:start">
        <form class="panel" id="pwf"><h3>Admin password</h3><div class="fg"><label class="l">Current password</label><input class="inp" name="old" type="password" required></div>
        <div class="fg"><label class="l">New password</label><input class="inp" name="n1" type="password" required minlength="10"></div>
        <div class="fg"><label class="l">Repeat new password</label><input class="inp" name="n2" type="password" required></div><button class="btn btn-dark">Change password</button></form>
        <form class="panel" id="procf"><h3>Procurement team login</h3><p class="small muted mt0">Portal URL: <a href="#/procurement" target="_blank">#/procurement ↗</a>${procInfo?.configured?` · Current: <b>${esc(procInfo.email)}</b>`:' · Not configured yet'}</p>
        <div class="fg"><label class="l">Procurement email</label><input class="inp" name="email" type="email" required value="${esc(procInfo?.email||'')}" placeholder="procurement@letsmeat.club"></div>
        <div class="fg"><label class="l">Password (min 6 chars)</label><input class="inp" name="pw" type="password" required minlength="6"></div><button class="btn btn-dark">Save procurement login</button></form>
      </div>`;
  }

  /* ---------- Payments ---------- */
  async function payments(q){
    const all = (await Store.list('orders')).sort((a,b)=>(b.createdAt||0)-(a.createdAt||0));
    const st = q.get('st')||'all', term = (q.get('q')||'').toLowerCase();
    const list = all.filter(o=>{
      const ps = payStatus(o);
      return (st==='all' || ps===st) && (!term || [o.name,o.phone,o.societyName,o.id,o.payment?.paymentId,o.payment?.razorpayLinkId].join(' ').toLowerCase().includes(term));
    });
    const paidSum = all.filter(o=>payStatus(o)==='paid' && o.status!=='cancelled').reduce((s,o)=>s+Number(o.total||0),0);
    const pendSum = all.filter(o=>payStatus(o)==='pending' && o.status!=='cancelled').reduce((s,o)=>s+Number(o.total||0),0);
    const codSum = all.filter(o=>payStatus(o)==='cod' && o.status!=='cancelled').reduce((s,o)=>s+Number(o.total||0),0);
    setTimeout(()=>{
      $('#pst').onchange=e=>location.hash='#/admin/payments?'+new URLSearchParams({st:e.target.value,q:term});
      $('#pq').onkeydown=e=>{if(e.key==='Enter') location.hash='#/admin/payments?'+new URLSearchParams({st,q:e.target.value})};
    });
    return `<h2>Payments</h2><p class="sub">${all.length} orders · all user payments recorded via Razorpay, WhatsApp, and COD.</p>
      <div class="kpis">
        <div class="kpi"><span>Paid total</span><b>${rs(paidSum)}</b></div>
        <div class="kpi"><span>Pending payment</span><b>${rs(pendSum)}</b></div>
        <div class="kpi"><span>Cash on delivery</span><b>${rs(codSum)}</b></div>
      </div>
      <div class="panel"><div class="toolbar"><select class="inp" id="pst" style="width:auto"><option value="all" ${st==='all'?'selected':''}>All statuses</option><option value="paid" ${st==='paid'?'selected':''}>Paid</option><option value="pending" ${st==='pending'?'selected':''}>Pending</option><option value="cod" ${st==='cod'?'selected':''}>COD</option></select>
        <input class="inp" id="pq" placeholder="Search customer, phone, payment ID (Enter)" value="${esc(term)}" style="max-width:300px"></div>
        <div style="overflow:auto"><table class="tbl"><tr><th>Date</th><th>Order</th><th>Customer</th><th>Cut</th><th>Amount</th><th>Method</th><th>Status</th><th>Payment ID</th></tr>
        ${list.map(o=>{
          const ps = payStatus(o);
          const pid = o.payment?.paymentId || o.payment?.razorpayLinkId || '—';
          return `<tr><td><small>${ago(o.createdAt||Date.now())}</small></td><td><b>#${esc(o.id.slice(-6).toUpperCase())}</b></td><td>${esc(o.name)}<br><small class="muted">${esc(o.phone)}</small></td><td>${esc(o.productName)} × ${kg(o.weightKg)}</td><td><b>${rs(o.total)}</b></td><td><span class="badge">${esc(o.payment?.method||o.source||'—')}</span></td><td><span class="badge" style="${ps==='paid'?'background:#E6F6EC;color:#146C2E':'background:#FDECEC;color:#B3261E'}">${esc(ps==='paid'?'paid':'not paid ('+ps+')')}</span></td><td><small>${esc(pid)}</small></td></tr>`;
        }).join('') || '<tr><td colspan="8" class="muted">No payments match.</td></tr>'}</table></div></div>`;
  }

  /* ---------- Procurement Portal (#/procurement) ---------- */
  const PROC_STATUSES = ['out_for_delivery', 'delivered', 'cancelled'];
  async function renderProcurement(q){
    if(!Store.isProcurement() && !Store.isAdmin()){
      document.body.classList.add('is-admin');
      app().innerHTML = `<div class="center-card"><div class="modal">
        <div class="brand" style="margin-bottom:22px"><img class="logo" src="assets/logo.png" alt="${esc(CFG.brand)}"><span><b>${esc(CFG.brand)} Procurement</b><small>Team access</small></span></div>
        <form id="pl"><div class="fg"><label class="l">Procurement email</label><input class="inp" name="email" type="email" required placeholder="procurement@letsmeat.club"></div>
        <div class="fg"><label class="l">Password</label><input class="inp" name="pw" type="password" required></div>
        <p class="err hide" id="perr"></p><button class="btn btn-dark btn-block">Sign in</button></form>
        <p class="small muted mt2"><a href="#/">← Back to site</a></p></div></div>`;
      $('#pl').onsubmit = async e=>{
        e.preventDefault(); const f=new FormData(e.target);
        try{ await Store.signInProcurement(f.get('email'), f.get('pw')); window.LM_route() }
        catch(err){ const x=$('#perr'); x.textContent=err.message; x.classList.remove('hide') }
      };
      return;
    }
    document.body.classList.add('is-admin');
    const {site} = await LM.settings(); const defWk = LM.weekendKey(site);
    const isDone = s => s==='delivered' || s==='cancelled';
    const all = (await Store.list('orders')).filter(o=>o.status!=='pending_payment').sort((a,b)=>(isDone(a.status)-isDone(b.status))||((b.createdAt||0)-(a.createdAt||0)));
    const wks = [...new Set([defWk, ...all.map(o=>o.weekend).filter(Boolean)])].sort().reverse();
    const wk = q.get('wk') || defWk, st = q.get('st') || 'all';
    const list = all.filter(o=>(wk==='all'||o.weekend===wk) && (st==='all'||o.status===st));
    const live = list.filter(o=>o.status!=='cancelled');
    const byCut = {}; live.forEach(o=>{ const c=byCut[o.productName]=byCut[o.productName]||{kg:0,n:0}; c.kg+=Number(o.weightKg); c.n++; });
    const pendCnt = list.filter(o=>o.status==='confirmed'||o.status==='paid').length;
    const outCnt = list.filter(o=>o.status==='out_for_delivery').length;
    const delivCnt = list.filter(o=>o.status==='delivered').length;
    const totalDoneCnt = all.filter(o=>o.status==='delivered').length;
    app().innerHTML = `<div class="wrap" style="padding:28px 24px 64px">
      <div class="flex" style="justify-content:space-between;align-items:center;margin-bottom:18px">
        <div class="brand"><img class="logo" src="assets/logo.png" alt="${esc(CFG.brand)}" style="height:40px"><span><b>Procurement Portal</b><small>${esc(Store.user?.email||'')}</small></span></div>
        <div class="flex"><button class="btn btn-line btn-sm" id="pcsv">Packing CSV</button><button class="btn btn-dark btn-sm" id="pout">Sign out</button></div>
      </div>
      <div class="kpis">
        <div class="kpi"><span>Orders pending</span><b>${pendCnt}</b></div>
        <div class="kpi"><span>Out for delivery</span><b>${outCnt}</b></div>
        <div class="kpi"><span>Orders delivered</span><b>${delivCnt}</b></div>
        <div class="kpi"><span>Total orders done</span><b>${totalDoneCnt}</b><small class="muted">All-time delivered</small></div>
      </div>
      <div class="panel"><h3>Procurement sheet — by cut</h3>${Object.keys(byCut).length?`<table class="tbl"><tr><th>Cut</th><th>Orders</th><th>Total weight</th></tr>${Object.entries(byCut).map(([n,c])=>`<tr><td>${esc(n)}</td><td>${c.n}</td><td>${kg(c.kg)}</td></tr>`).join('')}</table>`:'<p class="muted">No confirmed orders yet.</p>'}</div>
      <div class="panel"><div class="toolbar">
        <select class="inp" id="pwk" style="width:auto"><option value="all">All Sundays</option>${wks.map(w=>`<option value="${w}" ${w===wk?'selected':''}>${LM.fmtSunday(w)}</option>`).join('')}</select>
        <select class="inp" id="pst" style="width:auto"><option value="all">All statuses</option>${['confirmed','paid',...PROC_STATUSES].map(s=>`<option value="${s}" ${s===st?'selected':''}>${s}</option>`).join('')}</select>
      </div>
      <div style="overflow:auto"><table class="tbl"><tr><th>Order</th><th>Customer</th><th>Community / Flat</th><th>Cut</th><th>Weight</th><th>Payment</th><th>Status</th></tr>
      ${list.map(o=>{const ps=payStatus(o); return `<tr><td><b>#${esc(o.id.slice(-6).toUpperCase())}</b><br><small class="muted">${LM.fmtSunday(o.weekend)}</small></td>
        <td><b>${esc(o.name)}</b><br><small>${esc(o.phone)}</small></td><td>${esc(o.societyName)}<br><small class="muted">Flat ${esc(o.flat)}</small></td>
        <td>${esc(o.productName)}</td><td><b>${kg(o.weightKg)}</b></td>
        <td><span class="badge" style="${ps==='paid'?'background:#E6F6EC;color:#146C2E':'background:#FDECEC;color:#B3261E'}">${esc(ps==='paid'?'paid':'not paid ('+ps+')')}</span></td>
        <td><select class="inp" style="padding:6px 10px;width:auto" data-pst="${o.id}">${!PROC_STATUSES.includes(o.status)?`<option value="${esc(o.status)}" selected>${esc(o.status)}</option>`:''}${PROC_STATUSES.map(s=>`<option value="${s}" ${s===o.status?'selected':''}>${s}</option>`).join('')}</select></td></tr>`;}).join('') || '<tr><td colspan="7" class="muted">No confirmed orders match.</td></tr>'}</table></div></div>
    </div>`;
    $('#pout').onclick = async()=>{ await Store.signOut(); location.hash='#/procurement' };
    $('#pcsv').onclick = ()=>packingReport(list, wk);
    $('#pwk').onchange = e=>location.hash='#/procurement?'+new URLSearchParams({wk:e.target.value,st});
    $('#pst').onchange = e=>location.hash='#/procurement?'+new URLSearchParams({wk,st:e.target.value});
    $$('[data-pst]').forEach(s=>s.onchange=async()=>{ await Store.set('orders', s.dataset.pst, {status:s.value}); toast('Status updated to '+s.value); window.LM_route() });
  }

  const VIEWS={dashboard,whatsapp,content,orders,payments,community,products,societies,customers,settings,security};
  window.LM_Admin = { renderProcurement, async render(tab,q){
    if(!Store.isAdmin()) return login();
    const v=VIEWS[tab]||dashboard; layout(tab,'<p class="muted">Loading…</p>');
    try{ $('#amain').innerHTML = await v(q) }catch(e){ console.error(e); $('#amain').innerHTML=`<h2>Error</h2><p class="muted">${esc(e.message)}</p>` }
  }};
})();
