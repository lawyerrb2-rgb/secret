let seen = new Set(), lastId = 0, me, isAdmin = false, cur = null, rooms = [], names = {}, unread = {}, pinned = new Set(), rec, chunks = [];
const DAY = 864e5;

async function boot() {
  await initSb();
  const { data } = await sb.auth.getSession();
  if (!data.session || !(await loadMe())) { $('#login').hidden = false; return; }
  start();
}
$('#go').onclick = async () => {
  try {
    const j = await api('/api/login', 'POST', { username: $('#u').value, code: $('#c').value });
    await sb.auth.setSession(j);
    if (!(await loadMe())) throw new Error('เข้าสู่ระบบไม่สำเร็จ');
    if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission();
    start();
  } catch (e) { $('#msg').textContent = e.message; }
};
$('#c').onkeydown = (e) => { if (e.key === 'Enter') $('#go').click(); };
$('#out').onclick = async () => { await sb.auth.signOut({ scope: 'local' }); location.reload(); };

async function start() {
  me = ME.userId; isAdmin = ME.isAdmin; keepAlive();
  sb.auth.onAuthStateChange((ev) => { if (ev === 'SIGNED_OUT') location.reload(); });
  $('#login').hidden = true; $('#app').hidden = false; $('#adminLink').hidden = !isAdmin;
  await loadRooms();
  sb.channel('all')
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, (p) => onMsg(p.new))
    .on('postgres_changes', { event: '*', schema: 'public', table: 'pins' }, () => loadPins())
    .on('postgres_changes', { event: '*', schema: 'public', table: 'rooms' }, loadRooms)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'room_members' }, loadRooms).subscribe();
  const { data: top } = await sb.from('messages').select('id').order('id', { ascending: false }).limit(1);
  lastId = top?.[0]?.id || 0;
  setInterval(prune, 60e3);
  // ตัวสำรอง: ดึงข้อความใหม่ทุก 8 วินาที เผื่อ Realtime ขาดช่วง (ข้อความซ้ำจะถูกข้าม)
  let tick = 0;
  setInterval(async () => {
    tick++;
    const { data } = await sb.from('messages').select('*').gt('id', lastId).order('id');
    for (const m of data || []) { await onMsg(m); lastId = Math.max(lastId, m.id); }
    if (cur) loadPins();
    if (tick % 4 === 0) loadRooms();
  }, 8000);
}

async function loadRooms() {
  const [{ data: r }, { data: p }] = await Promise.all([sb.from('rooms').select('id,name').order('name'), sb.from('profiles').select('id,username')]);
  rooms = r || []; (p || []).forEach((u) => (names[u.id] = u.username));
  $('#who').textContent = names[me] || '';
  const ul = $('#rooms'); ul.replaceChildren();
  if (!rooms.length) { const li = document.createElement('li'); li.className = 'mute'; li.textContent = 'ยังไม่มีห้องที่คุณเข้าได้'; ul.append(li); }
  rooms.forEach((x) => {
    const li = document.createElement('li'); li.className = x.id === cur ? 'on' : '';
    const n = document.createElement('span'); n.textContent = x.name; li.append(n);
    if (unread[x.id]) { const b = document.createElement('span'); b.className = 'badge'; b.textContent = unread[x.id]; li.append(b); }
    li.onclick = () => openRoom(x); ul.append(li);
  });
}

// ขอลิงก์ไฟล์ทั้งชุดในคำขอเดียว (เร็วกว่าขอทีละไฟล์มาก)
async function signed(paths) {
  if (!paths.length) return {};
  const { data } = await sb.storage.from('chat').createSignedUrls(paths, 3600);
  return Object.fromEntries((data || []).map((x) => [x.path, x.signedUrl]));
}

async function openRoom(r) {
  cur = r.id; unread[r.id] = 0; $('#title').textContent = r.name; $('#form').hidden = false;
  $('#app').classList.add('in-room'); loadRooms(); await loadPins();
  const { data } = await sb.from('messages').select('*').eq('room_id', r.id).order('created_at', { ascending: false }).limit(100);
  const rows = (data || []).reverse(), urls = await signed(rows.filter((m) => m.file_path).map((m) => m.file_path));
  $('#log').replaceChildren(); for (const m of rows) await draw(m, urls);
}
$('#back').onclick = () => { cur = null; $('#app').classList.remove('in-room'); };

const label = (m) => ({ text: m.body, image: '📷 รูปภาพ', video: '🎬 วิดีโอ', audio: '🎤 ข้อความเสียง' }[m.kind]);

