-- 015: session "Completed" tick and "Schedule sent" tracking (14 Dec 2026)
--
-- Completed: anyone who can edit the session (Coordinator / Team Lead of it, Document Controller,
--   SuperAdmin) can tick it, but only for sessions dated today or earlier. Who/when is recorded.
-- Schedule sent (per session): Not sent → Sent (marked by Document Controller or SuperAdmin).
--   When a Sent session's date or time changes it becomes "Resend needed" with a note of what changed;
--   marking it Sent again clears that. Moving it back to the time that was sent returns it to Sent.
--   Nobody else can change these fields, even through the API.

alter table live_sessions
  add column if not exists is_completed boolean not null default false,
  add column if not exists completed_at timestamptz,
  add column if not exists completed_by text,
  add column if not exists sched_status text not null default 'Not sent',
  add column if not exists sched_sent_at timestamptz,
  add column if not exists sched_sent_by text,
  add column if not exists sched_sent_date date,
  add column if not exists sched_sent_start time,
  add column if not exists sched_sent_end time,
  add column if not exists sched_note text;

alter table live_sessions drop constraint if exists live_sessions_sched_status_check;
alter table live_sessions add constraint live_sessions_sched_status_check
  check (sched_status in ('Not sent', 'Sent', 'Resend needed'));

create index if not exists live_sessions_sched_status_idx on live_sessions (sched_status);

create or replace function public.app_can_mark_sent()
returns boolean language sql stable security definer set search_path to 'public' as $$
  select coalesce((public.app_current_user()).role in ('SuperAdmin', 'DocumentController'), false);
$$;

create or replace function public.live_sessions_tracking()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare
  who text := public.app_user_id();
  fmt text;
begin
  if tg_op = 'INSERT' then
    -- New sessions always start unsent and not completed unless a privileged user says otherwise.
    if not public.app_can_mark_sent() and (who is not null or session_user not in ('postgres', 'supabase_admin')) then
      new.sched_status := 'Not sent'; new.sched_sent_at := null; new.sched_sent_by := null;
      new.sched_sent_date := null; new.sched_sent_start := null; new.sched_sent_end := null; new.sched_note := null;
    end if;
    if new.is_completed then
      if new.session_date > (now() at time zone 'Asia/Kolkata')::date then raise exception 'A session can only be marked completed on or after its date.'; end if;
      new.completed_at := coalesce(new.completed_at, now()); new.completed_by := coalesce(new.completed_by, who);
    end if;
    return new;
  end if;

  -- 1. Only Document Controllers and SuperAdmins (or the database owner) may change the sent fields.
  if not public.app_can_mark_sent() and (who is not null or session_user not in ('postgres', 'supabase_admin')) then
    new.sched_status := old.sched_status; new.sched_sent_at := old.sched_sent_at; new.sched_sent_by := old.sched_sent_by;
    new.sched_sent_date := old.sched_sent_date; new.sched_sent_start := old.sched_sent_start;
    new.sched_sent_end := old.sched_sent_end; new.sched_note := old.sched_note;
  end if;

  -- 2. Marked as sent just now: remember exactly what was sent.
  if new.sched_status = 'Sent' and (old.sched_status is distinct from 'Sent' or new.sched_sent_at is distinct from old.sched_sent_at) then
    new.sched_sent_at := now();
    new.sched_sent_by := who;
    new.sched_sent_date := new.session_date; new.sched_sent_start := new.start_time; new.sched_sent_end := new.end_time;
    new.sched_note := null;
  elsif new.sched_status = 'Not sent' and old.sched_status is distinct from 'Not sent' then
    new.sched_sent_at := null; new.sched_sent_by := null; new.sched_sent_date := null;
    new.sched_sent_start := null; new.sched_sent_end := null; new.sched_note := null;
  end if;

  -- 3. Date or time changed after it was sent → resend needed (or back to Sent if moved back).
  if new.sched_status in ('Sent', 'Resend needed') and new.sched_sent_date is not null
     and (new.session_date, new.start_time, new.end_time) is distinct from (old.session_date, old.start_time, old.end_time) then
    if (new.session_date, new.start_time, new.end_time) = (new.sched_sent_date, new.sched_sent_start, new.sched_sent_end) then
      new.sched_status := 'Sent'; new.sched_note := null;
    else
      fmt := 'DD-Mon-YYYY';
      new.sched_status := 'Resend needed';
      new.sched_note := format('Rescheduled: sent as %s %s–%s, now %s %s–%s',
        to_char(new.sched_sent_date, fmt), to_char(new.sched_sent_start, 'HH24:MI'), to_char(new.sched_sent_end, 'HH24:MI'),
        to_char(new.session_date, fmt), to_char(new.start_time, 'HH24:MI'), to_char(new.end_time, 'HH24:MI'));
    end if;
  end if;

  -- 4. Completed tick.
  if new.is_completed is distinct from old.is_completed then
    if new.is_completed then
      if new.session_date > (now() at time zone 'Asia/Kolkata')::date then raise exception 'A session can only be marked completed on or after its date.'; end if;
      new.completed_at := now(); new.completed_by := who;
    else
      new.completed_at := null; new.completed_by := null;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_live_sessions_tracking on live_sessions;
create trigger trg_live_sessions_tracking before insert or update on live_sessions
  for each row execute function public.live_sessions_tracking();
