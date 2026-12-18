-- 027: Schedule Sent rules (18 Dec 2026)
--   * Only a Confirmed session with a mentor can be marked as sent (not TBC / Postponed / Preponed / mentor TBC).
--     A cancelled session that had been sent can be marked as sent again (= the cancellation was sent).
--   * What was sent is remembered: date, time, timezone, mentors, session no / topic, status.
--   * Any later change to those turns the session into "Resend needed" with a note of what changed;
--     changing it back to what was sent returns it to "Sent".
--   * A session that was marked sent while it was still not confirmed is "Resend needed" until it is
--     confirmed and sent again.

alter table live_sessions add column if not exists sched_sent_tz text;
alter table live_sessions add column if not exists sched_sent_mentors uuid[];
alter table live_sessions add column if not exists sched_sent_tbc boolean;
alter table live_sessions add column if not exists sched_sent_no text;
alter table live_sessions add column if not exists sched_sent_name text;
alter table live_sessions add column if not exists sched_sent_status text;

create or replace function public.live_sessions_tracking()
 returns trigger language plpgsql security definer set search_path to 'public' as $function$
declare
  who text := public.app_user_id();
  fmt text := 'DD-Mon-YYYY';
  priv boolean := (session_user in ('postgres', 'supabase_admin') and who is null) or coalesce(current_setting('app.session_change_apply', true), '') = 'on';
  can_sent boolean := priv or public.app_has_perm('schedule_sent', 'edit');
  s_status text; s_at timestamptz; s_by text; s_date date; s_start time; s_end time; s_note text;
  why text; changes text[];
