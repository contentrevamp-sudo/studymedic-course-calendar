-- 031: A session can be Confirmed (or Postponed / Preponed, which are confirmed sessions on a new slot)
-- only when it has a mentor. A confirmed session's mentor can't be set back to TBC:
-- change the status to TBC first, or pick another mentor.  (19 Dec 2026)
create or replace function public.live_sessions_mentor_rule()
returns trigger language plpgsql set search_path to 'public' as $$
begin
  if new.confirmation_status in ('Confirmed', 'Postponed', 'Preponed')
     and (coalesce(new.is_tbc, false) or coalesce(cardinality(new.mentor_ids), 0) = 0)
     and (tg_op = 'INSERT'
          or new.confirmation_status is distinct from old.confirmation_status
          or new.is_tbc is distinct from old.is_tbc
          or new.mentor_ids is distinct from old.mentor_ids) then
    raise exception '% sessions need a mentor. Assign a mentor first, or keep the status as TBC.', new.confirmation_status;
  end if;
  return new;
end;
$$;
-- "zz" so it runs after the status is normalised (triggers of the same timing run in name order).
drop trigger if exists trg_live_sessions_zz_mentor_rule on live_sessions;
create trigger trg_live_sessions_zz_mentor_rule before insert or update on live_sessions
  for each row execute function public.live_sessions_mentor_rule();

-- Change requests: refuse asking to set a confirmed session's mentor to TBC (it could never be applied).
create or replace function public.session_changes_mentor_rule()
returns trigger language plpgsql set search_path to 'public' as $$
begin
  if new.kind = 'Mentor' or new.new_tbc is not null then
    if coalesce(new.new_tbc, false) and coalesce(new.new_status, new.old_status) in ('Confirmed', 'Postponed', 'Preponed') then
      raise exception 'A confirmed session needs a mentor, so its mentor can''t be changed to TBC. Choose another mentor, or set the session back to TBC first.';
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists trg_session_changes_mentor_rule on session_changes;
create trigger trg_session_changes_mentor_rule before insert on session_changes
  for each row execute function public.session_changes_mentor_rule();
