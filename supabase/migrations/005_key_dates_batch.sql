-- Key dates can belong to one batch (batch_id set) or to every batch of a stream (batch_id empty).
alter table public.stream_key_dates
  add column if not exists batch_id uuid references public.batches(id) on delete cascade;
create index if not exists stream_key_dates_batch_idx on public.stream_key_dates (batch_id);

-- When a batch is chosen, take the course and stream from the batch so they always match.
create or replace function public.key_dates_stamp()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    new.created_by := (public.app_current_user()).user_id;
  end if;
  if new.batch_id is not null then
    select b.course_name, b.stream_name into new.course, new.stream from batches b where b.id = new.batch_id;
    if not found then raise exception 'Batch not found'; end if;
  end if;
  return new;
end;
$$;
revoke execute on function public.key_dates_stamp() from public, anon, authenticated;
drop trigger if exists trg_key_dates_stamp on public.stream_key_dates;
create trigger trg_key_dates_stamp before insert or update on public.stream_key_dates
for each row execute function public.key_dates_stamp();
