/* Data layer: one API, two backends (MongoDB + Express / browser demo). */
(function(){
  const CFG = window.LM_CONFIG;
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2,8);
  const listeners = [];
  let currentUser = null;
  const emit = () => listeners.forEach(f => { try{ f(currentUser) }catch(e){ console.error(e) } });

  async function sha256(s){
    if (window.crypto && crypto.subtle){
      const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
      return [...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,'0')).join('');
    }
    throw new Error('Secure context required');
  }

  /* ---------------- DEMO (localStorage) ---------------- */
  function DemoBackend(){
    const KEY='lm_db_v1', AKEY='lm_auth_v1';
    let db;
    const load = () => { try{ db = JSON.parse(localStorage.getItem(KEY)) || {} }catch(e){ db = {} } };
    const save = () => { try{ localStorage.setItem(KEY, JSON.stringify(db)) }catch(e){} };
    load();
    const col = c => (db[c] = db[c] || {});
    const clone = o => o == null ? o : JSON.parse(JSON.stringify(o));
    return {
      mode:'demo',
      async init(){
        try{ currentUser = JSON.parse(localStorage.getItem(AKEY)) }catch(e){ currentUser=null }
        setTimeout(emit,0);
      },
      async get(c,id){ return clone(col(c)[id] ? {id, ...col(c)[id]} : null) },
      async list(c){ return Object.entries(col(c)).map(([id,d])=>({id,...clone(d)})) },
      async where(c,f,v){ return (await this.list(c)).filter(d=>d[f]===v) },
      async set(c,id,data,merge=true){ col(c)[id] = merge ? {...(col(c)[id]||{}), ...clone(data)} : clone(data); save(); return id },
      async add(c,data){ const id=uid(); col(c)[id]=clone(data); save(); return id },
      async del(c,id){ delete col(c)[id]; save() },
      async incr(c,id,field,n){ const d=col(c)[id]||{}; d[field]=(d[field]||0)+n; col(c)[id]=d; save() },
      async signInGoogle(){
        // Simulated Google account picker for demo mode
        const r = await window.LM_UI.demoGooglePicker();
        if(!r) return null;
        currentUser = { uid:'g_'+r.email.toLowerCase().replace(/[^a-z0-9]/g,'_'), email:r.email.toLowerCase(), name:r.name, provider:'google' };
        localStorage.setItem(AKEY, JSON.stringify(currentUser)); emit(); return currentUser;
      },
      async signInAdmin(email,pw){
        if(email.trim().toLowerCase() !== CFG.adminEmail.toLowerCase()) throw new Error('This email is not an admin account.');
        const stored = localStorage.getItem('lm_admin_pw') || CFG.demoAdminPasswordHash;
        if(await sha256(pw) !== stored) throw new Error('Wrong password.');
        currentUser = { uid:'admin', email:CFG.adminEmail, name:'Admin', provider:'password' };
        localStorage.setItem(AKEY, JSON.stringify(currentUser)); emit(); return currentUser;
      },
      async changeAdminPassword(oldPw,newPw){
        const stored = localStorage.getItem('lm_admin_pw') || CFG.demoAdminPasswordHash;
        if(await sha256(oldPw) !== stored) throw new Error('Current password is wrong.');
        localStorage.setItem('lm_admin_pw', await sha256(newPw));
      },
      _otp:null,
      async sendOtp(phone){
        const code = String(Math.floor(100000 + Math.random()*900000));
        this._otp = { phone, code, at: Date.now() };
        return { channel:'demo', demoCode: code };
      },
      async verifyOtp(phone, code){
        const o=this._otp;
        if(!o || o.phone!==phone) throw new Error('Please request a new code.');
        if(Date.now()-o.at > 10*60*1000) throw new Error('Code expired. Please resend.');
        if(String(code).trim()!==o.code) throw new Error('Wrong code. Please check and try again.');
        this._otp=null;
        currentUser = { uid:'p_91'+phone, phone:'+91'+phone, email:'', name:'', provider:'phone' };
        localStorage.setItem(AKEY, JSON.stringify(currentUser)); emit(); return currentUser;
      },
      async signOut(){ currentUser=null; localStorage.removeItem(AKEY); emit() },
      async replyWhatsapp(){ throw new Error('WhatsApp Cloud API is only available with the backend server.'); },
      async resetDemo(){ localStorage.removeItem(KEY); load(); }
    };
  }

  /* ---------------- MONGODB ---------------- */
  function MongoBackend(conf){
    const base=((conf&&conf.apiBase)||'/api').replace(/\/$/,'');
    async function api(path, options={}){
      const r=await fetch(base+path,{credentials:'include',headers:{'Content-Type':'application/json',...(options.headers||{})},...options});
      const j=await r.json().catch(()=>null);
      if(!r.ok){
        const err=new Error(j?.error || 'Request failed');
        err.status=r.status;
        throw err;
      }
      return j;
    }
    return {
      mode:'mongo',
      async init(){
        currentUser=await api('/auth/me');
        setTimeout(emit,0);
      },
      async bootstrap(){
        const data=await api('/bootstrap');
        currentUser=data.user||null;
        setTimeout(emit,0);
        return data;
      },
      async get(c,id){
        try{ return await api('/db/'+encodeURIComponent(c)+'/'+encodeURIComponent(id)); }
        catch(e){ if(e.status===404) return null; throw e; }
      },
      async list(c){ return api('/db/'+encodeURIComponent(c)) },
      async where(c,f,v){
        if(typeof v==='string') return api('/db/'+encodeURIComponent(c)+'?field='+encodeURIComponent(f)+'&value='+encodeURIComponent(v));
        return (await this.list(c)).filter(d=>d[f]===v);
      },
      async set(c,id,data,merge=true){ const r=await api('/db/'+encodeURIComponent(c)+'/'+encodeURIComponent(id)+(merge?'':'?merge=false'),{method:'PUT',body:JSON.stringify(data)}); return (r&&r.id)||id },
      async add(c,data){ const r=await api('/db/'+encodeURIComponent(c),{method:'POST',body:JSON.stringify(data)}); return r.id },
      async del(c,id){ await api('/db/'+encodeURIComponent(c)+'/'+encodeURIComponent(id),{method:'DELETE'}) },
      async incr(c,id,field,n){ await api('/db/'+encodeURIComponent(c)+'/'+encodeURIComponent(id)+'/incr',{method:'POST',body:JSON.stringify({field,amount:n})}) },
      async signInGoogle(){ throw new Error('Google sign-in is not configured with MongoDB yet.') },
      async signInAdmin(email,pw){ currentUser=await api('/auth/admin/login',{method:'POST',body:JSON.stringify({email,password:pw})}); emit(); return currentUser },
      async signInProcurement(email,pw){ currentUser=await api('/auth/procurement/login',{method:'POST',body:JSON.stringify({email,password:pw})}); emit(); return currentUser },
      async getProcurementAccount(){ return api('/auth/admin/procurement') },
      async setProcurementAccount(email,pw){ return api('/auth/admin/procurement',{method:'POST',body:JSON.stringify({email,password:pw})}) },
      async changeAdminPassword(oldPw,newPw){ await api('/auth/admin/password',{method:'POST',body:JSON.stringify({oldPassword:oldPw,newPassword:newPw})}) },
      async sendOtp(phone){ return api('/auth/otp/send',{method:'POST',body:JSON.stringify({phone})}) },
      async verifyOtp(phone,code){ currentUser=await api('/auth/otp/verify',{method:'POST',body:JSON.stringify({phone,code})}); emit(); return currentUser },
      async signOut(){ await api('/auth/logout',{method:'POST'}); currentUser=null; emit() },
      async placeOrder(order){ return api('/orders',{method:'POST',body:JSON.stringify(order)}) },
      async adminCreateOrder(order){ return api('/admin/orders',{method:'POST',body:JSON.stringify(order)}) },
      async replyWhatsapp(convId,text){ return api('/admin/whatsapp/reply',{method:'POST',body:JSON.stringify({convId,text})}) },
      async resetDemo(){ return }
    };
  }

  const backend = (CFG.mongo && CFG.mongo.apiBase)
    ? MongoBackend(CFG.mongo)
    : DemoBackend();
  Object.defineProperty(backend, 'user', { get(){ return currentUser } });
  window.Store = Object.assign(backend, {
    uid,
    isAdmin(){ return !!currentUser && (currentUser.role==='admin' || (currentUser.email === CFG.adminEmail.toLowerCase() && currentUser.provider==='password')) },
    isProcurement(){ return !!currentUser && currentUser.role==='procurement' },
    onAuth(f){ listeners.push(f) }
  });
})();
