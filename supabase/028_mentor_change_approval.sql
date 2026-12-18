-- 028: changing the mentor of a Confirmed / schedule-sent session goes through Change Approvals (18 Dec 2026)
--   Same line as reschedule / cancel: Coordinator → Team Lead → Manager (applied) → Document Controller.
--   A request can change the slot and the mentor together. Until approved the session keeps its mentor.

alter table session_changes add column if not exists old_mentors uuid[];
alter table session_changes add column if not exists new_mentors uuid[];
alter table session_changes add column if not exists old_tbc boolean;
alter table session_changes add column if not exists new_tbc boolean;
alter table session_changes drop constraint if exists session_changes_kind_check;
alter table session_changes add constraint session_changes_kind_check check (kind in ('Reschedule', 'Cancel', 'Mentor'));

-- Same mentors? (order doesn't matter)
create or replace function public.same_mentors(a uuid[], b uuid[])
returns boolean language sql immutable as $$
  select coalesce((select array_agg(x order by x) from unnest(a) x), '{}') = coalesce((select array_agg(x order by x) from unnest(b) x), '{}');
$$;

create or replace function public.live_sessions_change_guard()
returns trigger language plpgsql set search_path to 'public' as $$
begin
  if public.app_user_id() is null or coalesce(current_setting('app.session_change_apply', true), '') = 'on' then return new; end if;
  if not public.session_needs_approval(old.confirmation_status, old.sched_status) then return new; end if;
  if (new.session_date, new.start_time, new.end_time, new.timezone) is distinct from (old.session_date, old.start_time, old.end_time, old.timezone) then
    raise exception 'This session is confirmed or its schedule has been sent, so a new date or time needs approval (Team Lead → Manager). Use "Request change".';
  end if;
  if coalesce(new.is_tbc, false) is distinct from coalesce(old.is_tbc, false) or not public.same_mentors(new.mentor_ids, old.mentor_ids) then
    raise exception 'This session is confirmed or its schedule has been sent, so changing the mentor needs approval (Team Lead → Manager). Use "Request change".';
  end if;
  if new.confirmation_status = 'Cancelled' and old.confirmation_status is distinct from 'Cancelled' then
    raise exception 'This session is confirmed or its schedule has been sent, so cancelling it needs approval (Team Lead → Manager). Use "Request change".';
  end if;
  return new;
end;
$$;

create or replace function public.session_change_apply(p_id uuid)
returns void language plpgsql security definer set search_path to 'public' as $$
declare r session_changes; s live_sessions; who text; note text; fmt text := 'DD-Mon-YYYY';
begin
  select * into r from session_changes where id = p_id;
  select * into s from live_sessions where id = r.session_id for update;
  who := concat_ws(', ',
    case when r.tl_by is not null then 'TL ' || coalesce((select full_name from app_users where user_id = r.tl_by), r.tl_by) end,
    case when r.mgr_by is not null then 'Manager ' || coalesce((select full_name from app_users where user_id = r.mgr_by), r.mgr_by) end);
  if r.kind = 'Cancel' then
    note := format('Cancelled: %s (approved by %s)', r.reason, who);
  else
    note := concat_ws('; ',
      case when r.new_date is not null then format('Rescheduled from %s %s–%s %s', to_char(r.old_date, fmt), to_char(r.old_start, 'HH24:MI'), to_char(r.old_end, 'HH24:MI'), r.old_tz) end,
      case when r.new_tbc is not null then format('Mentor changed from %s to %s',
        case when r.old_tbc then 'TBC' else coalesce(nullif(public.mentor_names(r.old_mentors), ''), 'TBC') end,
        case when r.new_tbc then 'TBC' else coalesce(nullif(public.mentor_names(r.new_mentors), ''), 'TBC') end) end)
      || format(': %s (approved by %s)', r.reason, who);
  end if;
  perform set_config('app.session_change_apply', 'on', true);
  update live_sessions set
      session_date = coalesce(r.new_date, session_date),
      session_month = to_char(coalesce(r.new_date, session_date), 'FMMonth'),
      start_time = coalesce(r.new_start, start_time),
      end_time = coalesce(r.new_end, end_time),
      timezone = coalesce(r.new_tz, timezone),
      mentor_ids = case when r.new_tbc is null then mentor_ids when r.new_tbc then '{}'::uuid[] else r.new_mentors end,
      is_tbc = coalesce(r.new_tbc, is_tbc),
      confirmation_status = r.new_status,
      cancel_reason = case when r.kind = 'Cancel' then r.reason else cancel_reason end,
      remarks = concat_ws(' | ', nullif(trim(coalesce(remarks, '')), ''), note)
    where id = r.session_id;
  perform set_config('app.session_change_apply', '', true);
  update session_changes set stage = 'Approved', applied_at = now(), updated_at = now() where id = p_id;
end;
$$;
revoke execute on function public.session_change_apply(uuid) from public, anon, authenticated;

drop function if exists public.request_session_change(uuid, date, time, time, text, boolean, text);
create or replace function public.request_session_change(p_session uuid, p_new_date date, p_new_start time, p_new_end time, p_new_tz text,
    p_cancel boolean, p_reason text, p_new_mentors uuid[] default null, p_mentor_tbc boolean default null)
returns json language plpgsql security definer set search_path to 'public' as $$
declare
  me app_users := public.app_current_user(); s live_sessions; b batches; r session_changes;
  o bigint; n bigint; st text; stg text; reason text := nullif(trim(coalesce(p_reason, '')), '');
  slot_changed boolean := false; mentor_changed boolean := false; new_tbc boolean; new_m uuid[]; kind text;
begin
  if me.user_id is null then raise exception 'Please sign in again.'; end if;
  if me.role not in ('Coordinator', 'TeamLead', 'Manager', 'SuperAdmin') then
    raise exception 'Only the course coordinator, team lead or a manager can reschedule, cancel or change the mentor of sessions.';
  end if;
  select * into s from live_sessions where id = p_session for update;
  if not found then raise exception 'Session not found.'; end if;
  if me.role not in ('Manager', 'SuperAdmin') and not (public.app_has_perm('sessions', 'edit') and public.app_in_scope(s.batch_id)) then
    raise exception 'You can only change sessions of batches you look after.';
  end if;
  select * into b from batches where id = s.batch_id;
  if reason is null then raise exception 'Please give a reason for the change.'; end if;
  if exists (select 1 from session_changes where session_id = p_session and stage in ('Team Lead', 'Manager')) then
    raise exception 'A change for this session is already waiting for approval. Withdraw it first to ask for a different one.';
  end if;
  if s.confirmation_status = 'Cancelled' then raise exception 'This session is already cancelled.'; end if;

  if coalesce(p_cancel, false) then
    st := 'Cancelled'; kind := 'Cancel';
  else
    -- mentor
    if p_new_mentors is not null or p_mentor_tbc is not null then
      new_tbc := coalesce(p_mentor_tbc, false) or coalesce(cardinality(p_new_mentors), 0) = 0;
      new_m := case when new_tbc then '{}'::uuid[] else p_new_mentors end;
      mentor_changed := new_tbc is distinct from coalesce(s.is_tbc, false) or not public.same_mentors(new_m, s.mentor_ids);
    end if;
    -- slot
    if p_new_date is not null then
      if p_new_start is null or p_new_end is null then raise exception 'Choose the new start and end time.'; end if;
      slot_changed := (p_new_date, p_new_start, p_new_end, coalesce(p_new_tz, s.timezone)) is distinct from (s.session_date, s.start_time, s.end_time, s.timezone);
    end if;
    if not slot_changed and not mentor_changed then raise exception 'Nothing to change: the new date, time and mentor are the same as now.'; end if;
    kind := case when slot_changed then 'Reschedule' else 'Mentor' end;
    st := s.confirmation_status;
    if slot_changed then
      o := public.session_start_utc(s.session_date, s.start_time, s.timezone);
      n := public.session_start_utc(p_new_date, p_new_start, coalesce(p_new_tz, s.timezone));
      st := case when n > o then 'Postponed' when n < o then 'Preponed' else s.confirmation_status end;
    end if;
  end if;

  stg := case me.role when 'Coordinator' then 'Team Lead' when 'TeamLead' then 'Manager' else 'Approved' end;
  insert into session_changes (session_id, batch_id, kind, old_date, old_start, old_end, old_tz, old_status,
      new_date, new_start, new_end, new_tz, new_status, old_mentors, new_mentors, old_tbc, new_tbc,
      reason, stage, requested_by, requested_role, tl_by, tl_at, tl_note, mgr_by, mgr_at, mgr_note)
    values (s.id, s.batch_id, kind,
      s.session_date, s.start_time, s.end_time, s.timezone, s.confirmation_status,
      case when slot_changed then p_new_date end, case when slot_changed then p_new_start end,
      case when slot_changed then p_new_end end, case when slot_changed then coalesce(p_new_tz, s.timezone) end,
      st,
      case when mentor_changed then s.mentor_ids end, case when mentor_changed then new_m end,
      case when mentor_changed then coalesce(s.is_tbc, false) end, case when mentor_changed then new_tbc end,
      reason, case when stg = 'Approved' then 'Manager' else stg end, me.user_id, me.role,
      case when me.role <> 'Coordinator' then me.user_id end, case when me.role <> 'Coordinator' then now() end,
      case when me.role <> 'Coordinator' then 'Raised by ' || case me.role when 'TeamLead' then 'the Team Lead' else 'a ' || lower(me.role) end end,
      case when stg = 'Approved' then me.user_id end, case when stg = 'Approved' then now() end,
      case when stg = 'Approved' then 'Raised by ' || case me.role when 'SuperAdmin' then 'a Super Admin' else 'the Manager' end end)
    returning * into r;

  perform log_activity('Requested', 'Session change', r.id::text, s.batch_id,
    format('%s requested for %s %s (%s %s): %s%s%s', case kind when 'Cancel' then 'Cancellation' when 'Mentor' then 'Mentor change' else 'Reschedule' end,
      coalesce(b.batch_code, b.batch_name), s.session_no, to_char(s.session_date, 'DD-Mon-YYYY'), to_char(s.start_time, 'HH24:MI'),
      case when slot_changed then format('→ %s %s–%s. ', to_char(p_new_date, 'DD-Mon-YYYY'), to_char(p_new_start, 'HH24:MI'), to_char(p_new_end, 'HH24:MI')) else '' end,
      case when mentor_changed then format('Mentor %s → %s. ', case when s.is_tbc then 'TBC' else coalesce(nullif(public.mentor_names(s.mentor_ids), ''), 'TBC') end,
                                        case when new_tbc then 'TBC' else coalesce(nullif(public.mentor_names(new_m), ''), 'TBC') end) else '' end,
      reason), null);

  if stg = 'Approved' then perform public.session_change_apply(r.id); end if;
  select * into r from session_changes where id = r.id;
  return row_to_json(r);
end;
$$;
grant execute on function public.request_session_change(uuid, date, time, time, text, boolean, text, uuid[], boolean) to anon, authenticated;
