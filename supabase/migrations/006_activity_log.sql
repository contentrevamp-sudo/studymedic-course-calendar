-- Activity log: who did what, and when.
-- Written only by the database (triggers + sign-in functions); read-only from the app.
-- Only SuperAdmins can read the log.
-- Passwords are never written to the log.

create table if not exists public.activity_log (
  id         bigint generated always as identity primary key,
  at         timestamptz not null default now(),
  user_id    text,
  user_name  text,
  user_role  text,
  action     text not null,   -- Created / Updated / Deleted / Signed in / Sign-in failed / Signed out ...
  entity     text not null,   -- Batch / Session / Key date / Mentor / Stream owner / Course list / Duration list / User / Sign-in
  entity_id  text,
  batch_id   uuid,            -- no foreign key, so history stays after a batch is deleted
  summary    text not null,
  changes    jsonb
);
create index if not exists activity_log_at_idx    on public.activity_log (at desc);
create index if not exists activity_log_batch_idx on public.activity_log (batch_id, at desc);
create index if not exists activity_log_user_idx  on public.activity_log (user_id, at desc);

alter table public.activity_log enable row level security;
drop policy if exists activity_log_read on public.activity_log;
create policy activity_log_read on public.activity_log for select
  using (public.app_is_admin());
revoke insert, update, delete, truncate on public.activity_log from anon, authenticated;

-- ---------- helpers ----------
create or replace function public.log_activity(p_action text, p_entity text, p_entity_id text, p_batch uuid, p_summary text, p_changes jsonb)
returns void language plpgsql security definer set search_path = public
as $$
declare u app_users;
begin
  u := public.app_current_user();
  insert into activity_log (user_id, user_name, user_role, action, entity, entity_id, batch_id, summary, changes)
  values (coalesce(u.user_id, 'SYSTEM'), coalesce(u.full_name, 'System / database'), u.role,
          p_action, p_entity, p_entity_id, p_batch, p_summary, p_changes);
end;
$$;

-- Fields that changed, as {"field": {"from": .., "to": ..}}. Never includes passwords or bookkeeping columns.
create or replace function public.jsonb_diff(o jsonb, n jsonb)
returns jsonb language sql immutable
as $$
  select coalesce(jsonb_object_agg(k, jsonb_build_object('from', o -> k, 'to', n -> k)), '{}'::jsonb)
  from (select jsonb_object_keys(coalesce(n, '{}'::jsonb)) as k union select jsonb_object_keys(coalesce(o, '{}'::jsonb))) keys
  where (o -> k) is distinct from (n -> k)
    and k not in ('password_hash', 'failed_attempts', 'locked_until', 'created_at', 'updated_at', 'updated_by', 'created_by', 'id');
$$;

create or replace function public.mentor_names(ids uuid[])
returns text language sql stable security definer set search_path = public
as $$
  select coalesce(string_agg(m.name, ', ' order by array_position(ids, m.id)), '')
  from mentors m where m.id = any(coalesce(ids, '{}'));
$$;

create or replace function public.staff_label(uid text)
returns text language sql stable security definer set search_path = public
as $$ select coalesce((select full_name || ' (' || user_id || ')' from app_users where user_id = uid), coalesce(uid, 'not set')); $$;

create or replace function public.fmt_slot(d date, s time, e time, tz text)
returns text language sql immutable
as $$ select to_char(d, 'DD-Mon-YYYY') || ' ' || to_char(s, 'HH24:MI') || '–' || to_char(e, 'HH24:MI') || ' ' || coalesce(tz, ''); $$;

-- ---------- sessions ----------
create or replace function public.trg_log_session()
returns trigger language plpgsql security definer set search_path = public
as $$
declare
  b batches;
  parts text[] := '{}';
  d jsonb;
  m_old text; m_new text;
