const $ = (s) => document.querySelector(s);
let sb, ME = null;
async function initSb() {
  const c = await (await fetch('/api/config')).json();
  sb = supabase.createClient(c.url, c.key, { auth: { storageKey: 'chat-auth', persistSession: true, autoRefreshToken: true } });
}
async function api(p, method = 'GET', body) {
  const t = (await sb.auth.getSession()).data.session?.access_token;
  const r = await fetch(p, { method, headers: { 'Content-Type': 'application/json', ...(t && { Authorization: 'Bearer ' + t }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && t && p !== '/api/login') { await sb.auth.signOut({ scope: 'local' }); location.href = '/'; }
  if (!r.ok) throw new Error(j.error || 'เกิดข้อผิดพลาด');
  return j;
}
const loadMe = async () => { try { ME = await api('/api/me'); } catch { ME = null; } return ME; };
// ตรวจสิทธิ์ทุก 5 นาที: ถ้า admin เพิกถอน/ปิดบัญชี จะถูกเด้งออกเอง
const keepAlive = () => setInterval(loadMe, 5 * 60e3);
