-- Stream owners (coordinator + team lead per course/stream), key dates per stream,
-- and a safe staff list for dropdowns.

-- SuperAdmins and Team Leads can manage stream mappings and other people's key dates.
create or replace function public.app_can_manage()
returns boolean language sql stable security definer set search_path = public
as $$ select coalesce((public.app_current_user()).role in ('SuperAdmin', 'TeamLead'), false); $$;
grant execute on function public.app_can_manage() to anon, authenticated;

-- Staff list for dropdowns: names and roles only, never password data.
create or replace function public.list_staff()
returns table (user_id text, full_name text, role text, is_active boolean)
language plpgsql stable security definer set search_path = public
as $$
begin
  if not public.app_is_signed_in() then raise exception 'Not signed in'; end if;
  return query select a.user_id, a.full_name, a.role, a.is_active from app_users a order by a.full_name;
end;
$$;
revoke execute on function public.list_staff() from public;
grant execute on function public.list_staff() to anon, authenticated;

-- ===================== STREAM OWNERS =====================
create table if not exists public.stream_owners (
  course         text not null,
  stream         text not null,
  coordinator_id text,
  team_lead_id   text,
  updated_by     text,
  updated_at     timestamptz not null default now(),
  primary key (course, stream)
);

create or replace function public.stream_owners_stamp()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  new.updated_by := (public.app_current_user()).user_id;
  new.updated_at := now();
  return new;
end;
$$;
revoke execute on function public.stream_owners_stamp() from public, anon, authenticated;
drop trigger if exists trg_stream_owners_stamp on public.stream_owners;
create trigger trg_stream_owners_stamp before insert or update on public.stream_owners
for each row execute function public.stream_owners_stamp();

alter table public.stream_owners enable row level security;
create policy stream_owners_read   on public.stream_owners for select using (public.app_is_signed_in());
create policy stream_owners_insert on public.stream_owners for insert with check (public.app_can_manage());
create policy stream_owners_update on public.stream_owners for update using (public.app_can_manage()) with check (public.app_can_manage());
create policy stream_owners_delete on public.stream_owners for delete using (public.app_can_manage());

-- ===================== KEY DATES =====================
create table if not exists public.stream_key_dates (
  id         uuid primary key default gen_random_uuid(),
  course     text not null,
  stream     text not null,
  label      text not null check (length(trim(label)) between 1 and 80),
  event_date date not null,
  end_date   date,
  notes      text,
  created_by text,
  created_at timestamptz not null default now(),
  check (end_date is null or end_date >= event_date)
);
create index if not exists stream_key_dates_date_idx on public.stream_key_dates (event_date);

create or replace function public.key_dates_stamp()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  new.created_by := (public.app_current_user()).user_id;
  return new;
end;
$$;
revoke execute on function public.key_dates_stamp() from public, anon, authenticated;
drop trigger if exists trg_key_dates_stamp on public.stream_key_dates;
create trigger trg_key_dates_stamp before insert on public.stream_key_dates
for each row execute function public.key_dates_stamp();

create or replace function public.app_user_id()
returns text language sql stable security definer set search_path = public
as $$ select (public.app_current_user()).user_id; $$;
grant execute on function public.app_user_id() to anon, authenticated;

alter table public.stream_key_dates enable row level security;
create policy key_dates_read   on public.stream_key_dates for select using (public.app_is_signed_in());
create policy key_dates_insert on public.stream_key_dates for insert with check (public.app_is_signed_in());
create policy key_dates_update on public.stream_key_dates for update
  using (public.app_can_manage() or created_by = public.app_user_id())
  with check (public.app_can_manage() or created_by = public.app_user_id());
create policy key_dates_delete on public.stream_key_dates for delete
  using (public.app_can_manage() or created_by = public.app_user_id());

-- ===================== NEW BATCHES USE THE STREAM'S TEAM LEAD =====================
create or replace function public.batches_before_insert()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  new.coordinator_id := (public.app_current_user()).user_id;
  if new.team_lead_id is null then
    select so.team_lead_id into new.team_lead_id
    from stream_owners so
    where so.course = new.course_name and so.stream = new.stream_name and so.team_lead_id is not null;
  end if;
  if new.team_lead_id is null then
    select a.user_id into new.team_lead_id
    from app_users a
    where a.role = 'TeamLead' and a.is_active and new.course_name = any(a.assigned_courses)
    order by a.created_at limit 1;
  end if;
  return new;
end;
$$;
