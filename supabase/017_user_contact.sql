-- 017: user email, phone number and employee ID (15 Dec 2026)
-- All optional. Employee ID and email must be unique (email ignoring capitals). Changes are recorded in the access audit log.

alter table app_users add column if not exists email text;
alter table app_users add column if not exists phone text;
alter table app_users add column if not exists employee_id text;
create unique index if not exists app_users_email_uniq on app_users (lower(email)) where email is not null;
create unique index if not exists app_users_employee_id_uniq on app_users (upper(employee_id)) where employee_id is not null;

create or replace function public.rbac_clean_contact(p_email text, p_phone text, p_emp text, out email text, out phone text, out emp text)
language plpgsql immutable as $$
begin
  email := nullif(lower(trim(coalesce(p_email, ''))), '');
  phone := nullif(regexp_replace(trim(coalesce(p_phone, '')), '\s+', ' ', 'g'), '');
  emp := nullif(upper(trim(coalesce(p_emp, ''))), '');
  if email is not null and email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Please enter a valid email address.'; end if;
  if phone is not null and phone !~ '^\+?[0-9][0-9 ()-]{5,19}$' then raise exception 'Please enter a valid phone number (digits, spaces, + and - only).'; end if;
  if emp is not null and length(emp) > 30 then raise exception 'Employee ID can be at most 30 characters.'; end if;
end;
$$;
revoke all on function public.rbac_clean_contact(text, text, text) from public, anon, authenticated;

drop function if exists public.admin_list_users();
create or replace function public.admin_list_users()
returns table(id uuid, user_id text, full_name text, role text, role_name text, assigned_courses text[], department text,
              is_active boolean, created_at timestamptz, last_login_at timestamptz, locked boolean, overrides jsonb,
              email text, phone text, employee_id text)
language plpgsql stable security definer set search_path to 'public' as $$
begin
  perform public.rbac_require_admin();
  return query
    select a.id, a.user_id, a.full_name, a.role, coalesce(r.name, a.role), a.assigned_courses, a.department, a.is_active, a.created_at,
           a.last_login_at, coalesce(a.locked_until > now(), false), public.rbac_user_overrides(a.id), a.email, a.phone, a.employee_id
      from app_users a left join app_roles r on r.key = a.role order by a.full_name;
end;
$$;

drop function if exists public.admin_create_user(text, text, text, text[], text, text);
create or replace function public.admin_create_user(p_user_id text, p_full_name text, p_role text, p_courses text[], p_password text,
  p_department text default null, p_email text default null, p_phone text default null, p_employee_id text default null)
returns json language plpgsql security definer set search_path to 'public', 'extensions' as $$
declare uid text := upper(trim(coalesce(p_user_id, ''))); nid uuid; c record;
begin
  if not public.app_is_admin() then return json_build_object('ok', false, 'error', 'Only a Super Admin can add users.'); end if;
  if uid !~ '^[A-Z0-9_.-]{3,40}$' then return json_build_object('ok', false, 'error', 'User ID: 3–40 letters, numbers or _ (e.g. SM_ATHULYA).'); end if;
  if trim(coalesce(p_full_name, '')) = '' then return json_build_object('ok', false, 'error', 'Please type the full name.'); end if;
  if not exists (select 1 from app_roles where key = p_role) then return json_build_object('ok', false, 'error', 'Choose a role.'); end if;
  if length(coalesce(p_password, '')) < 8 then return json_build_object('ok', false, 'error', 'Password must be at least 8 characters.'); end if;
  begin
    select * into c from public.rbac_clean_contact(p_email, p_phone, p_employee_id);
  exception when others then return json_build_object('ok', false, 'error', sqlerrm); end;
  if c.email is not null and exists (select 1 from app_users where lower(email) = c.email) then
    return json_build_object('ok', false, 'error', 'Another user already has this email address.'); end if;
  if c.emp is not null and exists (select 1 from app_users where upper(employee_id) = c.emp) then
    return json_build_object('ok', false, 'error', 'Another user already has this Employee ID.'); end if;
  insert into app_users (user_id, full_name, role, assigned_courses, password_hash, department, email, phone, employee_id)
  values (uid, trim(p_full_name), p_role, coalesce(p_courses, '{}'), crypt(p_password, gen_salt('bf')), nullif(trim(p_department), ''),
          c.email, c.phone, c.emp)
  returning id into nid;
  perform public.rbac_audit('User created', 'user', uid, trim(p_full_name), p_role, null,
    jsonb_strip_nulls(jsonb_build_object('role', p_role, 'courses', coalesce(p_courses, '{}'), 'department', nullif(trim(p_department), ''),
      'email', c.email, 'phone', c.phone, 'employee_id', c.emp)),
    format('Created user %s with role %s', uid, (select name from app_roles where key = p_role)));
  return json_build_object('ok', true, 'id', nid);
