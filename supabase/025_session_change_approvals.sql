-- 025: approval line for rescheduling / cancelling sessions (16 Dec 2026)
--   Needed when the session is Confirmed / Postponed / Preponed, or its schedule has been sent.
--   (TBC sessions still being planned, schedule not sent, can be moved freely.)
--   Coordinator asks → batch's Team Lead approves → Manager approves → change is applied to the session
--   → Document Controller marks "Updated in tracker".
--   A Team Lead's request skips the Team Lead step; a Manager / Super Admin's change is applied at once.
--   Until the Manager approves, the session keeps its current slot.

create table if not exists session_changes (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references live_sessions(id) on delete cascade,
  batch_id uuid not null references batches(id) on delete cascade,
  kind text not null check (kind in ('Reschedule', 'Cancel')),
  old_date date, old_start time, old_end time, old_tz text, old_status text,
  new_date date, new_start time, new_end time, new_tz text, new_status text,
  reason text not null,
  stage text not null check (stage in ('Team Lead', 'Manager', 'Approved', 'Rejected', 'Withdrawn')),
  requested_by text not null, requested_role text, requested_at timestamptz not null default now(),
  tl_by text, tl_at timestamptz, tl_note text,
  mgr_by text, mgr_at timestamptz, mgr_note text,
  applied_at timestamptz,
  rejected_by text, rejected_at timestamptz, rejected_stage text, reject_note text,
  withdrawn_at timestamptz,
  dc_by text, dc_at timestamptz, dc_note text,
  updated_at timestamptz not null default now()
);
create unique index if not exists session_changes_one_open on session_changes (session_id) where stage in ('Team Lead', 'Manager');
create index if not exists session_changes_stage_idx on session_changes (stage, requested_at desc);
create index if not exists session_changes_batch_idx on session_changes (batch_id);

alter table session_changes enable row level security;
drop policy if exists session_changes_read on session_changes;
create policy session_changes_read on session_changes for select using (public.app_is_signed_in());
-- No direct writes: only the functions below change requests.
grant select on session_changes to anon, authenticated;

-- Does a change to this session need approval?
create or replace function public.session_needs_approval(p_status text, p_sched text)
returns boolean language sql immutable as $$
  select coalesce(p_status, '') in ('Confirmed', 'Postponed', 'Preponed') or coalesce(p_sched, 'Not sent') <> 'Not sent';
$$;

-- Block direct reschedules / cancellations of such sessions (they must go through the approval line).
create or replace function public.live_sessions_change_guard()
returns trigger language plpgsql set search_path to 'public' as $$
begin
  if public.app_user_id() is null or coalesce(current_setting('app.session_change_apply', true), '') = 'on' then return new; end if;
  if not public.session_needs_approval(old.confirmation_status, old.sched_status) then return new; end if;
  if (new.session_date, new.start_time, new.end_time, new.timezone) is distinct from (old.session_date, old.start_time, old.end_time, old.timezone) then
    raise exception 'This session is confirmed or its schedule has been sent, so a new date or time needs approval (Team Lead → Manager). Use "Request change".';
  end if;
  if new.confirmation_status = 'Cancelled' and old.confirmation_status is distinct from 'Cancelled' then
    raise exception 'This session is confirmed or its schedule has been sent, so cancelling it needs approval (Team Lead → Manager). Use "Request change".';
  end if;
  return new;
end;
$$;
drop trigger if exists trg_live_sessions_change_guard on live_sessions;
create trigger trg_live_sessions_change_guard before update on live_sessions
  for each row execute function public.live_sessions_change_guard();

-- Apply an approved request to the session (internal).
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
    note := format('Rescheduled from %s %s–%s %s: %s (approved by %s)', to_char(r.old_date, fmt), to_char(r.old_start, 'HH24:MI'), to_char(r.old_end, 'HH24:MI'), r.old_tz, r.reason, who);
  end if;
  perform set_config('app.session_change_apply', 'on', true);
  update live_sessions set
      session_date = coalesce(r.new_date, session_date),
      session_month = to_char(coalesce(r.new_date, session_date), 'FMMonth'),
      start_time = coalesce(r.new_start, start_time),
      end_time = coalesce(r.new_end, end_time),
      timezone = coalesce(r.new_tz, timezone),
      confirmation_status = r.new_status,
      cancel_reason = case when r.kind = 'Cancel' then r.reason else cancel_reason end,
      remarks = concat_ws(' | ', nullif(trim(coalesce(remarks, '')), ''), note)
    where id = r.session_id;
  perform set_config('app.session_change_apply', '', true);
  update session_changes set stage = 'Approved', applied_at = now(), updated_at = now() where id = p_id;
