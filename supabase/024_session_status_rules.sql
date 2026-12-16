-- 024: Postponed / Preponed / Cancelled need a real change (16 Dec 2026)
--   * Postponed: only when the session's start moves LATER in the same save.
--   * Preponed : only when the start moves EARLIER in the same save.
--   * Cancelled: only with a reason (live_sessions.cancel_reason).
--   * A new session can't be added as Postponed / Preponed.
--   Postponed / Preponed sessions are live on their new date (mentor to re-confirm → Confirmed).

alter table live_sessions add column if not exists cancel_reason text;

-- Session start in UTC minutes, same offsets as the app (IST +5:30, GMT 0, PST -8).
create or replace function public.session_start_utc(p_date date, p_start time, p_tz text)
returns bigint language sql immutable as $$
  select (extract(epoch from (p_date + p_start))::bigint / 60)
       - case upper(coalesce(p_tz, '')) when 'IST' then 330 when 'PST' then -480 else 0 end;
$$;

create or replace function public.live_sessions_status_rules()
returns trigger language plpgsql set search_path to 'public' as $$
declare o bigint; n bigint;
begin
  new.cancel_reason := nullif(trim(coalesce(new.cancel_reason, '')), '');
  if tg_op = 'INSERT' then
    if new.confirmation_status in ('Postponed', 'Preponed') then
      raise exception 'A new session can''t be % — add it as TBC or Confirmed. To move a session, edit it and change its date or time.', new.confirmation_status;
    end if;
    if new.confirmation_status = 'Cancelled' and new.cancel_reason is null then
      raise exception 'Please give a reason for cancelling this session.';
    end if;
    return new;
  end if;

  if new.confirmation_status is distinct from old.confirmation_status then
    o := public.session_start_utc(old.session_date, old.start_time, old.timezone);
    n := public.session_start_utc(new.session_date, new.start_time, new.timezone);
    if new.confirmation_status = 'Postponed' and n <= o then
      raise exception 'Postponed needs a new, later date or start time. Change the session''s date or time to the new slot first.';
    end if;
    if new.confirmation_status = 'Preponed' and n >= o then
      raise exception 'Preponed needs a new, earlier date or start time. Change the session''s date or time to the new slot first.';
    end if;
    if new.confirmation_status = 'Cancelled' and new.cancel_reason is null then
      raise exception 'Please give a reason for cancelling this session.';
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists trg_live_sessions_status_rules on live_sessions;
create trigger trg_live_sessions_status_rules before insert or update on live_sessions
  for each row execute function public.live_sessions_status_rules();
