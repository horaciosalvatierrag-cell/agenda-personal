-- Add the medical-record module to the existing manual sync allowlist.
-- This migration changes schema validation only; it does not read, rewrite,
-- delete, or migrate any user records or stored files.

alter table public.agenda_sync_records
  drop constraint if exists agenda_sync_records_module_check;

alter table public.agenda_sync_records
  add constraint agenda_sync_records_module_check
  check (module in (
    'calendar', 'activities', 'diary', 'finance', 'contacts',
    'photos', 'vault', 'voice_diary', 'settings', 'health', 'other'
  ));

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

  if p_module is null
     or p_module not in (
       'calendar', 'activities', 'diary', 'finance', 'contacts',
       'photos', 'vault', 'voice_diary', 'settings', 'health', 'other'
     )
     or p_record_id is null
     or length(p_record_id) not between 1 and 256
     or p_payload is null then
    raise exception using errcode = '22023', message = 'Invalid sync record';
  end if;

  select r.* into v_row
    from public.agenda_sync_records as r
   where r.user_id = v_user_id
     and r.module = p_module
     and r.record_id = p_record_id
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
     where r.user_id = v_user_id
       and r.module = p_module
       and r.record_id = p_record_id;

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
   where r.user_id = v_user_id
     and r.module = p_module
     and r.record_id = p_record_id
  returning * into v_row;

  return query select true, v_row.version, v_row.payload, v_row.deleted_at;
end;
$$;

revoke all on function public.agenda_apply_sync_record(text, text, jsonb, integer, boolean, text)
  from public, anon;
grant execute on function public.agenda_apply_sync_record(text, text, jsonb, integer, boolean, text)
  to authenticated;