end;
$$;
revoke execute on function public.session_change_apply(uuid) from public, anon, authenticated;

-- Ask for a reschedule (new date / time) or a cancellation.
create or replace function public.request_session_change(p_session uuid, p_new_date date, p_new_start time, p_new_end time, p_new_tz text, p_cancel boolean, p_reason text)
returns json language plpgsql security definer set search_path to 'public' as $$
declare
  me app_users := public.app_current_user(); s live_sessions; b batches; r session_changes;
  o bigint; n bigint; st text; stg text; reason text := nullif(trim(coalesce(p_reason, '')), '');
begin
  if me.user_id is null then raise exception 'Please sign in again.'; end if;
  if me.role not in ('Coordinator', 'TeamLead', 'Manager', 'SuperAdmin') then
    raise exception 'Only the course coordinator, team lead or a manager can reschedule or cancel sessions.';
  end if;
  select * into s from live_sessions where id = p_session for update;
  if not found then raise exception 'Session not found.'; end if;
  if me.role not in ('Manager', 'SuperAdmin') and not (public.app_has_perm('sessions', 'edit') and public.app_in_scope(s.batch_id)) then
    raise exception 'You can only reschedule or cancel sessions of batches you look after.';
  end if;
  select * into b from batches where id = s.batch_id;
  if reason is null then raise exception 'Please give a reason for the change.'; end if;
  if exists (select 1 from session_changes where session_id = p_session and stage in ('Team Lead', 'Manager')) then
    raise exception 'A change for this session is already waiting for approval. Withdraw it first to ask for a different one.';
  end if;
  if s.confirmation_status = 'Cancelled' then raise exception 'This session is already cancelled.'; end if;

  if coalesce(p_cancel, false) then
    st := 'Cancelled';
  else
    if p_new_date is null or p_new_start is null or p_new_end is null then raise exception 'Choose the new date and time.'; end if;
    if (p_new_date, p_new_start, p_new_end, coalesce(p_new_tz, s.timezone)) = (s.session_date, s.start_time, s.end_time, s.timezone) then
      raise exception 'The new date and time are the same as now.';
    end if;
    o := public.session_start_utc(s.session_date, s.start_time, s.timezone);
    n := public.session_start_utc(p_new_date, p_new_start, coalesce(p_new_tz, s.timezone));
    st := case when n > o then 'Postponed' when n < o then 'Preponed' else s.confirmation_status end;   -- only the end time moved: keep status
  end if;

  stg := case me.role when 'Coordinator' then 'Team Lead' when 'TeamLead' then 'Manager' else 'Approved' end;
  insert into session_changes (session_id, batch_id, kind, old_date, old_start, old_end, old_tz, old_status,
      new_date, new_start, new_end, new_tz, new_status, reason, stage, requested_by, requested_role,
      tl_by, tl_at, tl_note, mgr_by, mgr_at, mgr_note)
    values (s.id, s.batch_id, case when p_cancel then 'Cancel' else 'Reschedule' end,
      s.session_date, s.start_time, s.end_time, s.timezone, s.confirmation_status,
      case when p_cancel then null else p_new_date end, case when p_cancel then null else p_new_start end,
      case when p_cancel then null else p_new_end end, case when p_cancel then null else coalesce(p_new_tz, s.timezone) end,
      st, reason, case when stg = 'Approved' then 'Manager' else stg end, me.user_id, me.role,
      case when me.role <> 'Coordinator' then me.user_id end, case when me.role <> 'Coordinator' then now() end,
      case when me.role <> 'Coordinator' then 'Raised by ' || case me.role when 'TeamLead' then 'the Team Lead' else 'a ' || lower(me.role) end end,
      case when stg = 'Approved' then me.user_id end, case when stg = 'Approved' then now() end,
      case when stg = 'Approved' then 'Raised by ' || case me.role when 'SuperAdmin' then 'a Super Admin' else 'the Manager' end end)
    returning * into r;

  perform log_activity('Requested', 'Session change', r.id::text, s.batch_id,
    format('%s requested for %s %s (%s %s): %s%s', case when p_cancel then 'Cancellation' else 'Reschedule' end,
      coalesce(b.batch_code, b.batch_name), s.session_no, to_char(s.session_date, 'DD-Mon-YYYY'), to_char(s.start_time, 'HH24:MI'),
      case when p_cancel then '' else format('→ %s %s–%s. ', to_char(p_new_date, 'DD-Mon-YYYY'), to_char(p_new_start, 'HH24:MI'), to_char(p_new_end, 'HH24:MI')) end,
      reason), null);

  if stg = 'Approved' then perform public.session_change_apply(r.id); end if;
  select * into r from session_changes where id = r.id;
  return row_to_json(r);
