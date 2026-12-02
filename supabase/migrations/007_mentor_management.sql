-- Mentor management: add doctors, edit details, per-stream eligibility and status.
--
-- Data shape (unchanged): one mentors row per doctor per course stream.
--   Shared by all of a doctor's rows : mentor_code, name, email, phone, weekly_max_hours
--   Per stream row                   : courses = {course, 'course :: stream'}, designation (role), status
-- Sessions point at a stream row's id, so rows are never deleted from the app;
-- a stream the doctor no longer handles gets status 'Not eligible'.

-- 1. Allowed statuses. is_active always follows status (Active = can be allocated).
alter table public.mentors drop constraint if exists mentors_status_check;
alter table public.mentors add constraint mentors_status_check
  check (status in ('Active', 'Inactive', 'Hold', 'Leave', 'Resigned', 'Left organisation', 'Not eligible'));

create or replace function public.mentors_before_write()
returns trigger language plpgsql set search_path = public
as $$
declare c text; s text;
begin
  new.status := coalesce(nullif(trim(new.status), ''), 'Active');
  new.is_active := (new.status = 'Active');
  new.name := regexp_replace(trim(new.name), '\s+', ' ', 'g');
  new.email := nullif(lower(trim(new.email)), '');
  new.phone := nullif(trim(new.phone), '');
  new.designation := nullif(trim(new.designation), '');
  if new.name is null or new.name = '' then raise exception 'Mentor name is required.'; end if;
  if new.mentor_code is null or new.mentor_code = '' then raise exception 'Mentor code is required.'; end if;
  -- courses must be {course, 'course :: stream'}
  if new.courses is null or cardinality(new.courses) < 2 or position(' :: ' in new.courses[2]) = 0 then
    raise exception 'Choose a course and a stream for the mentor.';
  end if;
  c := trim(split_part(new.courses[2], ' :: ', 1));
  s := trim(split_part(new.courses[2], ' :: ', 2));
  if c = '' or s = '' then raise exception 'Choose a course and a stream for the mentor.'; end if;
  new.courses := array[c, c || ' :: ' || s];
  new.specialty := 'Course: ' || c || ' | Stream: ' || s;
  if new.weekly_max_hours is null or new.weekly_max_hours <= 0 then new.weekly_max_hours := 15; end if;
  return new;
end;
$$;
drop trigger if exists mentors_before_write on public.mentors;
create trigger mentors_before_write before insert or update on public.mentors
  for each row execute function public.mentors_before_write();

-- 2. One row per doctor per stream.
create unique index if not exists mentors_code_stream_uniq on public.mentors (mentor_code, (courses[2]));

-- 3. New doctor codes: MNT-245, MNT-246, ...
do $$
declare n int;
begin
  select coalesce(max(substring(mentor_code from '\d+$')::int), 0) + 1 into n from mentors where mentor_code ~ '^MNT-\d+$';
  if not exists (select 1 from pg_class where relname = 'mentor_code_seq') then
    execute format('create sequence public.mentor_code_seq start %s', n);
  end if;
end $$;

create or replace function public.next_mentor_code()
returns text language plpgsql security definer set search_path = public
as $$
declare code text;
begin
  if not public.app_can_manage() then raise exception 'Only SuperAdmins and Team Leads can add mentors.'; end if;
  loop
    code := 'MNT-' || lpad(nextval('mentor_code_seq')::text, 3, '0');
    exit when not exists (select 1 from mentors where mentor_code = code);
  end loop;
  return code;
end;
$$;
revoke execute on function public.next_mentor_code() from public, anon, authenticated;
grant execute on function public.next_mentor_code() to anon, authenticated;
revoke all on sequence public.mentor_code_seq from anon, authenticated;

-- 4. Who may change mentors: SuperAdmins and Team Leads add and edit; only SuperAdmins delete.
drop policy if exists mentors_write  on public.mentors;
drop policy if exists mentors_insert on public.mentors;
drop policy if exists mentors_update on public.mentors;
drop policy if exists mentors_delete on public.mentors;
create policy mentors_insert on public.mentors for insert with check (public.app_can_manage());
create policy mentors_update on public.mentors for update using (public.app_can_manage()) with check (public.app_can_manage());
create policy mentors_delete on public.mentors for delete using (public.app_is_admin());

-- 5. Clearer activity-log lines for mentors.
create or replace function public.trg_log_mentor()
returns trigger language plpgsql security definer set search_path = public
as $$
declare r mentors; d jsonb; cs text; parts text[] := '{}';
begin
  r := coalesce(new, old);
  cs := coalesce(replace(r.courses[2], ' :: ', ' / '), r.courses[1], 'no stream');
  if tg_op = 'INSERT' then
    perform log_activity('Created', 'Mentor', new.id::text, null,
      format('Added %s (%s) for %s%s — %s', new.name, new.mentor_code, cs,
             coalesce(' as ' || new.designation, ''), new.status), null);
    return new;
  elsif tg_op = 'UPDATE' then
    d := jsonb_diff(to_jsonb(old), to_jsonb(new)) - 'is_active' - 'specialty';
    if d = '{}'::jsonb then return new; end if;
    if old.status is distinct from new.status then parts := parts || format('status %s → %s', old.status, new.status); end if;
    if old.designation is distinct from new.designation then
      parts := parts || format('role %s → %s', coalesce(old.designation, '—'), coalesce(new.designation, '—'));
    end if;
    if old.name is distinct from new.name then parts := parts || format('name "%s" → "%s"', old.name, new.name); end if;
    if old.email is distinct from new.email then parts := parts || 'email changed'::text; end if;
    if old.phone is distinct from new.phone then parts := parts || 'phone changed'::text; end if;
    if old.weekly_max_hours is distinct from new.weekly_max_hours then
      parts := parts || format('weekly hours %s → %s', old.weekly_max_hours, new.weekly_max_hours);
    end if;
    if old.courses is distinct from new.courses then parts := parts || 'stream changed'::text; end if;
    perform log_activity('Updated', 'Mentor', new.id::text, null,
      format('%s (%s), %s: %s', new.name, new.mentor_code, cs, coalesce(nullif(array_to_string(parts, '; '), ''), 'details updated')), d);
    return new;
  else
    perform log_activity('Deleted', 'Mentor', old.id::text, null, format('Deleted %s (%s), %s', old.name, old.mentor_code, cs), to_jsonb(old));
    return old;
  end if;
end;
$$;
revoke execute on function public.trg_log_mentor() from public, anon, authenticated;
