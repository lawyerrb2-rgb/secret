const $ = (s) => document.querySelector(s);
const S = { get() { try { return JSON.parse(localStorage.getItem('sess')); } catch { return null; } },
  set(v) { localStorage.setItem('sess', JSON.stringify(v)); }, clear() { localStorage.removeItem('sess'); } };
const exp = (t) => { try { return JSON.parse(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).exp * 1000; } catch { return 0; } };
async function api(p, method = 'GET', body) {
  const s = S.get();
  const r = await fetch(p, { method, headers: { 'Content-Type': 'application/json', ...(s && { Authorization: 'Bearer ' + s.token }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && s) { S.clear(); location.href = '/'; }
  if (!r.ok) throw new Error(j.error || 'เกิดข้อผิดพลาด');
  return j;
}
const validSession = () => { const s = S.get(); return s && exp(s.token) > Date.now() ? s : (S.clear(), null); };
async function keepAlive() {          // ต่ออายุ token ทุก 30 นาที; ถ้าแอดมินเพิกถอนสิทธิ์จะถูกเด้งออก
  const go = async () => { const j = await api('/api/refresh', 'POST').catch(() => null); if (j) S.set({ ...S.get(), token: j.token, isAdmin: j.isAdmin }); };
  await go(); setInterval(go, 30 * 60e3);
}
