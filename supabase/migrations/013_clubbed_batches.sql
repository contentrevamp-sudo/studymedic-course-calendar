-- 013: Clubbed batches. A batch can run inside a "main" batch from a join date:
-- it follows the main batch's sessions from that date (they are stored only once,
-- so a mentor is never booked twice) and may also have a few sessions of its own.
alter table public.batches
  add column if not exists club_parent_id uuid references public.batches(id) on delete set null,
  add column if not exists club_join_date date;
create index if not exists batches_club_parent_idx on public.batches(club_parent_id);

create or replace function public.batches_club_check()
returns trigger language plpgsql set search_path = public
as $$
declare p record;
begin
  if new.club_parent_id is null then
    new.club_join_date := null;
    return new;
  end if;
  if new.club_parent_id = new.id then
    raise exception 'A batch can''t be clubbed with itself.';
  end if;
  select id, batch_code, club_parent_id into p from batches where id = new.club_parent_id;
  if not found then raise exception 'The main batch was not found.'; end if;
  if p.club_parent_id is not null then
    raise exception 'Batch % is itself clubbed with another batch. Choose the main batch instead.', p.batch_code;
  end if;
  if tg_op = 'UPDATE' and exists (select 1 from batches c where c.club_parent_id = new.id) then
    raise exception 'Other batches are clubbed with this one, so it has to stay a main batch.';
  end if;
  new.club_join_date := coalesce(new.club_join_date, new.start_date);
  return new;
end;
$$;

drop trigger if exists trg_batches_club_check on public.batches;
create trigger trg_batches_club_check before insert or update of club_parent_id, club_join_date, start_date
  on public.batches for each row execute function public.batches_club_check();
