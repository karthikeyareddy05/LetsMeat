import 'dotenv/config';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import { MongoClient } from 'mongodb';

const app = express();
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT || 4173);
const mongoUri = process.env.MONGODB_URI;
const jwtSecret = process.env.JWT_SECRET || 'change-this-secret-before-production';
const adminEmail = (process.env.ADMIN_EMAIL || 'karthiknandireddy1@gmail.com').toLowerCase();

if (!mongoUri) {
  console.error('MONGODB_URI is required. Copy server/.env.example to server/.env and add your Atlas connection string.');
}

const client = mongoUri ? new MongoClient(mongoUri, { maxPoolSize: 10, minPoolSize: 0 }) : null;
let db;

app.use(express.json({ limit: '8mb' }));
app.use(cookieParser());

async function connect(){
  if (!client) throw new Error('MongoDB is not configured');
  await client.connect();
  db = client.db(process.env.MONGODB_DB || 'letsmeat');
  await db.collection('otpCodes').createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }).catch(()=>{});
}

function tokenUser(req){
  const token = req.cookies?.lm_session;
  if (!token) return null;
  try { return jwt.verify(token, jwtSecret); } catch { return null; }
}
function requireAdmin(req,res,next){
  const u = tokenUser(req);
  if (!u || u.role !== 'admin') return res.status(403).json({ error:'Admin access required.' });
  req.user=u; next();
}
function requireUser(req,res,next){
  const u=tokenUser(req);
  if (!u) return res.status(401).json({ error:'Please sign in.' });
  req.user=u; next();
}

app.get('/api/health', async (_req,res)=>{
  try { await db.command({ ping: 1 }); res.json({ ok:true, db:'mongodb', database:db.databaseName }); }
  catch(e){ res.status(503).json({ ok:false, error:e.message }); }
});

app.post('/api/auth/admin/login', async (req,res)=>{
  const email=String(req.body.email||'').trim().toLowerCase();
  const password=String(req.body.password||'');
  if (email !== adminEmail) return res.status(403).json({ error:'This email is not an admin account.' });
  const hash=crypto.createHash('sha256').update(password).digest('hex');
  const stored=process.env.ADMIN_PASSWORD_HASH || 'ff2d8a09d53abb94fe41f673c5341125ecc292c660d69a926ea1f38482e358b3';
  if (hash !== stored) return res.status(401).json({ error:'Wrong email or password.' });
  const u={ uid:'admin', email:adminEmail, name:'Admin', provider:'password', role:'admin' };
  res.cookie('lm_session', jwt.sign(u,jwtSecret,{expiresIn:'7d'}), { httpOnly:true, sameSite:'lax', secure:process.env.NODE_ENV==='production', maxAge:7*864e5 });
  res.json(u);
});

app.post('/api/auth/admin/password', requireAdmin, async (req,res)=>{
  const oldPw=String(req.body.oldPassword||''), newPw=String(req.body.newPassword||'');
  if (!newPw || newPw.length < 8) return res.status(400).json({ error:'New password must be at least 8 characters.' });
  const oldHash=crypto.createHash('sha256').update(oldPw).digest('hex');
  const stored=process.env.ADMIN_PASSWORD_HASH || 'ff2d8a09d53abb94fe41f673c5341125ecc292c660d69a926ea1f38482e358b3';
  if(oldHash!==stored) return res.status(401).json({ error:'Current password is wrong.' });
  process.env.ADMIN_PASSWORD_HASH=crypto.createHash('sha256').update(newPw).digest('hex');
  res.json({ ok:true });
});

app.post('/api/auth/otp/send', async (req,res)=>{
  const phone=String(req.body.phone||'').replace(/[^0-9]/g,'').slice(-10);
  if (!/^\d{10}$/.test(phone)) return res.status(400).json({ error:'Enter a valid 10-digit mobile number.' });
  const code=String(Math.floor(100000 + Math.random()*900000));
  await db.collection('otpCodes').updateOne({ phone }, { $set:{ code, expiresAt:new Date(Date.now()+10*60*1000), attempts:0 } }, { upsert:true });
  // Demo delivery only. Replace this block with WhatsApp/OTP provider delivery for production.
  res.json({ channel:'demo', demoCode:code });
});

