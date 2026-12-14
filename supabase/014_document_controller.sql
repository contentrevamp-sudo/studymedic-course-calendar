-- 014: Document Controller role (14 Dec 2026)
-- Sees everything (like Manager). Can add, edit and reschedule sessions, assign mentors and set
-- session status on ANY batch. Can't create, edit or delete batches, manage mentors or the lists,
-- add key dates, or see the Activity Log. Session delete stays SuperAdmin-only.

alter table app_users drop constraint if exists app_users_role_check;
alter table app_users add constraint app_users_role_check
  check (role = any (array['SuperAdmin', 'TeamLead', 'Coordinator', 'Manager', 'DocumentController']));

-- Sessions: a Document Controller may change sessions of every batch.
create or replace function public.app_can_edit_batch(p_batch uuid)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select exists (
    select 1 from batches b
     where b.id = p_batch
       and (public.app_can_manage()
            or coalesce((public.app_current_user()).role = 'DocumentController', false)
            or b.coordinator_id = public.app_user_id()
            or b.course_name = any(public.app_user_courses()))
  );
$$;

-- Batches: Managers and Document Controllers never edit batch details.
create or replace function public.app_can_edit_batches()
returns boolean language sql stable security definer set search_path to 'public' as $$
  select coalesce((select u.role = 'SuperAdmin'
                          or (u.role not in ('Manager', 'DocumentController') and coalesce(u.can_edit_batch, true))
                     from public.app_current_user() u where u.id is not null), false);
$$;

create or replace function public.app_can_create_batch()
returns boolean language sql stable security definer set search_path to 'public' as $$
  select coalesce((select u.role = 'SuperAdmin'
                          or (u.role not in ('Manager', 'DocumentController') and coalesce(u.can_create_batch, u.role = 'TeamLead'))
                     from public.app_current_user() u where u.id is not null), false);
$$;

-- Key dates: view-only roles can't add them.
drop policy if exists key_dates_insert on stream_key_dates;
create policy key_dates_insert on stream_key_dates for insert
  with check (app_is_signed_in() and coalesce((app_current_user()).role not in ('Manager', 'DocumentController'), false));

-- Manage Users list: show the real permissions for these roles.
create or replace function public.admin_list_users()
returns table(id uuid, user_id text, full_name text, role text, assigned_courses text[], is_active boolean,
              created_at timestamptz, can_create_batch boolean, can_edit_batch boolean)
language plpgsql stable security definer set search_path to 'public' as $$
begin
  if not public.app_is_admin() then raise exception 'Not allowed'; end if;
  return query
    select a.id, a.user_id, a.full_name, a.role, a.assigned_courses, a.is_active, a.created_at,
           a.role = 'SuperAdmin' or (a.role not in ('Manager', 'DocumentController') and coalesce(a.can_create_batch, a.role = 'TeamLead')),
           a.role = 'SuperAdmin' or (a.role not in ('Manager', 'DocumentController') and coalesce(a.can_edit_batch, true))
      from app_users a order by a.created_at;
end;
$$;