begin
  select * into b from batches where id = coalesce(new.batch_id, old.batch_id);
  if tg_op = 'INSERT' then
    perform log_activity('Created', 'Session', new.id::text, new.batch_id,
      format('Added %s "%s" on %s to batch %s%s', coalesce(new.session_no, 'session'), coalesce(new.session_name, ''),
             fmt_slot(new.session_date, new.start_time, new.end_time, new.timezone), coalesce(b.batch_code, b.batch_name, '(deleted batch)'),
             case when new.is_tbc then ' — mentor TBC'
                  when cardinality(new.mentor_ids) > 0 then ' — mentor: ' || mentor_names(new.mentor_ids) else '' end),
      jsonb_build_object('status', new.confirmation_status));
    return new;
  elsif tg_op = 'UPDATE' then
    d := jsonb_diff(to_jsonb(old), to_jsonb(new));
    if d = '{}'::jsonb then return new; end if;
    if old.session_date is distinct from new.session_date or old.start_time is distinct from new.start_time
       or old.end_time is distinct from new.end_time or old.timezone is distinct from new.timezone then
      parts := parts || format('rescheduled from %s to %s',
        fmt_slot(old.session_date, old.start_time, old.end_time, old.timezone), fmt_slot(new.session_date, new.start_time, new.end_time, new.timezone));
    end if;
    if old.mentor_ids is distinct from new.mentor_ids or old.is_tbc is distinct from new.is_tbc then
      m_old := case when old.is_tbc then 'TBC' else coalesce(nullif(mentor_names(old.mentor_ids), ''), 'unassigned') end;
      m_new := case when new.is_tbc then 'TBC' else coalesce(nullif(mentor_names(new.mentor_ids), ''), 'unassigned') end;
      if m_old is distinct from m_new then parts := parts || format('mentor changed from %s to %s', m_old, m_new); end if;
    end if;
    if old.confirmation_status is distinct from new.confirmation_status then
      parts := parts || format('status %s → %s', old.confirmation_status, new.confirmation_status);
    end if;
    if old.session_name is distinct from new.session_name then
      parts := parts || format('topic "%s" → "%s"', coalesce(old.session_name, ''), coalesce(new.session_name, ''));
    end if;
    if old.session_no is distinct from new.session_no then
      parts := parts || format('session no %s → %s', coalesce(old.session_no, ''), coalesce(new.session_no, ''));
    end if;
    if old.remarks is distinct from new.remarks then parts := parts || 'remarks updated'::text; end if;
    perform log_activity('Updated', 'Session', new.id::text, new.batch_id,
      format('%s "%s" (batch %s): %s', coalesce(new.session_no, 'Session'), coalesce(new.session_name, ''),
             coalesce(b.batch_code, b.batch_name, '(deleted batch)'), coalesce(nullif(array_to_string(parts, '; '), ''), 'details updated')),
      d);
    return new;
  else
    perform log_activity('Deleted', 'Session', old.id::text, old.batch_id,
      format('Deleted %s "%s" (%s) from batch %s', coalesce(old.session_no, 'session'), coalesce(old.session_name, ''),
             fmt_slot(old.session_date, old.start_time, old.end_time, old.timezone), coalesce(b.batch_code, b.batch_name, '(deleted batch)')),
      to_jsonb(old));
    return old;
  end if;
end;
$$;

-- ---------- batches ----------
create or replace function public.trg_log_batch()
returns trigger language plpgsql security definer set search_path = public
as $$
declare d jsonb;
begin
  if tg_op = 'INSERT' then
    perform log_activity('Created', 'Batch', new.id::text, new.id,
      format('Created batch %s — %s (%s / %s)', coalesce(new.batch_code, ''), new.batch_name, new.course_name, new.stream_name), null);
    return new;
  elsif tg_op = 'UPDATE' then
    d := jsonb_diff(to_jsonb(old), to_jsonb(new));
    if d = '{}'::jsonb then return new; end if;
    perform log_activity('Updated', 'Batch', new.id::text, new.id,
      format('Updated batch %s: %s', coalesce(new.batch_code, new.batch_name),
             (select string_agg(replace(k, '_', ' '), ', ') from jsonb_object_keys(d) k)), d);
    return new;
  else
    perform log_activity('Deleted', 'Batch', old.id::text, old.id,
      format('Deleted batch %s — %s (%s / %s)', coalesce(old.batch_code, ''), old.batch_name, old.course_name, old.stream_name), to_jsonb(old));
    return old;
  end if;
end;
$$;