begin
  if tg_op = 'INSERT' then
    if not can_sent then
      new.sched_status := 'Not sent'; new.sched_sent_at := null; new.sched_sent_by := null;
      new.sched_sent_date := null; new.sched_sent_start := null; new.sched_sent_end := null; new.sched_note := null;
    end if;
    new.sched_status := 'Not sent';   -- a new session has never been sent
    if new.is_completed then
      if new.session_date > (now() at time zone 'Asia/Kolkata')::date then raise exception 'A session can only be marked completed on or after its date.'; end if;
      new.completed_at := coalesce(new.completed_at, now()); new.completed_by := coalesce(new.completed_by, who);
    end if;
    return new;
  end if;

  if not priv and not (public.app_has_perm('sessions', 'edit') and public.app_in_scope(old.batch_id)) then
    s_status := new.sched_status; s_at := new.sched_sent_at; s_by := new.sched_sent_by; s_date := new.sched_sent_date;
    s_start := new.sched_sent_start; s_end := new.sched_sent_end; s_note := new.sched_note;
    new := old;
    new.sched_status := s_status; new.sched_sent_at := s_at; new.sched_sent_by := s_by; new.sched_sent_date := s_date;
    new.sched_sent_start := s_start; new.sched_sent_end := s_end; new.sched_note := s_note;
  end if;

  if not can_sent then
    new.sched_status := old.sched_status; new.sched_sent_at := old.sched_sent_at; new.sched_sent_by := old.sched_sent_by;
    new.sched_sent_date := old.sched_sent_date; new.sched_sent_start := old.sched_sent_start;
    new.sched_sent_end := old.sched_sent_end; new.sched_note := old.sched_note;
    new.sched_sent_tz := old.sched_sent_tz; new.sched_sent_mentors := old.sched_sent_mentors; new.sched_sent_tbc := old.sched_sent_tbc;
    new.sched_sent_no := old.sched_sent_no; new.sched_sent_name := old.sched_sent_name; new.sched_sent_status := old.sched_sent_status;
  end if;

  -- Marking as sent: only a confirmed session with a mentor (or a cancellation of one that had been sent).
  if new.sched_status = 'Sent' and (old.sched_status is distinct from 'Sent' or new.sched_sent_at is distinct from old.sched_sent_at) then
    why := case
      when new.confirmation_status = 'Cancelled' and old.sched_sent_date is not null then null
      when new.confirmation_status = 'Cancelled' then 'it is cancelled and was never sent'
      when new.confirmation_status in ('Postponed', 'Preponed') then 'it was ' || lower(new.confirmation_status) || ' and the mentor has not re-confirmed yet'
      when new.confirmation_status is distinct from 'Confirmed' then 'it is still TBC (not confirmed)'
      when coalesce(new.is_tbc, false) or coalesce(cardinality(new.mentor_ids), 0) = 0 then 'no mentor is assigned (mentor TBC)'
      end;
    if why is not null and not priv then
      raise exception '% (%) can''t be marked as sent: %. Only confirmed sessions with a mentor can be sent.',
        coalesce(new.session_no, 'This session'), to_char(new.session_date, fmt), why;
    end if;
    new.sched_sent_at := now();
    new.sched_sent_by := who;
    new.sched_sent_date := new.session_date; new.sched_sent_start := new.start_time; new.sched_sent_end := new.end_time;
    new.sched_sent_tz := new.timezone; new.sched_sent_mentors := new.mentor_ids; new.sched_sent_tbc := coalesce(new.is_tbc, false);
    new.sched_sent_no := new.session_no; new.sched_sent_name := new.session_name; new.sched_sent_status := new.confirmation_status;
    new.sched_note := null;
  elsif new.sched_status = 'Not sent' and old.sched_status is distinct from 'Not sent' then
    new.sched_sent_at := null; new.sched_sent_by := null; new.sched_sent_date := null;
    new.sched_sent_start := null; new.sched_sent_end := null; new.sched_note := null;
    new.sched_sent_tz := null; new.sched_sent_mentors := null; new.sched_sent_tbc := null;
    new.sched_sent_no := null; new.sched_sent_name := null; new.sched_sent_status := null;
  end if;

  -- After sending: compare with what was sent.
  if new.sched_status in ('Sent', 'Resend needed') and new.sched_sent_date is not null then
    changes := array_remove(array[
      case when new.sched_sent_status is not null and new.sched_sent_status not in ('Confirmed', 'Cancelled')
           then 'it was sent before the session was confirmed' end,
      case when new.session_date is distinct from new.sched_sent_date
           then format('date %s → %s', to_char(new.sched_sent_date, fmt), to_char(new.session_date, fmt)) end,
      case when (new.start_time, new.end_time) is distinct from (new.sched_sent_start, new.sched_sent_end)
           then format('time %s–%s → %s–%s', to_char(new.sched_sent_start, 'HH24:MI'), to_char(new.sched_sent_end, 'HH24:MI'),
                       to_char(new.start_time, 'HH24:MI'), to_char(new.end_time, 'HH24:MI')) end,
      case when new.sched_sent_tz is not null and new.timezone is distinct from new.sched_sent_tz
           then format('timezone %s → %s', new.sched_sent_tz, new.timezone) end,
      case when new.sched_sent_tbc is not null and (
             coalesce(new.is_tbc, false) is distinct from new.sched_sent_tbc
             or (select array_agg(x order by x) from unnest(new.mentor_ids) x) is distinct from (select array_agg(x order by x) from unnest(new.sched_sent_mentors) x))
           then case when coalesce(new.is_tbc, false) or coalesce(cardinality(new.mentor_ids), 0) = 0 then 'mentor changed to TBC' else 'mentor changed' end end,
      case when new.sched_sent_name is not null and (new.session_name is distinct from new.sched_sent_name or new.session_no is distinct from new.sched_sent_no)
           then 'session / topic changed' end,
      case when new.sched_sent_status in ('Confirmed', 'Cancelled') and new.confirmation_status is distinct from new.sched_sent_status
           then format('status %s → %s', new.sched_sent_status, new.confirmation_status) end
    ], null);
    if coalesce(cardinality(changes), 0) = 0 then
      new.sched_status := 'Sent'; new.sched_note := null;
    else
      new.sched_status := 'Resend needed';
      new.sched_note := 'Changed after sending: ' || array_to_string(changes, '; ');
    end if;
  end if;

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
$function$;

-- Sessions already sent: remember what they were sent as (their date / time were stored already;
-- the other details are taken as they are now, and the status as it was when sent if it wasn't confirmed).
update live_sessions set
    sched_sent_tz = timezone, sched_sent_mentors = mentor_ids, sched_sent_tbc = coalesce(is_tbc, false),
    sched_sent_no = session_no, sched_sent_name = session_name, sched_sent_status = confirmation_status
  where sched_status in ('Sent', 'Resend needed') and sched_sent_status is null;