exception when unique_violation then
  return json_build_object('ok', false, 'error', 'That User ID already exists.');
end;
$$;

drop function if exists public.admin_update_user(uuid, text, text, text[], text);
create or replace function public.admin_update_user(p_id uuid, p_full_name text, p_role text, p_courses text[], p_department text,
  p_email text default null, p_phone text default null, p_employee_id text default null)
returns json language plpgsql security definer set search_path to 'public' as $$
declare u app_users; me app_users; before jsonb; after jsonb; c record;
begin
  perform public.rbac_require_admin();
  me := public.app_current_user();
  select * into u from app_users where id = p_id;
  if not found then raise exception 'That user no longer exists.'; end if;
  if trim(coalesce(p_full_name, '')) = '' then raise exception 'Please type the full name.'; end if;
  if not exists (select 1 from app_roles where key = p_role) then raise exception 'Choose a role.'; end if;
  if u.id = me.id and p_role is distinct from u.role then raise exception 'You cannot change your own role. Ask another Super Admin.'; end if;
  if u.role = 'SuperAdmin' and p_role <> 'SuperAdmin' and u.is_active
     and (select count(*) from app_users where role = 'SuperAdmin' and is_active) <= 1 then
    raise exception 'This is the last active Super Admin. Make someone else a Super Admin first.';
  end if;
  -- Not sent (null) = keep what is stored; an empty value clears it.
  select * into c from public.rbac_clean_contact(coalesce(p_email, u.email), coalesce(p_phone, u.phone), coalesce(p_employee_id, u.employee_id));
  if c.email is not null and exists (select 1 from app_users where lower(email) = c.email and id <> u.id) then
    raise exception 'Another user already has this email address.'; end if;
  if c.emp is not null and exists (select 1 from app_users where upper(employee_id) = c.emp and id <> u.id) then
    raise exception 'Another user already has this Employee ID.'; end if;
  before := jsonb_build_object('name', u.full_name, 'role', u.role, 'courses', u.assigned_courses, 'department', u.department,
    'email', u.email, 'phone', u.phone, 'employee_id', u.employee_id);
  update app_users set full_name = trim(p_full_name), role = p_role, assigned_courses = coalesce(p_courses, '{}'),
         department = nullif(trim(p_department), ''), email = c.email, phone = c.phone, employee_id = c.emp where id = p_id;
  after := jsonb_build_object('name', trim(p_full_name), 'role', p_role, 'courses', coalesce(p_courses, '{}'), 'department', nullif(trim(p_department), ''),
    'email', c.email, 'phone', c.phone, 'employee_id', c.emp);
  if before is distinct from after then
    perform public.rbac_audit(case when u.role is distinct from p_role then 'Role changed' else 'User details changed' end,
      'user', u.user_id, trim(p_full_name), p_role, before, after,
      case when u.role is distinct from p_role
        then format('%s: role %s → %s', u.user_id, (select name from app_roles where key = u.role), (select name from app_roles where key = p_role))
        else format('%s: details updated', u.user_id) end);
  end if;
  if u.role is distinct from p_role then delete from app_sessions where user_ref = u.id; end if;
  return json_build_object('ok', true);
end;
$$;

grant execute on function public.admin_list_users(), public.admin_create_user(text, text, text, text[], text, text, text, text, text),
  public.admin_update_user(uuid, text, text, text[], text, text, text, text) to anon, authenticated;