end;
$$;

-- Team Lead / Manager approves or rejects.
create or replace function public.decide_session_change(p_id uuid, p_approve boolean, p_note text)
returns json language plpgsql security definer set search_path to 'public' as $$
declare me app_users := public.app_current_user(); r session_changes; b batches; note text := nullif(trim(coalesce(p_note, '')), ''); ok boolean;
begin
  if me.user_id is null then raise exception 'Please sign in again.'; end if;
  select * into r from session_changes where id = p_id for update;
  if not found then raise exception 'Request not found.'; end if;
  if r.stage not in ('Team Lead', 'Manager') then raise exception 'This request is already %.', lower(r.stage); end if;
  select * into b from batches where id = r.batch_id;
  if r.stage = 'Team Lead' then
    ok := me.role = 'SuperAdmin' or (me.role = 'TeamLead' and (b.team_lead_id = me.user_id or b.team_lead_id is null));
    if not ok then raise exception 'Only the batch''s Team Lead (%) can approve this step.', coalesce((select full_name from app_users where user_id = b.team_lead_id), 'not set'); end if;
  else
    ok := me.role in ('Manager', 'SuperAdmin');
    if not ok then raise exception 'Only a Manager can approve this step.'; end if;
  end if;
  if r.requested_by = me.user_id and me.role <> 'SuperAdmin' then raise exception 'You can''t approve your own request.'; end if;

  if not coalesce(p_approve, false) then
    if note is null then raise exception 'Please give a reason for rejecting.'; end if;
    update session_changes set stage = 'Rejected', rejected_by = me.user_id, rejected_at = now(), rejected_stage = r.stage,
      reject_note = note, updated_at = now() where id = p_id;
    perform log_activity('Rejected', 'Session change', r.id::text, r.batch_id,
      format('%s request for %s rejected at %s step by %s: %s', r.kind, coalesce(b.batch_code, b.batch_name), r.stage, me.full_name, note), null);
  elsif r.stage = 'Team Lead' then
    update session_changes set stage = 'Manager', tl_by = me.user_id, tl_at = now(), tl_note = note, updated_at = now() where id = p_id;
    perform log_activity('Approved', 'Session change', r.id::text, r.batch_id,
      format('%s request for %s approved by Team Lead %s; now with the Manager', r.kind, coalesce(b.batch_code, b.batch_name), me.full_name), null);
  else
    update session_changes set mgr_by = me.user_id, mgr_at = now(), mgr_note = note, updated_at = now() where id = p_id;
    perform public.session_change_apply(p_id);
    perform log_activity('Approved', 'Session change', r.id::text, r.batch_id,
      format('%s request for %s approved by Manager %s and applied', r.kind, coalesce(b.batch_code, b.batch_name), me.full_name), null);
  end if;
  select * into r from session_changes where id = p_id;
  return row_to_json(r);
end;
$$;

-- The person who asked (or a Super Admin) withdraws a request that is still waiting.
create or replace function public.withdraw_session_change(p_id uuid)
returns json language plpgsql security definer set search_path to 'public' as $$
declare me app_users := public.app_current_user(); r session_changes;
begin
  select * into r from session_changes where id = p_id for update;
  if not found then raise exception 'Request not found.'; end if;
  if r.stage not in ('Team Lead', 'Manager') then raise exception 'Only a request that is still waiting can be withdrawn.'; end if;
  if r.requested_by is distinct from me.user_id and me.role is distinct from 'SuperAdmin' then raise exception 'Only the person who asked can withdraw this request.'; end if;
  update session_changes set stage = 'Withdrawn', withdrawn_at = now(), updated_at = now() where id = p_id returning * into r;
  perform log_activity('Withdrawn', 'Session change', r.id::text, r.batch_id, format('%s request withdrawn by %s', r.kind, me.full_name), null);
  return row_to_json(r);