-- ---------- key dates ----------
create or replace function public.trg_log_key_date()
returns trigger language plpgsql security definer set search_path = public
as $$
declare r stream_key_dates; target text; d jsonb;
begin
  r := coalesce(new, old);
  target := case when r.batch_id is null then 'all batches of ' || r.course || ' / ' || r.stream
                 else 'batch ' || coalesce((select coalesce(batch_code, batch_name) from batches where id = r.batch_id), '(deleted batch)') end;
  if tg_op = 'INSERT' then
    perform log_activity('Created', 'Key date', new.id::text, new.batch_id,
      format('Added key date %s on %s%s to %s', new.label, to_char(new.event_date, 'DD-Mon-YYYY'),
             coalesce(' – ' || to_char(new.end_date, 'DD-Mon-YYYY'), ''), target), null);
    return new;
  elsif tg_op = 'UPDATE' then
    d := jsonb_diff(to_jsonb(old), to_jsonb(new));
    if d = '{}'::jsonb then return new; end if;
    perform log_activity('Updated', 'Key date', new.id::text, new.batch_id, format('Updated key date %s for %s', new.label, target), d);
    return new;
  else
    perform log_activity('Deleted', 'Key date', old.id::text, old.batch_id,
      format('Removed key date %s on %s from %s', old.label, to_char(old.event_date, 'DD-Mon-YYYY'), target), to_jsonb(old));
    return old;
  end if;
end;
$$;

-- ---------- mentors ----------
create or replace function public.trg_log_mentor()
returns trigger language plpgsql security definer set search_path = public
as $$
declare r mentors; d jsonb; cs text;
begin
  r := coalesce(new, old);
  cs := coalesce(nullif(array_to_string(r.courses, ', '), ''), 'no course');
  if tg_op = 'INSERT' then
    perform log_activity('Created', 'Mentor', new.id::text, null, format('Added mentor %s (%s)', new.name, cs), null);
    return new;
  elsif tg_op = 'UPDATE' then
    d := jsonb_diff(to_jsonb(old), to_jsonb(new));
    if d = '{}'::jsonb then return new; end if;
    perform log_activity('Updated', 'Mentor', new.id::text, null,
      format('Updated mentor %s (%s): %s', new.name, cs, (select string_agg(replace(k, '_', ' '), ', ') from jsonb_object_keys(d) k)), d);
    return new;
  else
    perform log_activity('Deleted', 'Mentor', old.id::text, null, format('Deleted mentor %s (%s)', old.name, cs), to_jsonb(old));
    return old;
  end if;
end;
$$;

-- ---------- stream owners ----------
create or replace function public.trg_log_stream_owner()
returns trigger language plpgsql security definer set search_path = public
as $$
declare parts text[] := '{}'; r stream_owners;
begin
  r := coalesce(new, old);
  if tg_op = 'DELETE' then
    perform log_activity('Deleted', 'Stream owner', r.course || ' :: ' || r.stream, null, format('Cleared owners of %s / %s', r.course, r.stream), to_jsonb(old));
    return old;
  end if;
  if tg_op = 'INSERT' or old.coordinator_id is distinct from new.coordinator_id then
    parts := parts || format('coordinator → %s', staff_label(new.coordinator_id));
  end if;
  if tg_op = 'INSERT' or old.team_lead_id is distinct from new.team_lead_id then
    parts := parts || format('team lead → %s', staff_label(new.team_lead_id));
  end if;
  if tg_op = 'UPDATE' and cardinality(parts) = 0 then return new; end if;
  perform log_activity(case when tg_op = 'INSERT' then 'Created' else 'Updated' end, 'Stream owner', new.course || ' :: ' || new.stream, null,
    format('Stream owners for %s / %s: %s', new.course, new.stream, array_to_string(parts, '; ')),
    case when tg_op = 'UPDATE' then jsonb_diff(to_jsonb(old), to_jsonb(new)) end);
  return new;
end;
$$;

