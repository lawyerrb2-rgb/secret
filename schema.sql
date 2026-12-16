create extension if not exists pgcrypto;

create table profiles(
  id uuid primary key default gen_random_uuid(),
  username text unique not null check (username ~ '^[a-z0-9_.-]{3,32}$'),
  is_admin boolean not null default false,
  active boolean not null default true,
  created_at timestamptz default now());
-- expires_at เป็น null = รหัสไม่หมดอายุ (admin เป็นผู้กำหนดตอนออกรหัส)
create table login_codes(
  user_id uuid primary key references profiles on delete cascade,
  code_hash text not null, expires_at timestamptz,
  attempts int not null default 0, created_at timestamptz default now());
create table rooms(
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 60),
  created_at timestamptz default now());
create table room_members(
  room_id uuid references rooms on delete cascade,
  user_id uuid references profiles on delete cascade,
  primary key (room_id, user_id));
create table messages(
  id bigint generated always as identity primary key,
  room_id uuid not null references rooms on delete cascade,
  user_id uuid not null references profiles,
  kind text not null check (kind in ('text','image','audio','video')),
  body text check (char_length(body) <= 4000),
  file_path text,
  created_at timestamptz default now(),
  check ((kind='text' and body is not null) or (kind<>'text' and file_path is not null)));
create index on messages(room_id, created_at);
create index on messages(file_path);
create table pins(
  message_id bigint primary key references messages on delete cascade,
  room_id uuid not null references rooms on delete cascade,
  pinned_by uuid not null references profiles,
  created_at timestamptz default now());

alter table profiles enable row level security;
alter table login_codes enable row level security;
alter table rooms enable row level security;
alter table room_members enable row level security;
alter table messages enable row level security;
alter table pins enable row level security;

revoke all on profiles, login_codes, rooms, room_members, messages, pins from anon, authenticated;
grant select (id, username) on profiles to authenticated;
grant select on rooms, room_members to authenticated;
grant select, insert on messages to authenticated;
grant select, insert, delete on pins to authenticated;

-- บัญชีต้องเปิดใช้งาน และมีรหัสที่ยังไม่ถูกเพิกถอน/ไม่หมดอายุ -> เพิกถอนมีผลทันทีที่ระดับฐานข้อมูล
create function alive() returns boolean language sql security definer stable set search_path = public as
$$ select exists(select 1 from profiles p join login_codes c on c.user_id = p.id
   where p.id = auth.uid() and p.active and (c.expires_at is null or c.expires_at > now())) $$;
create function is_admin() returns boolean language sql security definer stable set search_path = public as
$$ select alive() and exists(select 1 from profiles where id = auth.uid() and is_admin) $$;
create function can_access(r uuid) returns boolean language sql security definer stable set search_path = public as
$$ select alive() and (is_admin() or exists(select 1 from room_members where room_id = r and user_id = auth.uid())) $$;

create policy p_rooms on rooms for select to authenticated using (can_access(id));
create policy p_members on room_members for select to authenticated using (can_access(room_id));
create policy p_profiles on profiles for select to authenticated using (alive() and (
  id = auth.uid() or is_admin() or exists (select 1 from room_members a join room_members b on a.room_id = b.room_id
    where a.user_id = auth.uid() and b.user_id = profiles.id)));

-- ผู้ใช้ทั่วไปเห็นเฉพาะข้อความย้อนหลัง 24 ชม. (และข้อความที่ปักหมุด); admin เห็นทั้งหมด
create policy p_msg_r on messages for select to authenticated using (
  can_access(room_id) and (is_admin() or created_at > now() - interval '24 hours'
    or exists (select 1 from pins p where p.message_id = messages.id)));
create policy p_msg_w on messages for insert to authenticated
  with check (user_id = auth.uid() and can_access(room_id));

create policy p_pin_r on pins for select to authenticated using (can_access(room_id));
create policy p_pin_w on pins for insert to authenticated with check (
  pinned_by = auth.uid() and can_access(room_id)
  and exists (select 1 from messages m where m.id = message_id and m.room_id = pins.room_id));
create policy p_pin_d on pins for delete to authenticated using (can_access(room_id));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
 ('chat','chat',false,52428800, array['image/jpeg','image/png','image/webp','image/gif',
  'video/mp4','video/webm','video/quicktime','audio/webm','audio/mp4','audio/mpeg','audio/ogg']);
-- ไฟล์เข้าถึงได้ตามสิทธิ์เห็นข้อความที่อ้างถึงไฟล์นั้น (ข้อความหมดอายุ = ไฟล์หมดสิทธิ์ด้วย)
create policy s_read on storage.objects for select to authenticated using (
  bucket_id = 'chat' and exists (select 1 from public.messages m where m.file_path = objects.name));
create policy s_write on storage.objects for insert to authenticated with check (
  bucket_id = 'chat' and can_access(((storage.foldername(name))[1])::uuid));

alter publication supabase_realtime add table messages, pins, rooms, room_members;
