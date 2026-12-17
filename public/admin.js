const h = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.flat().filter((k) => k != null)); return e; };
const fmt = (d) => new Date(d).toLocaleDateString('th-TH', { dateStyle: 'medium' });
let users = [], tab = 'users';
const fail = (e) => alert(e.message);

function codeState(c) {
  if (!c) return 'ยังไม่มีรหัส'; if (!c.expires_at) return 'ไม่หมดอายุ';
  return new Date(c.expires_at) < new Date() ? 'หมดอายุแล้ว' : 'ถึง ' + fmt(c.expires_at);
}
function showCode(name, code) {
  const b = $('#banner'); b.hidden = false; b.replaceChildren(
    h('span', { textContent: `รหัสของ ${name}: ` }), h('code', { textContent: code }),
    h('button', { textContent: 'คัดลอก', onclick: () => navigator.clipboard.writeText(code) }),
    h('button', { className: 'ghost', textContent: 'ปิด', onclick: () => (b.hidden = true) }),
    h('small', { textContent: ' แสดงครั้งเดียว ส่งให้ผู้ใช้ผ่านช่องทางที่ปลอดภัย' }));
}

async function usersView() {
  users = await api('/api/admin/users'); const v = $('#view');
  const nu = h('input', { placeholder: 'ชื่อผู้ใช้ใหม่ (a-z 0-9 _ . -)' }), na = h('input', { type: 'checkbox' });
  const add = h('form', { className: 'row', onsubmit: async (e) => { e.preventDefault(); try { await api('/api/admin/users', 'POST', { username: nu.value, is_admin: na.checked }); render(); } catch (x) { fail(x); } } },
    nu, h('label', {}, na, ' เป็น admin'), h('button', { textContent: 'เพิ่มผู้ใช้' }));
  const rows = users.map((u) => {
    const sel = h('select', {}, ...[['ไม่หมดอายุ', 'null'], ['7 วัน', '7'], ['30 วัน', '30'], ['90 วัน', '90'], ['1 ปี', '365']].map(([t, val]) => h('option', { textContent: t, value: val })));
    const issue = h('button', { textContent: u.code ? 'ออกรหัสใหม่' : 'ออกรหัส', onclick: async () => {
      if (u.code && !confirm('รหัสเดิมของผู้ใช้นี้จะใช้ไม่ได้ทันที ดำเนินการต่อ?')) return;
      try { const j = await api(`/api/admin/users/${u.id}/code`, 'POST', { days: JSON.parse(sel.value) }); showCode(u.username, j.code); render(); } catch (x) { fail(x); } } });
    const act = (text, fn, cls = 'ghost') => h('button', { className: cls, textContent: text, onclick: async () => { try { await fn(); render(); } catch (x) { fail(x); } } });
    const self = u.id === ME.userId;
    return h('tr', {},
      h('td', { textContent: u.username + (self ? ' (คุณ)' : '') }),
      h('td', { textContent: u.is_admin ? 'admin' : 'ผู้ใช้' }),
      h('td', { textContent: u.active ? 'เปิดใช้งาน' : 'ปิดใช้งาน', className: u.active ? '' : 'off' }),
      h('td', { textContent: codeState(u.code) + (u.code?.attempts >= 5 ? ' · ถูกล็อก' : '') }),
      h('td', { className: 'acts' }, sel, issue,
        u.code && !self ? act('เพิกถอนรหัส', () => confirm('เพิกถอนรหัส?') && api(`/api/admin/users/${u.id}/code`, 'DELETE')) : null,
        !self ? [act(u.is_admin ? 'ถอด admin' : 'ตั้งเป็น admin', () => api('/api/admin/users/' + u.id, 'PATCH', { is_admin: !u.is_admin })),
          act(u.active ? 'ปิดใช้งาน' : 'เปิดใช้งาน', () => api('/api/admin/users/' + u.id, 'PATCH', { active: !u.active })),
          act('ลบ', () => confirm('ลบผู้ใช้นี้?') && api('/api/admin/users/' + u.id, 'DELETE'))] : null));
  });
  v.replaceChildren(add, h('div', { className: 'scroll' }, h('table', {},
    h('thead', {}, h('tr', {}, ...['ชื่อผู้ใช้', 'สิทธิ์', 'สถานะ', 'รหัสผ่าน', 'จัดการ'].map((t) => h('th', { textContent: t })))), h('tbody', {}, rows))));
}

async function roomsView() {
  const [rooms, us] = await Promise.all([api('/api/admin/rooms'), api('/api/admin/users')]); const v = $('#view');
  const checks = (set) => us.map((u) => h('label', { className: 'chk' }, h('input', { type: 'checkbox', value: u.id, checked: set.includes(u.id) }), ' ' + u.username + (u.is_admin ? ' (admin)' : '')));
  const picked = (box) => [...box.querySelectorAll('input:checked')].map((i) => i.value);
  const nn = h('input', { placeholder: 'ชื่อห้องใหม่', maxLength: 60 }), nb = h('div', { className: 'members' }, ...checks([]));
  const create = h('form', { className: 'card', onsubmit: async (e) => { e.preventDefault(); try { await api('/api/admin/rooms', 'POST', { name: nn.value, members: picked(nb) }); render(); } catch (x) { fail(x); } } },
    h('b', { textContent: 'สร้างห้องใหม่' }), nn, nb, h('small', { textContent: 'admin เห็นทุกห้องอยู่แล้ว ไม่ต้องเลือก' }), h('button', { textContent: 'สร้างห้อง' }));
  const cards = rooms.map((r) => {
    const name = h('input', { value: r.name, maxLength: 60 }), box = h('div', { className: 'members' }, ...checks(r.members));
    const go = (fn) => async () => { try { await fn(); render(); } catch (x) { fail(x); } };
    return h('div', { className: 'card' }, h('div', { className: 'row' }, name,
      h('button', { textContent: 'บันทึกชื่อ', onclick: go(() => api('/api/admin/rooms/' + r.id, 'PATCH', { name: name.value })) }),
      h('button', { className: 'ghost', textContent: 'ลบห้อง', onclick: go(() => confirm(`ลบห้อง "${r.name}" พร้อมข้อความและไฟล์ทั้งหมด?`) && api('/api/admin/rooms/' + r.id, 'DELETE')) })),
      h('b', { textContent: `สมาชิก (${r.members.length})` }), box,
      h('button', { textContent: 'บันทึกสมาชิก', onclick: go(() => api(`/api/admin/rooms/${r.id}/members`, 'PUT', { members: picked(box) })) }));
  });
  v.replaceChildren(create, ...cards);
}

function render() { $('#tUsers').className = tab === 'users' ? '' : 'ghost'; $('#tRooms').className = tab === 'rooms' ? '' : 'ghost'; (tab === 'users' ? usersView : roomsView)().catch(fail); }
$('#tUsers').onclick = () => { tab = 'users'; render(); };
$('#tRooms').onclick = () => { tab = 'rooms'; render(); };
(async () => { await initSb(); if (!(await loadMe())?.isAdmin) { location.href = '/'; return; } keepAlive(); render(); })();
