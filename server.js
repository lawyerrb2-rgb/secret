import express from 'express';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

const { SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_KEY, SUPABASE_JWT_SECRET,
  BOOTSTRAP_ADMIN = 'admin', PORT = 3000 } = process.env;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const db = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, { auth: { persistSession: false } });

const app = express();
app.set('trust proxy', 1);
app.use(helmet({ contentSecurityPolicy: { directives: {
  defaultSrc: ["'self'"],
  scriptSrc: ["'self'", 'https://cdn.jsdelivr.net'],
  styleSrc: ["'self'", 'https://fonts.googleapis.com'],
  fontSrc: ['https://fonts.gstatic.com'],
  imgSrc: ["'self'", 'data:', 'blob:', SUPABASE_URL],
  mediaSrc: ["'self'", 'blob:', SUPABASE_URL],
  connectSrc: ["'self'", SUPABASE_URL, SUPABASE_URL.replace('https', 'wss')],
  objectSrc: ["'none'"], frameAncestors: ["'none'"] } } }));
app.use(express.json({ limit: '10kb' }));
app.use(express.static('public'));
app.get('/healthz', (_, r) => r.send('ok'));
app.get('/api/config', (_, r) => r.json({ url: SUPABASE_URL, anon: SUPABASE_ANON_KEY }));