-- ---------- course / stream and duration lists ----------
create or replace function public.trg_log_catalog()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  if tg_table_name = 'course_streams' then
    if tg_op = 'INSERT' then
      perform log_activity('Created', 'Course list', new.course || ' :: ' || new.stream, null, format('Added stream %s to course %s', new.stream, new.course), null);
    elsif tg_op = 'DELETE' then
      perform log_activity('Deleted', 'Course list', old.course || ' :: ' || old.stream, null, format('Removed stream %s from course %s', old.stream, old.course), null);
    end if;
  else
    if tg_op = 'INSERT' then
      perform log_activity('Created', 'Duration list', new.label, null, format('Added duration %s', new.label), null);
    elsif tg_op = 'DELETE' then
      perform log_activity('Deleted', 'Duration list', old.label, null, format('Removed duration %s', old.label), null);
    end if;
  end if;
  return coalesce(new, old);
end;
$$;

-- ---------- user accounts (never logs passwords) ----------
create or replace function public.trg_log_user()
returns trigger language plpgsql security definer set search_path = public
as $$
declare parts text[] := '{}'; d jsonb; actor text;
begin
  actor := public.app_user_id();
  if tg_op = 'INSERT' then
    perform log_activity('Created', 'User', new.user_id, null,
      format('Created user %s — %s (%s)%s', new.user_id, new.full_name, new.role,
             case when cardinality(new.assigned_courses) > 0 then ', courses: ' || array_to_string(new.assigned_courses, ', ') else '' end), null);
    return new;
  elsif tg_op = 'UPDATE' then
    d := jsonb_diff(to_jsonb(old), to_jsonb(new));
    if old.is_active is distinct from new.is_active then
      parts := parts || case when new.is_active then 'activated'::text else 'deactivated'::text end;
    end if;
    if old.password_hash is distinct from new.password_hash then
      parts := parts || case when actor = new.user_id then 'changed own password'::text else 'password reset'::text end;
    end if;
    if old.role is distinct from new.role then parts := parts || format('role %s → %s', old.role, new.role); end if;
    if old.full_name is distinct from new.full_name then parts := parts || format('name "%s" → "%s"', old.full_name, new.full_name); end if;
    if old.assigned_courses is distinct from new.assigned_courses then parts := parts || 'assigned courses changed'::text; end if;
    if cardinality(parts) = 0 then return new; end if;   -- e.g. only the sign-in counters changed
    perform log_activity('Updated', 'User', new.user_id, null,
      format('User %s — %s: %s', new.user_id, new.full_name, array_to_string(parts, '; ')), nullif(d, '{}'::jsonb));
    return new;
  else
    perform log_activity('Deleted', 'User', old.user_id, null, format('Deleted user %s — %s', old.user_id, old.full_name), null);
    return old;
  end if;
end;
$$;

-- ---------- attach triggers ----------
drop trigger if exists trg_activity_session on public.live_sessions;
create trigger trg_activity_session after insert or update or delete on public.live_sessions for each row execute function public.trg_log_session();
drop trigger if exists trg_activity_batch on public.batches;
create trigger trg_activity_batch after insert or update or delete on public.batches for each row execute function public.trg_log_batch();
drop trigger if exists trg_activity_key_date on public.stream_key_dates;
create trigger trg_activity_key_date after insert or update or delete on public.stream_key_dates for each row execute function public.trg_log_key_date();
drop trigger if exists trg_activity_mentor on public.mentors;
create trigger trg_activity_mentor after insert or update or delete on public.mentors for each row execute function public.trg_log_mentor();
drop trigger if exists trg_activity_stream_owner on public.stream_owners;
create trigger trg_activity_stream_owner after insert or update or delete on public.stream_owners for each row execute function public.trg_log_stream_owner();
drop trigger if exists trg_activity_course_streams on public.course_streams;
create trigger trg_activity_course_streams after insert or delete on public.course_streams for each row execute function public.trg_log_catalog();
drop trigger if exists trg_activity_durations on public.batch_durations;
create trigger trg_activity_durations after insert or delete on public.batch_durations for each row execute function public.trg_log_catalog();
drop trigger if exists trg_activity_user on public.app_users;
create trigger trg_activity_user after insert or update or delete on public.app_users for each row execute function public.trg_log_user();

-- ---------- sign-in / sign-out ----------
create or replace function public.app_login(p_user_id text, p_password text)
returns json
language plpgsql security definer set search_path = public, extensions
as $$
declare
  u app_users;
  t uuid;
  attempts int;
  uid text := upper(trim(p_user_id));
