import express from 'express';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

const { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, SUPABASE_SECRET_KEY, BOOTSTRAP_ADMIN = 'admin', PORT = 3000 } = process.env;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const noSession = { auth: { persistSession: false, autoRefreshToken: false } };
const db = createClient(SUPABASE_URL, SUPABASE_SECRET_KEY, noSession);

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
app.get('/api/config', (_, r) => r.json({ url: SUPABASE_URL, key: SUPABASE_PUBLISHABLE_KEY }));

const norm = (s) => String(s || '').trim().toLowerCase().slice(0, 40);
const isId = (s) => /^[0-9a-f-]{36}$/.test(s);
const hash = (code, salt = crypto.randomBytes(16).toString('hex')) => `${salt}:${crypto.scryptSync(code, salt, 32).toString('hex')}`;
const verify = (code, stored) => {
  const [salt, h] = stored.split(':'), a = Buffer.from(h, 'hex'), b = crypto.scryptSync(code, salt, 32);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
const newCode = () => Array.from({ length: 12 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('');
const codeOk = (c) => c && (!c.expires_at || new Date(c.expires_at) > new Date());
const setBan = (id, banned) => db.auth.admin.updateUserById(id, { ban_duration: banned ? '876000h' : 'none' });

// ผู้ใช้ทุกคนเป็นบัญชี Supabase Auth จริง (อีเมลสมมติ + รหัสผ่านสุ่มที่ไม่มีใครเห็น) -> ได้ session มาตรฐานของ Supabase
async function createAccount(username, is_admin) {
  const { data, error } = await db.auth.admin.createUser({
    email: `${crypto.randomUUID()}@users.example.com`, password: crypto.randomBytes(32).toString('hex'), email_confirm: true });
  if (error) throw error;
  const { error: e2 } = await db.from('profiles').insert({ id: data.user.id, username, is_admin });
  if (e2) { await db.auth.admin.deleteUser(data.user.id); throw e2; }
  return data.user.id;
}

async function loadUser(id) {
  const [{ data: u }, { data: c }] = await Promise.all([
    db.from('profiles').select('id,is_admin,active').eq('id', id).maybeSingle(),
    db.from('login_codes').select('expires_at').eq('user_id', id).maybeSingle()]);
  return u && u.active && codeOk(c) ? u : null;
}
async function auth(req, res, next) {
  try {
    const { data, error } = await db.auth.getUser((req.headers.authorization || '').slice(7));
    if (error || !data.user) throw 0;
    req.user = await loadUser(data.user.id); if (!req.user) throw 0; next();
  } catch { res.status(401).json({ error: 'เซสชันหมดอายุ' }); }
}
const adminOnly = (req, res, next) => auth(req, res, () => (req.user.is_admin ? next() : res.status(403).json({ error: 'ไม่มีสิทธิ์' })));
const wrap = (f) => async (req, res) => { try { res.json(await f(req)); } catch (e) { res.status(400).json({ error: e?.userMsg || 'ทำรายการไม่สำเร็จ' }); } };
const bad = (userMsg) => { throw { userMsg }; };

// ---- ผู้ใช้ทั่วไป ----
app.post('/api/login', rateLimit({ windowMs: 15 * 60e3, limit: 20 }), async (req, res) => {
  const fail = () => res.status(401).json({ error: 'ชื่อผู้ใช้หรือรหัสไม่ถูกต้อง หรือรหัสหมดอายุ/ถูกล็อก' });
  try {
    const { data: u } = await db.from('profiles').select('id,active').eq('username', norm(req.body.username)).maybeSingle();
    if (!u || !u.active) return fail();
    const { data: c } = await db.from('login_codes').select('*').eq('user_id', u.id).maybeSingle();
    if (!codeOk(c) || c.attempts >= 5) return fail();
    if (!verify(String(req.body.code || '').trim().toUpperCase(), c.code_hash)) {
      await db.from('login_codes').update({ attempts: c.attempts + 1 }).eq('user_id', u.id); return fail();
    }
    const pw = crypto.randomBytes(32).toString('hex');
    const { data: upd, error } = await db.auth.admin.updateUserById(u.id, { password: pw, ban_duration: 'none' });
    if (error) return fail();
    const { data, error: e2 } = await createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, noSession)
      .auth.signInWithPassword({ email: upd.user.email, password: pw });
    if (e2) return fail();
    res.json({ access_token: data.session.access_token, refresh_token: data.session.refresh_token });
  } catch { fail(); }
});
app.get('/api/me', auth, (req, res) => res.json({ userId: req.user.id, isAdmin: req.user.is_admin }));

// ---- Admin: ผู้ใช้ ----
app.get('/api/admin/users', adminOnly, wrap(async () => {
  const [{ data: u }, { data: c }] = await Promise.all([
    db.from('profiles').select('id,username,is_admin,active,created_at').order('created_at'),
    db.from('login_codes').select('user_id,expires_at,attempts')]);
  return u.map((x) => ({ ...x, code: c.find((k) => k.user_id === x.id) || null }));
}));
app.post('/api/admin/users', adminOnly, wrap(async (r) => {
  try { await createAccount(norm(r.body.username), !!r.body.is_admin); }
  catch { bad('สร้างไม่สำเร็จ (ชื่อซ้ำหรือรูปแบบไม่ถูกต้อง: a-z 0-9 _ . - ยาว 3-32)'); }
  return { ok: true };
}));
app.patch('/api/admin/users/:id', adminOnly, wrap(async (r) => {
  if (!isId(r.params.id)) bad('ไม่พบผู้ใช้');
  if (r.params.id === r.user.id) bad('ไม่สามารถแก้สิทธิ์ของตัวเองได้');
  const patch = {}; for (const k of ['is_admin', 'active']) if (typeof r.body[k] === 'boolean') patch[k] = r.body[k];
  await db.from('profiles').update(patch).eq('id', r.params.id);
  if ('active' in patch) await setBan(r.params.id, !patch.active);
  return { ok: true };
}));
app.delete('/api/admin/users/:id', adminOnly, wrap(async (r) => {
  if (!isId(r.params.id) || r.params.id === r.user.id) bad('ลบไม่ได้');
  const { error } = await db.from('profiles').delete().eq('id', r.params.id);
  if (error) bad('ผู้ใช้นี้มีข้อความในระบบ ให้ปิดใช้งานแทนการลบ');
  await db.auth.admin.deleteUser(r.params.id); return { ok: true };
}));
// ออกรหัสใหม่: days = null (ไม่หมดอายุ) หรือจำนวนวัน; รหัสเดิมใช้ไม่ได้ทันที; แสดงรหัสให้เห็นครั้งเดียว
app.post('/api/admin/users/:id/code', adminOnly, wrap(async (r) => {
  if (!isId(r.params.id)) bad('ไม่พบผู้ใช้');
  const d = r.body.days === null ? null : Math.floor(Number(r.body.days));
  if (d !== null && !(d >= 1 && d <= 3650)) bad('จำนวนวันไม่ถูกต้อง');
  const code = newCode();
  const { error } = await db.from('login_codes').upsert({ user_id: r.params.id, code_hash: hash(code), attempts: 0,
    expires_at: d === null ? null : new Date(Date.now() + d * 864e5).toISOString(), created_at: new Date().toISOString() });
  if (error) bad('ออกรหัสไม่สำเร็จ');
  await setBan(r.params.id, false); return { code };
}));
app.delete('/api/admin/users/:id/code', adminOnly, wrap(async (r) => {
  if (!isId(r.params.id) || r.params.id === r.user.id) bad('เพิกถอนไม่ได้');
  await db.from('login_codes').delete().eq('user_id', r.params.id);
  await setBan(r.params.id, true); return { ok: true };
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

// กันเซิร์ฟเวอร์ล้มเงียบ ๆ: พิมพ์สาเหตุลง log แทน
process.on('unhandledRejection', (e) => console.error('[unhandledRejection]', e?.message || e));
process.on('uncaughtException', (e) => console.error('[uncaughtException]', e?.message || e));
app.use((err, req, res, next) => { console.error('[error]', err?.message || err); res.status(500).json({ error: 'เกิดข้อผิดพลาด' }); });

// เปิดพอร์ตก่อนเสมอ เพื่อให้ Render เห็นว่าเซิร์ฟเวอร์พร้อม (ไม่รอ Supabase)
app.listen(PORT, '0.0.0.0', () => console.log(`up on port ${PORT}`));

// สร้างแอดมินคนแรกอัตโนมัติ (ครั้งเดียว) และพิมพ์รหัสลง log -- ทำหลังเปิดพอร์ต
(async () => {
  try {
    const { count, error } = await db.from('profiles').select('id', { count: 'exact', head: true }).eq('is_admin', true);
    if (error) { console.error('[SETUP] อ่านตาราง profiles ไม่ได้ (รัน schema.sql แล้วหรือยัง? คีย์ถูกไหม?):', error.message); return; }
    if (count) return;
    const id = await createAccount(norm(BOOTSTRAP_ADMIN), true), code = newCode();
    await db.from('login_codes').insert({ user_id: id, code_hash: hash(code) });
    console.log(`[SETUP] admin="${norm(BOOTSTRAP_ADMIN)}" code=${code}  (ไม่หมดอายุ — ล็อกอินแล้วให้ออกรหัสใหม่ทันที)`);
  } catch (e) { console.error('[SETUP] สร้างแอดมินไม่สำเร็จ:', e?.message || e); }
})();
