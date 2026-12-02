-- Edit an existing batch.
-- Who may edit: SuperAdmins and Team Leads (any batch); a Coordinator for batches they created
-- or batches in their assigned courses (the batches they can see). Only SuperAdmins and Team Leads
-- may reassign the coordinator or team lead. The Batch ID (batch_code) never changes.

create or replace function public.app_user_courses()
returns text[] language sql stable security definer set search_path = public
as $$ select coalesce((public.app_current_user()).assigned_courses, '{}'::text[]); $$;
revoke execute on function public.app_user_courses() from public;
grant execute on function public.app_user_courses() to anon, authenticated;

drop policy if exists batches_update on public.batches;
create policy batches_update on public.batches for update
  using (public.app_can_manage() or coordinator_id = public.app_user_id() or course_name = any(public.app_user_courses()))
  with check (public.app_can_manage() or coordinator_id = public.app_user_id() or course_name = any(public.app_user_courses()));

create or replace function public.batches_before_update()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  new.id := old.id;
  new.batch_code := old.batch_code;
  new.created_at := old.created_at;
  if (new.coordinator_id is distinct from old.coordinator_id or new.team_lead_id is distinct from old.team_lead_id)
     and not public.app_can_manage() and public.app_user_id() is not null then
    raise exception 'Only SuperAdmins and Team Leads can change the coordinator or team lead of a batch.';
  end if;
  new.batch_name  := nullif(regexp_replace(trim(new.batch_name), '\s+', ' ', 'g'), '');
  new.course_name := nullif(trim(new.course_name), '');
  new.stream_name := nullif(trim(new.stream_name), '');
  if new.batch_name is null then raise exception 'The batch name can''t be empty.'; end if;
  if new.course_name is null or new.stream_name is null then raise exception 'Choose a course and a stream.'; end if;
  if new.start_date is not null and new.end_date is not null and new.end_date < new.start_date then
    raise exception 'The end date is before the start date.';
  end if;
  return new;
end;
$$;
revoke execute on function public.batches_before_update() from public, anon, authenticated;
drop trigger if exists trg_batches_before_update on public.batches;
create trigger trg_batches_before_update before update on public.batches
  for each row execute function public.batches_before_update();

-- When a batch's course or stream changes, its key dates follow (key_dates_stamp copies them from the batch).
create or replace function public.batches_after_update()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  if new.course_name is distinct from old.course_name or new.stream_name is distinct from old.stream_name then
    update stream_key_dates set batch_id = batch_id where batch_id = new.id;
  end if;
  return new;
end;
$$;
revoke execute on function public.batches_after_update() from public, anon, authenticated;
drop trigger if exists trg_batches_after_update on public.batches;
create trigger trg_batches_after_update after update on public.batches
  for each row execute function public.batches_after_update();