async function loadPins() {
  if (!cur) return;
  const { data } = await sb.from('pins').select('message_id, messages(*)').eq('room_id', cur).order('created_at');
  pinned = new Set((data || []).map((p) => p.message_id));
  const box = $('#pins'); box.replaceChildren(); box.hidden = !data?.length;
  (data || []).forEach((p) => {
    if (!p.messages) return;
    const row = document.createElement('div'); row.className = 'pin';
    const t = document.createElement('span'); t.textContent = `📌 ${names[p.messages.user_id] || ''}: ${label(p.messages)}`;
    const x = document.createElement('button'); x.className = 'ghost'; x.textContent = 'เลิกปักหมุด'; x.onclick = () => togglePin(p.message_id);
    row.append(t, x); box.append(row);
  });
  document.querySelectorAll('.m').forEach((d) => d.classList.toggle('pinned', pinned.has(+d.dataset.id)));
}
async function togglePin(id) {
  const q = pinned.has(id) ? sb.from('pins').delete().eq('message_id', id)
    : sb.from('pins').insert({ message_id: id, room_id: cur, pinned_by: me });
  const { error } = await q; if (error) alert('ทำรายการไม่สำเร็จ'); else loadPins();
}

async function draw(m, urls) {
  if (document.querySelector(`.m[data-id="${m.id}"]`)) return;
  const d = document.createElement('div'); d.className = 'm' + (m.user_id === me ? ' me' : '') + (pinned.has(m.id) ? ' pinned' : '');
  d.dataset.id = m.id; d.dataset.t = new Date(m.created_at).getTime();
  const w = document.createElement('small');
  w.textContent = `${names[m.user_id] || '...'} · ${new Date(m.created_at).toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'short' })}`;
  const pin = document.createElement('button'); pin.className = 'ghost pinbtn'; pin.textContent = '📌'; pin.title = 'ปักหมุด/เลิกปักหมุด';
  pin.onclick = () => togglePin(m.id); w.append(pin); d.append(w);
  if (m.kind === 'text') d.append(document.createTextNode(m.body));
  else {
    const url = urls?.[m.file_path] || (await signed([m.file_path]))[m.file_path];
    const e = document.createElement(m.kind === 'image' ? 'img' : m.kind); e.src = url || '';
    if (m.kind !== 'image') e.controls = true; d.append(e);
  }
  const log = $('#log'); log.append(d); log.scrollTop = log.scrollHeight;
}
// ผู้ใช้ทั่วไป: ข้อความที่เกิน 24 ชม. (และไม่ได้ปักหมุด) หายจากหน้าจอทันที; admin ไม่ถูกตัด
function prune() { if (isAdmin) return; document.querySelectorAll('.m').forEach((d) => { if (Date.now() - d.dataset.t > DAY && !pinned.has(+d.dataset.id)) d.remove(); }); }

async function onMsg(m) {
  if (seen.has(m.id)) return; seen.add(m.id);
  if (!names[m.user_id]) await loadRooms();
  if (m.room_id === cur) await draw(m);
  if (m.user_id === me) return;
  if (m.room_id !== cur || document.hidden) {
    unread[m.room_id] = (unread[m.room_id] || 0) + 1; loadRooms();
    const room = rooms.find((x) => x.id === m.room_id);
    if ('Notification' in window && Notification.permission === 'granted')
      new Notification(`${room?.name || 'แชท'} · ${names[m.user_id] || ''}`, { body: label(m), tag: m.room_id });
    try { const a = new AudioContext(), o = a.createOscillator(); o.connect(a.destination); o.frequency.value = 880; o.start(); o.stop(a.currentTime + .12); } catch {}
  }
}

async function send(kind, extra) {
  const { data, error } = await sb.from('messages').insert({ room_id: cur, user_id: me, kind, ...extra }).select().single();
  if (error) return alert('ส่งไม่สำเร็จ');
  seen.add(data.id);                       // แสดงข้อความของเราทันที
  if (data.room_id === cur) draw(data);
}
$('#form').onsubmit = (e) => { e.preventDefault(); const t = $('#text').value.trim(); if (!t) return; $('#text').value = ''; send('text', { body: t }); };
async function upload(blob, kind, ext) {
  const path = `${cur}/${crypto.randomUUID()}.${ext}`;
  const { error } = await sb.storage.from('chat').upload(path, blob, { contentType: blob.type });
  if (error) return alert('อัปโหลดไม่สำเร็จ (ไฟล์ไม่เกิน 50MB)');
  send(kind, { file_path: path });
}
$('#file').onchange = (e) => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  upload(f, f.type.startsWith('video') ? 'video' : 'image', f.name.split('.').pop().toLowerCase());
};
$('#rec').onclick = async () => {
  if (rec) { rec.stop(); return; }
  try {
    const st = await navigator.mediaDevices.getUserMedia({ audio: true });
    rec = new MediaRecorder(st); chunks = []; $('#rec').classList.add('on');
    rec.ondataavailable = (e) => chunks.push(e.data);
    rec.onstop = () => { st.getTracks().forEach((t) => t.stop()); $('#rec').classList.remove('on');
      const b = new Blob(chunks, { type: rec.mimeType.split(';')[0] }); rec = null;
      upload(b, 'audio', b.type.includes('mp4') ? 'm4a' : 'webm'); };
    rec.start();
  } catch { alert('ไม่สามารถใช้ไมโครโฟนได้'); }
};
boot();
