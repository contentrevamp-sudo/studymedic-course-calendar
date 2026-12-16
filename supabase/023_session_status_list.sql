-- 023: Confirmation Status list is now TBC / Confirmed / Postponed / Preponed / Cancelled (16 Dec 2026).
--   Removed: Pending, Newly added Module, Not done. "To be confirmed" is renamed TBC.
--   Old values sent by a page that hasn't refreshed yet are turned into the new ones.

create or replace function public.live_sessions_status_normalise()
returns trigger language plpgsql set search_path to 'public' as $$
begin
  new.confirmation_status := case coalesce(trim(new.confirmation_status), '')
    when '' then 'TBC'
    when 'To be confirmed' then 'TBC'
    when 'Pending' then 'TBC'
    when 'Newly added Module' then 'TBC'
    when 'Not done' then 'Cancelled'
    else trim(new.confirmation_status) end;
  return new;
end;
$$;
drop trigger if exists trg_live_sessions_status_normalise on live_sessions;
create trigger trg_live_sessions_status_normalise before insert or update of confirmation_status on live_sessions
  for each row execute function public.live_sessions_status_normalise();

update live_sessions set confirmation_status = confirmation_status
  where confirmation_status in ('To be confirmed', 'Pending', 'Newly added Module', 'Not done') or confirmation_status is null;

alter table live_sessions alter column confirmation_status set default 'TBC';
alter table live_sessions drop constraint if exists live_sessions_confirmation_status_check;
alter table live_sessions add constraint live_sessions_confirmation_status_check
  check (confirmation_status in ('TBC', 'Confirmed', 'Postponed', 'Preponed', 'Cancelled'));