const norm = (s) => String(s || '').trim().toLowerCase().slice(0, 40);
const isId = (s) => /^[0-9a-f-]{36}$/.test(s);
const hash = (code, salt = crypto.randomBytes(16).toString('hex')) => `${salt}:${crypto.scryptSync(code, salt, 32).toString('hex')}`;
const verify = (code, stored) => {
  const [salt, h] = stored.split(':'), a = Buffer.from(h, 'hex'), b = crypto.scryptSync(code, salt, 32);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
const newCode = () => Array.from({ length: 12 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('');
const sign = (id) => jwt.sign({ aud: 'authenticated', role: 'authenticated', sub: id }, SUPABASE_JWT_SECRET, { expiresIn: '24h' });
const codeOk = (c) => c && (!c.expires_at || new Date(c.expires_at) > new Date());

async function loadUser(id) {
  const [{ data: u }, { data: c }] = await Promise.all([
    db.from('profiles').select('id,is_admin,active').eq('id', id).maybeSingle(),
    db.from('login_codes').select('expires_at').eq('user_id', id).maybeSingle()]);
  return u && u.active && codeOk(c) ? u : null;
}
async function auth(req, res, next) {
  try {
    const p = jwt.verify((req.headers.authorization || '').slice(7), SUPABASE_JWT_SECRET, { audience: 'authenticated' });
    req.user = await loadUser(p.sub); if (!req.user) throw 0; next();
  } catch { res.status(401).json({ error: 'เซสชันหมดอายุ' }); }
}
const adminOnly = (req, res, next) => auth(req, res, () => (req.user.is_admin ? next() : res.status(403).json({ error: 'ไม่มีสิทธิ์' })));
const wrap = (f) => async (req, res) => { try { res.json(await f(req)); } catch (e) { res.status(400).json({ error: e?.userMsg || 'ทำรายการไม่สำเร็จ' }); } };
const bad = (userMsg) => { throw { userMsg }; };

// ---- ผู้ใช้ทั่วไป ----
app.post('/api/login', rateLimit({ windowMs: 15 * 60e3, limit: 20 }), async (req, res) => {
  const fail = () => res.status(401).json({ error: 'ชื่อผู้ใช้หรือรหัสไม่ถูกต้อง หรือรหัสหมดอายุ/ถูกล็อก' });
  const { data: u } = await db.from('profiles').select('id,is_admin,active').eq('username', norm(req.body.username)).maybeSingle();
  if (!u || !u.active) return fail();
  const { data: c } = await db.from('login_codes').select('*').eq('user_id', u.id).maybeSingle();
  if (!codeOk(c) || c.attempts >= 5) return fail();
  if (!verify(String(req.body.code || '').trim().toUpperCase(), c.code_hash)) {
    await db.from('login_codes').update({ attempts: c.attempts + 1 }).eq('user_id', u.id); return fail();
  }
  res.json({ token: sign(u.id), userId: u.id, isAdmin: u.is_admin });
});
app.post('/api/refresh', auth, (req, res) => res.json({ token: sign(req.user.id), isAdmin: req.user.is_admin }));

// ---- Admin: ผู้ใช้ ----
app.get('/api/admin/users', adminOnly, wrap(async () => {
  const [{ data: u }, { data: c }] = await Promise.all([
    db.from('profiles').select('id,username,is_admin,active,created_at').order('created_at'),
    db.from('login_codes').select('user_id,expires_at,attempts')]);
  return u.map((x) => ({ ...x, code: c.find((k) => k.user_id === x.id) || null }));
}));
app.post('/api/admin/users', adminOnly, wrap(async (r) => {
  const { error } = await db.from('profiles').insert({ username: norm(r.body.username), is_admin: !!r.body.is_admin });
  if (error) bad('สร้างไม่สำเร็จ (ชื่อซ้ำหรือรูปแบบไม่ถูกต้อง: a-z 0-9 _ . - ยาว 3-32)'); return { ok: true };
}));
app.patch('/api/admin/users/:id', adminOnly, wrap(async (r) => {
  if (!isId(r.params.id)) bad('ไม่พบผู้ใช้');
  if (r.params.id === r.user.id) bad('ไม่สามารถแก้สิทธิ์ของตัวเองได้');
  const patch = {}; for (const k of ['is_admin', 'active']) if (typeof r.body[k] === 'boolean') patch[k] = r.body[k];
  await db.from('profiles').update(patch).eq('id', r.params.id); return { ok: true };
}));
app.delete('/api/admin/users/:id', adminOnly, wrap(async (r) => {
  if (!isId(r.params.id) || r.params.id === r.user.id) bad('ลบไม่ได้');
  const { error } = await db.from('profiles').delete().eq('id', r.params.id);
  if (error) bad('ผู้ใช้นี้มีข้อความในระบบ ให้ปิดใช้งานแทนการลบ'); return { ok: true };
}));
// ออกรหัสใหม่: days = null (ไม่หมดอายุ) หรือจำนวนวัน; รหัสเดิมใช้ไม่ได้ทันที; แสดงรหัสให้เห็นครั้งเดียว
app.post('/api/admin/users/:id/code', adminOnly, wrap(async (r) => {
  if (!isId(r.params.id)) bad('ไม่พบผู้ใช้');
  const d = r.body.days === null ? null : Math.floor(Number(r.body.days));
  if (d !== null && !(d >= 1 && d <= 3650)) bad('จำนวนวันไม่ถูกต้อง');
  const code = newCode();
  const { error } = await db.from('login_codes').upsert({ user_id: r.params.id, code_hash: hash(code), attempts: 0,
    expires_at: d === null ? null : new Date(Date.now() + d * 864e5).toISOString(), created_at: new Date().toISOString() });
  if (error) bad('ออกรหัสไม่สำเร็จ'); return { code };
}));
app.delete('/api/admin/users/:id/code', adminOnly, wrap(async (r) => {
  if (!isId(r.params.id) || r.params.id === r.user.id) bad('เพิกถอนไม่ได้');
  await db.from('login_codes').delete().eq('user_id', r.params.id); return { ok: true };
}));

// ---- Admin: ห้อง ----
app.get('/api/admin/rooms', adminOnly, wrap(async () => {
  const [{ data: rm }, { data: m }] = await Promise.all([
    db.from('rooms').select('id,name,created_at').order('created_at'), db.from('room_members').select('room_id,user_id')]);
  return rm.map((x) => ({ ...x, members: m.filter((k) => k.room_id === x.id).map((k) => k.user_id) }));
}));
const setMembers = async (room_id, ids = []) => {
  await db.from('room_members').delete().eq('room_id', room_id);
  const rows = ids.filter(isId).map((user_id) => ({ room_id, user_id }));
  if (rows.length) await db.from('room_members').insert(rows);
};
app.post('/api/admin/rooms', adminOnly, wrap(async (r) => {
  const name = String(r.body.name || '').trim().slice(0, 60); if (!name) bad('กรุณาใส่ชื่อห้อง');
  const { data } = await db.from('rooms').insert({ name }).select('id').single();
  await setMembers(data.id, r.body.members); return data;
}));
app.patch('/api/admin/rooms/:id', adminOnly, wrap(async (r) => {
  const name = String(r.body.name || '').trim().slice(0, 60); if (!isId(r.params.id) || !name) bad('ข้อมูลไม่ถูกต้อง');
  await db.from('rooms').update({ name }).eq('id', r.params.id); return { ok: true };
}));
app.put('/api/admin/rooms/:id/members', adminOnly, wrap(async (r) => {
  if (!isId(r.params.id)) bad('ไม่พบห้อง'); await setMembers(r.params.id, r.body.members); return { ok: true };
}));
app.delete('/api/admin/rooms/:id', adminOnly, wrap(async (r) => {
  if (!isId(r.params.id)) bad('ไม่พบห้อง');
  const { data: f } = await db.storage.from('chat').list(r.params.id, { limit: 1000 });
  if (f?.length) await db.storage.from('chat').remove(f.map((x) => `${r.params.id}/${x.name}`));
  await db.from('rooms').delete().eq('id', r.params.id); return { ok: true };
}));

// สร้างแอดมินคนแรกอัตโนมัติ (ครั้งเดียว) และพิมพ์รหัสลง log
const { count } = await db.from('profiles').select('id', { count: 'exact', head: true }).eq('is_admin', true);
if (!count) {
  const { data: u } = await db.from('profiles').insert({ username: norm(BOOTSTRAP_ADMIN), is_admin: true }).select('id').single();
  if (u) { const code = newCode(); await db.from('login_codes').insert({ user_id: u.id, code_hash: hash(code) });
    console.log(`[SETUP] admin="${norm(BOOTSTRAP_ADMIN)}" code=${code}  (ไม่หมดอายุ — ล็อกอินแล้วให้ออกรหัสใหม่ทันที)`); }
}
app.listen(PORT, () => console.log('up'));
