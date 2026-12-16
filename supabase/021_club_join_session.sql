-- 021: clubbed batches — join at a session, and sessions "only for" a clubbed batch (16 Dec 2026)
--
-- Example: SM-B-1115 MRCOG Part 2 Long Term holds the shared timetable. A 6-week intake is clubbed into it:
--   * 15-Nov "6 Weeks Introduction + LMS Orientation" stays in SM-B-1115's timetable with only_for_batch = the 6-week
--     batch: it is hidden from SM-B-1115's own calendar, numbering and progress, and shown only for the 6-week batch.
--   * The 6-week batch joins at SM-B-1115's "Session 30" (club_join_session_id). From that session on everything is
--     shared, and the 6-week batch numbers it Session 1, 2, 3 … If Session 30 is rescheduled, the join point moves too
--     (club_join_date is kept in step for older screens and reports).

alter table live_sessions add column if not exists only_for_batch uuid references batches(id) on delete set null;
alter table batches add column if not exists club_join_session_id uuid references live_sessions(id) on delete set null;
create index if not exists live_sessions_only_for_idx on live_sessions (only_for_batch) where only_for_batch is not null;

-- A session can be "only for" a batch that is clubbed into the session's own batch.
create or replace function public.live_sessions_only_for_check()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  if new.only_for_batch is not null and not exists (select 1 from batches c where c.id = new.only_for_batch and c.club_parent_id = new.batch_id) then
    raise exception 'A session can only be marked "only for" a batch that is clubbed with this batch.';
  end if;
  return new;
end;
$$;
drop trigger if exists trg_live_sessions_only_for on live_sessions;
create trigger trg_live_sessions_only_for before insert or update of only_for_batch, batch_id on live_sessions
  for each row execute function public.live_sessions_only_for_check();

-- Join session: must be a shared session of the main batch; club_join_date follows its date.
create or replace function public.batches_club_check()
returns trigger language plpgsql set search_path to 'public' as $$
declare p record; js record;
begin
  if new.club_parent_id is null then new.club_join_date := null; new.club_join_session_id := null; return new; end if;
  if new.club_parent_id = new.id then raise exception 'A batch can''t be clubbed with itself.'; end if;
  select id, batch_code, club_parent_id into p from batches where id = new.club_parent_id;
  if not found then raise exception 'The main batch was not found.'; end if;
  if p.club_parent_id is not null then raise exception 'Batch % is itself clubbed with another batch. Choose the main batch instead.', p.batch_code; end if;
  if tg_op = 'UPDATE' and exists (select 1 from batches c where c.club_parent_id = new.id) then
    raise exception 'Other batches are clubbed with this one, so it has to stay a main batch.';
  end if;
  if new.club_join_session_id is not null then
    select batch_id, session_date, only_for_batch into js from live_sessions where id = new.club_join_session_id;
    if not found or js.batch_id <> new.club_parent_id then raise exception 'The join session must be one of the main batch''s sessions.'; end if;
    if js.only_for_batch is not null and js.only_for_batch <> new.id then raise exception 'That session is only for another batch; choose a shared session.'; end if;
    new.club_join_date := js.session_date;
  end if;
  new.club_join_date := coalesce(new.club_join_date, new.start_date);
  return new;
end;
$$;

-- When the join session is rescheduled, the join date moves with it.
create or replace function public.live_sessions_club_join_follow()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  if new.session_date is distinct from old.session_date then
    update batches set club_join_date = new.session_date where club_join_session_id = new.id and club_join_date is distinct from new.session_date;
  end if;
  return new;
end;
$$;
drop trigger if exists trg_live_sessions_club_join_follow on live_sessions;
create trigger trg_live_sessions_club_join_follow after update of session_date on live_sessions
  for each row execute function public.live_sessions_club_join_follow();

-- Unclubbing (or moving) a batch clears "only for" marks that no longer fit.
create or replace function public.batches_club_unlink_only_for()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  if new.club_parent_id is distinct from old.club_parent_id then
    update live_sessions set only_for_batch = null where only_for_batch = new.id and batch_id is distinct from new.club_parent_id;
  end if;
  return new;
end;
$$;
drop trigger if exists trg_batches_club_unlink_only_for on batches;
create trigger trg_batches_club_unlink_only_for after update of club_parent_id on batches
  for each row execute function public.batches_club_unlink_only_for();

drop trigger if exists trg_batches_club_check on batches;
create trigger trg_batches_club_check before insert or update of club_parent_id, club_join_date, club_join_session_id, start_date on batches
  for each row execute function public.batches_club_check();