end;
$$;

-- Document Controller: the approved change has been updated in the session tracker.
create or replace function public.ack_session_change(p_id uuid, p_note text)
returns json language plpgsql security definer set search_path to 'public' as $$
declare me app_users := public.app_current_user(); r session_changes;
begin
  if me.role is distinct from 'DocumentController' and me.role is distinct from 'SuperAdmin' then
    raise exception 'Only the Document Controller marks changes as updated in the tracker.';
  end if;
  select * into r from session_changes where id = p_id for update;
  if not found then raise exception 'Request not found.'; end if;
  if r.stage <> 'Approved' then raise exception 'Only approved changes can be marked as updated in the tracker.'; end if;
  if r.dc_at is not null then raise exception 'Already marked as updated in the tracker.'; end if;
  update session_changes set dc_by = me.user_id, dc_at = now(), dc_note = nullif(trim(coalesce(p_note, '')), ''), updated_at = now()
    where id = p_id returning * into r;
  perform log_activity('Updated', 'Session change', r.id::text, r.batch_id, format('Approved %s marked as updated in the tracker by %s', lower(r.kind), me.full_name), null);
  return row_to_json(r);
end;
$$;

grant execute on function public.request_session_change(uuid, date, time, time, text, boolean, text) to anon, authenticated;
grant execute on function public.decide_session_change(uuid, boolean, text) to anon, authenticated;
grant execute on function public.withdraw_session_change(uuid) to anon, authenticated;
grant execute on function public.ack_session_change(uuid, text) to anon, authenticated;

-- Page "Change Approvals": everyone can see the approval line (each role acts at its own step).
insert into app_modules (key, name, category, description, actions, sort) values
  ('change_approvals', 'Change Approvals', 'Course Management', 'Reschedule / cancellation requests and their approval line (Team Lead → Manager → Document Controller)', '{view}', 65)
on conflict (key) do nothing;
insert into role_permissions (role_key, module_key, action)
select key, 'change_approvals', 'view' from app_roles where key <> 'SuperAdmin'
on conflict do nothing;
select public.rbac_audit('Module registered', 'module', 'change_approvals', 'Change Approvals', null, null, jsonb_build_object('actions', array['view']),
  'New module "Change Approvals" (session reschedule / cancellation approvals) added and View granted to every role');

-- The tracking trigger keeps a session as it was when the person saving can't edit sessions of that batch.
-- An approved change is applied by the approval function, so let it through.
create or replace function public.live_sessions_tracking()
 returns trigger language plpgsql security definer set search_path to 'public' as $function$
declare
  who text := public.app_user_id();
  fmt text;
  priv boolean := (session_user in ('postgres', 'supabase_admin') and who is null) or coalesce(current_setting('app.session_change_apply', true), '') = 'on';
  can_sent boolean := priv or public.app_has_perm('schedule_sent', 'edit');
  s_status text; s_at timestamptz; s_by text; s_date date; s_start time; s_end time; s_note text;
begin
  if tg_op = 'INSERT' then
    if not can_sent then
      new.sched_status := 'Not sent'; new.sched_sent_at := null; new.sched_sent_by := null;
      new.sched_sent_date := null; new.sched_sent_start := null; new.sched_sent_end := null; new.sched_note := null;
    end if;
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
  end if;

  if new.sched_status = 'Sent' and (old.sched_status is distinct from 'Sent' or new.sched_sent_at is distinct from old.sched_sent_at) then
    new.sched_sent_at := now();
    new.sched_sent_by := who;
    new.sched_sent_date := new.session_date; new.sched_sent_start := new.start_time; new.sched_sent_end := new.end_time;
    new.sched_note := null;
  elsif new.sched_status = 'Not sent' and old.sched_status is distinct from 'Not sent' then
    new.sched_sent_at := null; new.sched_sent_by := null; new.sched_sent_date := null;
    new.sched_sent_start := null; new.sched_sent_end := null; new.sched_note := null;
  end if;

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