begin
  select * into u from app_users where user_id = uid;
  if not found then
    insert into activity_log (user_id, user_name, action, entity, entity_id, summary)
    values (left(uid, 60), 'Unknown user', 'Sign-in failed', 'Sign-in', left(uid, 60), format('Sign-in failed: no account with User ID %s', left(uid, 60)));
    return json_build_object('ok', false, 'error', 'Invalid User ID or Password.');
  end if;
  if not u.is_active then
    insert into activity_log (user_id, user_name, user_role, action, entity, entity_id, summary)
    values (u.user_id, u.full_name, u.role, 'Sign-in failed', 'Sign-in', u.user_id, 'Sign-in refused: account is deactivated');
    return json_build_object('ok', false, 'error', 'Account deactivated. Contact SuperAdmin.');
  end if;
  if u.locked_until is not null and u.locked_until > now() then
    insert into activity_log (user_id, user_name, user_role, action, entity, entity_id, summary)
    values (u.user_id, u.full_name, u.role, 'Sign-in failed', 'Sign-in', u.user_id, 'Sign-in refused: account is locked after too many failed attempts');
    return json_build_object('ok', false, 'error', 'Account temporarily locked due to multiple failed attempts.');
  end if;
  if u.password_hash <> crypt(p_password, u.password_hash) then
    attempts := u.failed_attempts + 1;
    update app_users
       set failed_attempts = attempts,
           locked_until = case when attempts >= 5 then now() + interval '30 minutes' else null end
     where id = u.id;
    insert into activity_log (user_id, user_name, user_role, action, entity, entity_id, summary)
    values (u.user_id, u.full_name, u.role, 'Sign-in failed', 'Sign-in', u.user_id,
            case when attempts >= 5 then 'Wrong password — account locked for 30 minutes' else format('Wrong password (attempt %s of 5)', attempts) end);
    return json_build_object('ok', false, 'error',
      case when attempts >= 5 then 'Too many failed attempts. Account locked for 30 minutes.'
           else format('Invalid credentials (%s attempts left).', 5 - attempts) end);
  end if;

  update app_users set failed_attempts = 0, locked_until = null where id = u.id;
  delete from app_sessions where expires_at < now();
  insert into app_sessions (user_ref) values (u.id) returning token into t;
  insert into activity_log (user_id, user_name, user_role, action, entity, entity_id, summary)
  values (u.user_id, u.full_name, u.role, 'Signed in', 'Sign-in', u.user_id, 'Signed in');

  return json_build_object('ok', true, 'token', t, 'user', json_build_object(
    'id', u.id, 'user_id', u.user_id, 'full_name', u.full_name,
    'role', u.role, 'assigned_courses', u.assigned_courses));
end;
$$;

create or replace function public.app_logout()
returns void language plpgsql security definer set search_path = public
as $$
declare u app_users;
begin
  u := public.app_current_user();
  if u.id is not null then
    insert into activity_log (user_id, user_name, user_role, action, entity, entity_id, summary)
    values (u.user_id, u.full_name, u.role, 'Signed out', 'Sign-in', u.user_id, 'Signed out');
  end if;
  delete from app_sessions
  where token = nullif(current_setting('request.headers', true)::json ->> 'x-app-token', '')::uuid;
end;
$$;

-- Only the browser-facing functions stay callable; the helpers are internal.
revoke execute on function public.log_activity(text, text, text, uuid, text, jsonb) from public, anon, authenticated;
revoke execute on function public.mentor_names(uuid[]) from public, anon, authenticated;
revoke execute on function public.staff_label(text) from public, anon, authenticated;
revoke execute on function public.trg_log_session() from public, anon, authenticated;
revoke execute on function public.trg_log_batch() from public, anon, authenticated;
revoke execute on function public.trg_log_key_date() from public, anon, authenticated;
revoke execute on function public.trg_log_mentor() from public, anon, authenticated;
revoke execute on function public.trg_log_stream_owner() from public, anon, authenticated;
revoke execute on function public.trg_log_catalog() from public, anon, authenticated;
revoke execute on function public.trg_log_user() from public, anon, authenticated;
grant execute on function public.app_login(text, text) to anon, authenticated;
grant execute on function public.app_logout() to anon, authenticated;
