-- Who may add or change live sessions: the same people who may edit the session's batch.
--   SuperAdmin / Team Lead → any batch
--   Coordinator            → batches they created, or batches in their assigned courses
-- Reading stays open to everyone signed in (needed for clash checks across batches).
-- Deleting stays SuperAdmin-only.

create or replace function public.app_can_edit_batch(p_batch uuid)
returns boolean language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from batches b
     where b.id = p_batch
       and (public.app_can_manage()
            or b.coordinator_id = public.app_user_id()
            or b.course_name = any(public.app_user_courses()))
  );
$$;
revoke execute on function public.app_can_edit_batch(uuid) from public;
grant execute on function public.app_can_edit_batch(uuid) to anon, authenticated;

drop policy if exists sessions_insert on public.live_sessions;
create policy sessions_insert on public.live_sessions for insert
  with check (public.app_can_edit_batch(batch_id));

drop policy if exists sessions_update on public.live_sessions;
create policy sessions_update on public.live_sessions for update
  using (public.app_can_edit_batch(batch_id))
  with check (public.app_can_edit_batch(batch_id));