app.post('/api/auth/otp/verify', async (req,res)=>{
  const phone=String(req.body.phone||'').replace(/[^0-9]/g,'').slice(-10);
  const code=String(req.body.code||'').trim();
  const otp=await db.collection('otpCodes').findOne({ phone });
  if (!otp || otp.expiresAt <= new Date()) return res.status(400).json({ error:'Code expired. Please resend.' });
  if (otp.attempts >= 5) return res.status(429).json({ error:'Too many wrong attempts. Please resend.' });
  if (otp.code !== code){ await db.collection('otpCodes').updateOne({ phone },{$inc:{attempts:1}}); return res.status(401).json({ error:'Wrong code. Please try again.' }); }
  await db.collection('otpCodes').deleteOne({ phone });
  const u={ uid:'p_91'+phone, phone:'+91'+phone, email:'', name:'', provider:'phone', role:'customer' };
  res.cookie('lm_session',jwt.sign(u,jwtSecret,{expiresIn:'30d'}),{httpOnly:true,sameSite:'lax',secure:process.env.NODE_ENV==='production',maxAge:30*864e5});
  res.json(u);
});

app.post('/api/auth/logout', (_req,res)=>{ res.clearCookie('lm_session'); res.json({ ok:true }); });
app.get('/api/auth/me', (req,res)=>res.json(tokenUser(req)||null));

const publicCollections=new Set(['settings','products','posts','media','progress','communityOverrides','customSocieties','societies']);
const customerCollections=new Set(['users','orders','walletTx','requests','settlements']);

function collectionGuard(req,res,next){
  const c=req.params.collection;
  if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(c)) return res.status(400).json({ error:'Invalid collection.' });
  const u=tokenUser(req);
  if (req.method==='GET' && publicCollections.has(c)) return next();
  if (u?.role==='admin') return next();
  if (customerCollections.has(c) && u) return next();
  return res.status(403).json({ error:'Not allowed.' });
}

app.use('/api/db/:collection', collectionGuard);
app.get('/api/db/:collection', async (req,res)=>{
  const docs=await db.collection(req.params.collection).find({}).toArray();
  res.json(docs.map(d=>{ const { _id,...rest}=d; return { id:String(_id), ...rest }; }));
});
app.get('/api/db/:collection/:id', async (req,res)=>{
  const d=await db.collection(req.params.collection).findOne({ _id:req.params.id });
  if (!d) return res.status(404).json(null); const {_id,...rest}=d; res.json({id:String(_id),...rest});
});
app.put('/api/db/:collection/:id', async (req,res)=>{
  const merge=req.query.merge !== 'false';
  const data={...req.body}; delete data.id; delete data._id;
  await db.collection(req.params.collection).updateOne({_id:req.params.id},merge?{$set:data}:{$set:data},{upsert:true});
  res.json({id:req.params.id});
});
app.post('/api/db/:collection', async (req,res)=>{
  const id=req.body.id || crypto.randomBytes(10).toString('base64url');
  const data={...req.body}; delete data.id; delete data._id;
  await db.collection(req.params.collection).updateOne({_id:id},{$set:data},{upsert:true});
  res.json({id});
});
app.delete('/api/db/:collection/:id', async (req,res)=>{
  await db.collection(req.params.collection).deleteOne({_id:req.params.id}); res.json({ ok:true });
});
app.post('/api/db/:collection/:id/incr', async (req,res)=>{
  const {field,amount}=req.body;
  if (typeof field !== 'string' || !/^\w+$/.test(field) || typeof amount !== 'number') return res.status(400).json({ error:'Invalid increment.' });
  await db.collection(req.params.collection).updateOne({_id:req.params.id},{$inc:{[field]:amount}},{upsert:true});
  res.json({ ok:true });
});

app.use(express.static(root, { extensions:['html'] }));
app.get('*', (_req,res)=>res.sendFile(path.join(root,'index.html')));

connect().then(()=>app.listen(PORT,()=>console.log(`Lets Meat running at http://localhost:${PORT}`))).catch(err=>{
  console.error(err); process.exit(1);
});
