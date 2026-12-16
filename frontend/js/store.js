/* Data layer: one API, three backends (browser demo / Firebase / MongoDB + Express). */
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
      async resetDemo(){ localStorage.removeItem(KEY); load(); }
    };
  }

  /* ---------------- FIREBASE ---------------- */
  function FirebaseBackend(conf){
    let fs, auth, FV;
    const loadScript = src => new Promise((res,rej)=>{ const s=document.createElement('script'); s.src=src; s.onload=res; s.onerror=()=>rej(new Error('Could not load '+src)); document.head.appendChild(s) });
    return {
      mode:'firebase',
      async init(){
        const v='10.12.2', base='https://www.gstatic.com/firebasejs/'+v+'/';
        await loadScript(base+'firebase-app-compat.js');
        await loadScript(base+'firebase-auth-compat.js');
        await loadScript(base+'firebase-firestore-compat.js');
        firebase.initializeApp(conf);
        fs = firebase.firestore(); auth = firebase.auth(); FV = firebase.firestore.FieldValue;
        await new Promise(res=>{
          let first=true;
          auth.onAuthStateChanged(u=>{
            const pid=(u&&u.providerData[0]||{}).providerId;
            const phone = u ? (u.phoneNumber || (u.uid.startsWith('wa_') ? '+'+u.uid.slice(3) : '')) : '';
            currentUser = u ? { uid:u.uid, email:(u.email||'').toLowerCase(), phone, name:u.displayName||'', photo:u.photoURL,
              provider: pid==='password' ? 'password' : pid==='google.com' ? 'google' : 'phone' } : null;
            emit(); if(first){ first=false; res() }
          });
        });
      },
      async get(c,id){ const s=await fs.collection(c).doc(id).get(); return s.exists ? {id:s.id,...s.data()} : null },
      async list(c){ const s=await fs.collection(c).get(); return s.docs.map(d=>({id:d.id,...d.data()})) },
      async where(c,f,v){ const s=await fs.collection(c).where(f,'==',v).get(); return s.docs.map(d=>({id:d.id,...d.data()})) },
      async set(c,id,data,merge=true){ await fs.collection(c).doc(id).set(data,{merge}); return id },
      async add(c,data){ const r=await fs.collection(c).add(data); return r.id },
      async del(c,id){ await fs.collection(c).doc(id).delete() },
      async incr(c,id,field,n){ await fs.collection(c).doc(id).set({[field]:FV.increment(n)},{merge:true}) },
      async signInGoogle(){ const p=new firebase.auth.GoogleAuthProvider(); p.setCustomParameters({prompt:'select_account'}); await auth.signInWithPopup(p); return currentUser },
      async signInAdmin(email,pw){
        if(email.trim().toLowerCase() !== CFG.adminEmail.toLowerCase()) throw new Error('This email is not an admin account.');
        try{ await auth.signInWithEmailAndPassword(email.trim(),pw) }
        catch(e){ throw new Error(e.code==='auth/invalid-credential'||e.code==='auth/wrong-password' ? 'Wrong email or password.' : e.message) }
        return currentUser;
      },
      async changeAdminPassword(oldPw,newPw){
        const u=auth.currentUser; const cred=firebase.auth.EmailAuthProvider.credential(u.email,oldPw);
        await u.reauthenticateWithCredential(cred); await u.updatePassword(newPw);
      },
      _conf:null,
      async sendOtp(phone){
        const wa = CFG.whatsappOtp && CFG.whatsappOtp.endpoint;
        if (wa){
          const r = await fetch(wa.replace(/\/$/,'')+'/sendOtp',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({phone:'91'+phone})});
          const j = await r.json().catch(()=>({}));
          if(!r.ok) throw new Error(j.error||'Could not send the WhatsApp code. Try again.');
          return { channel:'whatsapp' };
        }
        // Fallback: Firebase SMS OTP (needs Phone sign-in enabled in Firebase)
        if(!this._rc){ this._rc = new firebase.auth.RecaptchaVerifier('recaptcha-box',{size:'invisible'}) }
        try{ this._conf = await auth.signInWithPhoneNumber('+91'+phone, this._rc) }
        catch(e){ try{ this._rc.clear() }catch(_){}; this._rc=null; throw new Error(e.code==='auth/too-many-requests'?'Too many attempts. Try again later.':(e.message||'Could not send code')) }
        return { channel:'sms' };
      },
      async verifyOtp(phone, code){
        const wa = CFG.whatsappOtp && CFG.whatsappOtp.endpoint;
        if (wa){
          const r = await fetch(wa.replace(/\/$/,'')+'/verifyOtp',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({phone:'91'+phone, code:String(code).trim()})});
          const j = await r.json().catch(()=>({}));
          if(!r.ok || !j.token) throw new Error(j.error||'Wrong code. Please try again.');
          await auth.signInWithCustomToken(j.token); return currentUser;
        }
        if(!this._conf) throw new Error('Please request a new code.');
        try{ await this._conf.confirm(String(code).trim()) }catch(e){ throw new Error('Wrong code. Please try again.') }
        return currentUser;
      },
      async signOut(){ await auth.signOut() },
      async resetDemo(){}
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
      async changeAdminPassword(oldPw,newPw){ await api('/auth/admin/password',{method:'POST',body:JSON.stringify({oldPassword:oldPw,newPassword:newPw})}) },
      async sendOtp(phone){ return api('/auth/otp/send',{method:'POST',body:JSON.stringify({phone})}) },
      async verifyOtp(phone,code){ currentUser=await api('/auth/otp/verify',{method:'POST',body:JSON.stringify({phone,code})}); emit(); return currentUser },
      async signOut(){ await api('/auth/logout',{method:'POST'}); currentUser=null; emit() },
      async placeOrder(order){ return api('/orders',{method:'POST',body:JSON.stringify(order)}) },
      async resetDemo(){ return }
    };
  }

  const backend = (CFG.mongo && CFG.mongo.apiBase)
    ? MongoBackend(CFG.mongo)
    : CFG.firebase
      ? FirebaseBackend(CFG.firebase)
      : DemoBackend();
  Object.defineProperty(backend, 'user', { get(){ return currentUser } });
  window.Store = Object.assign(backend, {
    uid,
    isAdmin(){ return !!currentUser && currentUser.email === CFG.adminEmail.toLowerCase() && currentUser.provider==='password' },
    onAuth(f){ listeners.push(f) }
  });
})();
