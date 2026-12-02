-- StudyMEDIC Course Calendar — schema + secure login
-- Passwords are bcrypt-hashed and only checked inside the database.
-- The browser gets a session token, sent on every request as the "x-app-token" header.
-- Row Level Security only lets requests with a valid token read or change data.

create extension if not exists pgcrypto with schema extensions;

-- ===================== TABLES =====================
create table public.app_users (
  id               uuid primary key default gen_random_uuid(),
  user_id          text not null unique,
  full_name        text not null,
  role             text not null check (role in ('SuperAdmin','TeamLead','Coordinator')),
  assigned_courses text[] not null default '{}',
  password_hash    text not null,
  is_active        boolean not null default true,
  failed_attempts  int not null default 0,
  locked_until     timestamptz,
  created_at       timestamptz not null default now()
);

create table public.app_sessions (
  token      uuid primary key default gen_random_uuid(),
  user_ref   uuid not null references public.app_users(id) on delete cascade,
  expires_at timestamptz not null default now() + interval '12 hours',
  created_at timestamptz not null default now()
);
create index on public.app_sessions (user_ref);

create sequence public.batch_code_seq start 1001;

create table public.batches (
  id             uuid primary key default gen_random_uuid(),
  batch_code     text unique default ('SM-B-' || nextval('public.batch_code_seq')),
  batch_name     text not null,
  course_name    text not null,
  stream_name    text not null,
  duration       text,
  intake_month   text,
  intake_year    text,
  coordinator_id text,
  team_lead_id   text,
  start_date     date,
  end_date       date,
  course_status  text default 'Upcoming',
  created_at     timestamptz not null default now()
);

create table public.mentors (
  id               uuid primary key default gen_random_uuid(),
  mentor_code      text,
  name             text not null,
  courses          text[] not null default '{}',
  specialty        text,
  weekly_max_hours numeric not null default 15,
  is_active        boolean not null default true,
  created_at       timestamptz not null default now()
);

create table public.live_sessions (
  id                  uuid primary key default gen_random_uuid(),
  batch_id            uuid not null references public.batches(id) on delete cascade,
  sl_no               int,
  session_date        date not null,
  session_month       text,
  start_time          time not null,
  end_time            time not null,
  timezone            text not null default 'IST',
  session_no          text,
  session_name        text,
  mentor_ids          uuid[] not null default '{}',
  is_tbc              boolean not null default false,
  confirmation_status text not null default 'To be confirmed',
  remarks             text,
  created_at          timestamptz not null default now()
);
create index on public.live_sessions (batch_id);
create index on public.live_sessions (session_date);

-- ===================== AUTH HELPERS =====================
-- Returns the signed-in app user for this request (or nothing).
create or replace function public.app_current_user()
returns public.app_users
language sql stable security definer set search_path = public
as $$
  select u.*
  from app_sessions s
  join app_users u on u.id = s.user_ref
  where s.token = nullif(current_setting('request.headers', true)::json ->> 'x-app-token', '')::uuid
    and s.expires_at > now()
    and u.is_active
  limit 1;
$$;

create or replace function public.app_is_signed_in()
returns boolean language sql stable security definer set search_path = public
as $$ select (public.app_current_user()).id is not null; $$;

create or replace function public.app_is_admin()
returns boolean language sql stable security definer set search_path = public
as $$ select coalesce((public.app_current_user()).role = 'SuperAdmin', false); $$;

-- Login: checks the hashed password, handles the 5-attempt lockout, returns a session token.
create or replace function public.app_login(p_user_id text, p_password text)
returns json
language plpgsql security definer set search_path = public, extensions
as $$
declare
  u app_users;
  t uuid;
  attempts int;
begin
  select * into u from app_users where user_id = upper(trim(p_user_id));
  if not found then
    return json_build_object('ok', false, 'error', 'Invalid User ID or Password.');
  end if;
  if not u.is_active then
    return json_build_object('ok', false, 'error', 'Account deactivated. Contact SuperAdmin.');
  end if;
  if u.locked_until is not null and u.locked_until > now() then
    return json_build_object('ok', false, 'error', 'Account temporarily locked due to multiple failed attempts.');
  end if;
  if u.password_hash <> crypt(p_password, u.password_hash) then
    attempts := u.failed_attempts + 1;
    update app_users
       set failed_attempts = attempts,
           locked_until = case when attempts >= 5 then now() + interval '30 minutes' else null end
     where id = u.id;
    return json_build_object('ok', false, 'error',
      case when attempts >= 5 then 'Too many failed attempts. Account locked for 30 minutes.'
           else format('Invalid credentials (%s attempts left).', 5 - attempts) end);
  end if;

  update app_users set failed_attempts = 0, locked_until = null where id = u.id;
  delete from app_sessions where expires_at < now();
  insert into app_sessions (user_ref) values (u.id) returning token into t;

  return json_build_object('ok', true, 'token', t, 'user', json_build_object(
    'id', u.id, 'user_id', u.user_id, 'full_name', u.full_name,
    'role', u.role, 'assigned_courses', u.assigned_courses));
end;
$$;

create or replace function public.app_logout()
returns void language sql security definer set search_path = public
as $$
  delete from app_sessions
  where token = nullif(current_setting('request.headers', true)::json ->> 'x-app-token', '')::uuid;
$$;

