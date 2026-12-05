-- 011: SuperAdmin chooses who can create and who can edit batches.
--   can_create_batch / can_edit_batch on app_users. NULL = the role's default:
--     create: SuperAdmin and Team Lead yes, Coordinator no
--     edit:   everyone yes (still limited to their own batches / assigned courses, as before)
--   SuperAdmins can always do both. Session rights (migration 010) are not changed.

alter table public.app_users
  add column if not exists can_create_batch boolean,
  add column if not exists can_edit_batch boolean;

create or replace function public.app_can_create_batch()
returns boolean language sql stable security definer set search_path = public
as $$
  select coalesce((select u.role = 'SuperAdmin' or coalesce(u.can_create_batch, u.role = 'TeamLead')
                     from public.app_current_user() u where u.id is not null), false);
$$;

create or replace function public.app_can_edit_batches()
returns boolean language sql stable security definer set search_path = public
as $$
  select coalesce((select u.role = 'SuperAdmin' or coalesce(u.can_edit_batch, true)
                     from public.app_current_user() u where u.id is not null), false);
$$;

revoke execute on function public.app_can_create_batch() from public;
revoke execute on function public.app_can_edit_batches() from public;
grant execute on function public.app_can_create_batch() to anon, authenticated;
grant execute on function public.app_can_edit_batches() to anon, authenticated;

-- What the signed-in user may do (the app shows or hides buttons with this).
create or replace function public.app_my_permissions()
returns json language sql stable security definer set search_path = public
as $$
  select json_build_object('can_create_batch', public.app_can_create_batch(),
                           'can_edit_batch', public.app_can_edit_batches());
$$;
revoke execute on function public.app_my_permissions() from public;
grant execute on function public.app_my_permissions() to anon, authenticated;

-- Batches: creating needs the create permission; editing needs the edit permission
-- plus the same "whose batch" rule as before.
drop policy if exists batches_insert on public.batches;
create policy batches_insert on public.batches for insert
  with check (public.app_can_create_batch());

drop policy if exists batches_update on public.batches;
create policy batches_update on public.batches for update
  using (public.app_is_admin() or (public.app_can_edit_batches() and
         (public.app_can_manage() or coordinator_id = public.app_user_id() or course_name = any(public.app_user_courses()))))
  with check (public.app_is_admin() or (public.app_can_edit_batches() and
         (public.app_can_manage() or coordinator_id = public.app_user_id() or course_name = any(public.app_user_courses()))));

-- Manage Users: list with the effective permissions, and set them.
drop function if exists public.admin_list_users();
create function public.admin_list_users()
returns table (id uuid, user_id text, full_name text, role text, assigned_courses text[], is_active boolean,
               created_at timestamptz, can_create_batch boolean, can_edit_batch boolean)
language plpgsql stable security definer set search_path = public
as $$
begin
  if not public.app_is_admin() then raise exception 'Not allowed'; end if;
  return query
    select a.id, a.user_id, a.full_name, a.role, a.assigned_courses, a.is_active, a.created_at,
           a.role = 'SuperAdmin' or coalesce(a.can_create_batch, a.role = 'TeamLead'),
           a.role = 'SuperAdmin' or coalesce(a.can_edit_batch, true)
      from app_users a order by a.created_at;
end;
$$;
revoke execute on function public.admin_list_users() from public;
grant execute on function public.admin_list_users() to anon, authenticated;

create or replace function public.admin_set_user_permissions(p_id uuid, p_can_create boolean, p_can_edit boolean)
returns void language plpgsql security definer set search_path = public
as $$
begin
  if not public.app_is_admin() then raise exception 'Only a SuperAdmin can change permissions.'; end if;
  update app_users set can_create_batch = p_can_create, can_edit_batch = p_can_edit
   where id = p_id and role <> 'SuperAdmin';
end;
$$;
revoke execute on function public.admin_set_user_permissions(uuid, boolean, boolean) from public;
grant execute on function public.admin_set_user_permissions(uuid, boolean, boolean) to anon, authenticated;
