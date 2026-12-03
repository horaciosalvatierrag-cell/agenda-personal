-- Manual-only, per-user Agenda sync. This migration creates schema and policies only;
-- it does not copy, delete, or otherwise touch any local or remote user data.

create table if not exists public.agenda_sync_records (
  user_id uuid not null references auth.users(id) on delete cascade,
  module text not null check (module in (
    'calendar', 'activities', 'diary', 'finance', 'contacts',
    'photos', 'vault', 'voice_diary', 'settings', 'other'
  )),
  record_id text not null check (length(record_id) between 1 and 256),
  version integer not null default 1 check (version > 0),
  payload jsonb not null,
  deleted_at timestamptz,
  device_id text,
  updated_at timestamptz not null default now(),
  primary key (user_id, module, record_id)
);

create index if not exists agenda_sync_records_user_updated_idx
  on public.agenda_sync_records (user_id, updated_at, module, record_id);

create table if not exists public.agenda_sync_changes (
  change_id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  module text not null,
  record_id text not null,
  version integer not null,
  deleted boolean not null default false,
  changed_at timestamptz not null default now()
);

create index if not exists agenda_sync_changes_user_cursor_idx
  on public.agenda_sync_changes (user_id, change_id);

create table if not exists public.agenda_sync_devices (
  user_id uuid not null references auth.users(id) on delete cascade,
  device_id text not null check (length(device_id) between 1 and 128),
  label text not null check (length(label) between 1 and 100),
  created_at timestamptz not null default now(),
  last_sync_at timestamptz,
  primary key (user_id, device_id)
);

create table if not exists public.agenda_photo_objects (
  user_id uuid not null references auth.users(id) on delete cascade,
  photo_id text not null check (length(photo_id) between 1 and 256),
  variant text not null check (variant in ('original', 'thumbnail')),
  sha256 text not null check (sha256 ~ '^[a-fA-F0-9]{64}$'),
  byte_size bigint not null check (byte_size >= 0),
  mime_type text not null check (mime_type like 'image/%'),
  updated_at timestamptz not null default now(),
  primary key (user_id, photo_id, variant)
);

create index if not exists agenda_photo_objects_user_idx
  on public.agenda_photo_objects (user_id, updated_at, photo_id);

alter table public.agenda_sync_records enable row level security;
alter table public.agenda_sync_changes enable row level security;
alter table public.agenda_sync_devices enable row level security;
alter table public.agenda_photo_objects enable row level security;

drop policy if exists "agenda_sync_records_owner_select" on public.agenda_sync_records;
create policy "agenda_sync_records_owner_select" on public.agenda_sync_records
  for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists "agenda_sync_records_owner_insert" on public.agenda_sync_records;
create policy "agenda_sync_records_owner_insert" on public.agenda_sync_records
  for insert to authenticated with check (user_id = (select auth.uid()));
drop policy if exists "agenda_sync_records_owner_update" on public.agenda_sync_records;
create policy "agenda_sync_records_owner_update" on public.agenda_sync_records
  for update to authenticated using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists "agenda_sync_changes_owner_select" on public.agenda_sync_changes;
create policy "agenda_sync_changes_owner_select" on public.agenda_sync_changes
  for select to authenticated using (user_id = (select auth.uid()));

drop policy if exists "agenda_sync_devices_owner_all" on public.agenda_sync_devices;
create policy "agenda_sync_devices_owner_all" on public.agenda_sync_devices
  for all to authenticated using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists "agenda_photo_objects_owner_select" on public.agenda_photo_objects;
create policy "agenda_photo_objects_owner_select" on public.agenda_photo_objects
  for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists "agenda_photo_objects_owner_insert" on public.agenda_photo_objects;
create policy "agenda_photo_objects_owner_insert" on public.agenda_photo_objects
  for insert to authenticated with check (user_id = (select auth.uid()));
drop policy if exists "agenda_photo_objects_owner_update" on public.agenda_photo_objects;
create policy "agenda_photo_objects_owner_update" on public.agenda_photo_objects
  for update to authenticated using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

create or replace function public.agenda_log_sync_record_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.agenda_sync_changes (user_id, module, record_id, version, deleted)
  values (new.user_id, new.module, new.record_id, new.version, new.deleted_at is not null);
  return new;
end;
$$;

revoke all on function public.agenda_log_sync_record_change() from public, anon, authenticated;

drop trigger if exists agenda_sync_record_change_log on public.agenda_sync_records;
create trigger agenda_sync_record_change_log
  after insert or update on public.agenda_sync_records
  for each row execute function public.agenda_log_sync_record_change();

create or replace function public.agenda_apply_sync_record(
  p_module text,
  p_record_id text,
  p_payload jsonb,
  p_expected_version integer,
  p_deleted boolean default false,
  p_device_id text default null
)
returns table (applied boolean, current_version integer, current_payload jsonb, current_deleted_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_row public.agenda_sync_records%rowtype;
begin
  if v_user_id is null then
    raise exception using errcode = '42501', message = 'Authentication required';
  end if;
  if p_module not in ('calendar','activities','diary','finance','contacts','photos','vault','voice_diary','settings','other')
     or p_record_id is null or length(p_record_id) not between 1 and 256 or p_payload is null then
    raise exception using errcode = '22023', message = 'Invalid sync record';
  end if;

  select r.* into v_row
    from public.agenda_sync_records as r
   where r.user_id = v_user_id and r.module = p_module and r.record_id = p_record_id
   for update;

  if not found then
    if coalesce(p_expected_version, 0) <> 0 then
      return query select false, 0, null::jsonb, null::timestamptz;
      return;
    end if;
    insert into public.agenda_sync_records
      (user_id, module, record_id, version, payload, deleted_at, device_id, updated_at)
    values
      (v_user_id, p_module, p_record_id, 1, p_payload,
       case when p_deleted then now() else null end, p_device_id, now())
    on conflict (user_id, module, record_id) do nothing
    returning * into v_row;
    if found then
      return query select true, v_row.version, v_row.payload, v_row.deleted_at;
      return;
    end if;
    select r.* into v_row
      from public.agenda_sync_records as r
     where r.user_id = v_user_id and r.module = p_module and r.record_id = p_record_id;
    return query select false, v_row.version, v_row.payload, v_row.deleted_at;
    return;
  end if;

  if p_expected_version is null or p_expected_version <> v_row.version then
    return query select false, v_row.version, v_row.payload, v_row.deleted_at;
    return;
  end if;

  update public.agenda_sync_records as r
     set version = r.version + 1,
         payload = p_payload,
         deleted_at = case when p_deleted then now() else null end,
         device_id = p_device_id,
         updated_at = now()
   where r.user_id = v_user_id and r.module = p_module and r.record_id = p_record_id
  returning * into v_row;
  return query select true, v_row.version, v_row.payload, v_row.deleted_at;
end;
$$;

revoke all on function public.agenda_apply_sync_record(text, text, jsonb, integer, boolean, text) from public, anon;
grant execute on function public.agenda_apply_sync_record(text, text, jsonb, integer, boolean, text) to authenticated;

grant select on public.agenda_sync_records to authenticated;
grant select on public.agenda_sync_changes to authenticated;
grant select, insert, update, delete on public.agenda_sync_devices to authenticated;
grant select, insert, update on public.agenda_photo_objects to authenticated;