create or replace function public.app_change_password(p_old text, p_new text)
returns json language plpgsql security definer set search_path = public, extensions
as $$
declare u app_users;
begin
  u := public.app_current_user();
  if u.id is null then return json_build_object('ok', false, 'error', 'Not signed in.'); end if;
  if u.password_hash <> crypt(p_old, u.password_hash) then
    return json_build_object('ok', false, 'error', 'Current password is wrong.');
  end if;
  if length(p_new) < 8 then
    return json_build_object('ok', false, 'error', 'New password must be at least 8 characters.');
  end if;
  update app_users set password_hash = crypt(p_new, gen_salt('bf')) where id = u.id;
  return json_build_object('ok', true);
end;
$$;

-- ===================== ADMIN FUNCTIONS =====================
create or replace function public.admin_list_users()
returns table (id uuid, user_id text, full_name text, role text, assigned_courses text[], is_active boolean, created_at timestamptz)
language plpgsql stable security definer set search_path = public
as $$
begin
  if not public.app_is_admin() then raise exception 'Not allowed'; end if;
  return query select a.id, a.user_id, a.full_name, a.role, a.assigned_courses, a.is_active, a.created_at
               from app_users a order by a.created_at;
end;
$$;

create or replace function public.admin_create_user(p_user_id text, p_full_name text, p_role text, p_courses text[], p_password text)
returns json language plpgsql security definer set search_path = public, extensions
as $$
begin
  if not public.app_is_admin() then return json_build_object('ok', false, 'error', 'Not allowed'); end if;
  if length(coalesce(p_password, '')) < 8 then
    return json_build_object('ok', false, 'error', 'Password must be at least 8 characters.');
  end if;
  insert into app_users (user_id, full_name, role, assigned_courses, password_hash)
  values (upper(trim(p_user_id)), trim(p_full_name), p_role, coalesce(p_courses, '{}'), crypt(p_password, gen_salt('bf')));
  return json_build_object('ok', true);
exception when unique_violation then
  return json_build_object('ok', false, 'error', 'That User ID already exists.');
end;
$$;

create or replace function public.admin_set_user_active(p_id uuid, p_active boolean)
returns void language plpgsql security definer set search_path = public
as $$
begin
  if not public.app_is_admin() then raise exception 'Not allowed'; end if;
  if p_id = (public.app_current_user()).id then raise exception 'You cannot deactivate yourself'; end if;
  update app_users set is_active = p_active where id = p_id;
  if not p_active then delete from app_sessions where user_ref = p_id; end if;
end;
$$;

create or replace function public.admin_reset_password(p_id uuid, p_password text)
returns json language plpgsql security definer set search_path = public, extensions
as $$
begin
  if not public.app_is_admin() then return json_build_object('ok', false, 'error', 'Not allowed'); end if;
  if length(coalesce(p_password, '')) < 8 then
    return json_build_object('ok', false, 'error', 'Password must be at least 8 characters.');
  end if;
  update app_users set password_hash = crypt(p_password, gen_salt('bf')), failed_attempts = 0, locked_until = null where id = p_id;
  return json_build_object('ok', true);
end;
$$;

-- ===================== BATCH DEFAULTS =====================
-- Coordinator = whoever creates the batch; Team Lead = active TeamLead assigned to that course.
create or replace function public.batches_before_insert()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  new.coordinator_id := (public.app_current_user()).user_id;
  if new.team_lead_id is null then
    select a.user_id into new.team_lead_id
    from app_users a
    where a.role = 'TeamLead' and a.is_active and new.course_name = any(a.assigned_courses)
    order by a.created_at limit 1;
  end if;
  return new;
end;
$$;
create trigger trg_batches_before_insert before insert on public.batches
for each row execute function public.batches_before_insert();

-- ===================== ROW LEVEL SECURITY =====================
alter table public.app_users     enable row level security;
alter table public.app_sessions  enable row level security;
alter table public.batches       enable row level security;
alter table public.mentors       enable row level security;
alter table public.live_sessions enable row level security;
-- app_users / app_sessions: no policies → not readable from the browser at all.

create policy batches_read   on public.batches for select using (public.app_is_signed_in());
create policy batches_insert on public.batches for insert with check (public.app_is_signed_in());
create policy batches_update on public.batches for update using (public.app_is_signed_in());
create policy batches_delete on public.batches for delete using (public.app_is_admin());

create policy sessions_read   on public.live_sessions for select using (public.app_is_signed_in());
create policy sessions_insert on public.live_sessions for insert with check (public.app_is_signed_in());
create policy sessions_update on public.live_sessions for update using (public.app_is_signed_in());
create policy sessions_delete on public.live_sessions for delete using (public.app_is_admin());

create policy mentors_read  on public.mentors for select using (public.app_is_signed_in());
create policy mentors_write on public.mentors for all using (public.app_is_admin()) with check (public.app_is_admin());

-- Lock down function access: only the login/self-service/admin RPCs are callable from the browser.
revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function public.app_login(text, text)            to anon, authenticated;
grant execute on function public.app_logout()                     to anon, authenticated;
grant execute on function public.app_change_password(text, text)  to anon, authenticated;
grant execute on function public.admin_list_users()               to anon, authenticated;
grant execute on function public.admin_create_user(text, text, text, text[], text) to anon, authenticated;
grant execute on function public.admin_set_user_active(uuid, boolean) to anon, authenticated;
grant execute on function public.admin_reset_password(uuid, text) to anon, authenticated;
-- RLS policies call these helpers, so the API roles need execute on them.
-- (app_current_user stays private: it is only called from inside security-definer functions.)
grant execute on function public.app_is_signed_in() to anon, authenticated;
grant execute on function public.app_is_admin()     to anon, authenticated;
revoke all on public.app_users, public.app_sessions from anon, authenticated;
