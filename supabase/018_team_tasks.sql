-- 018: Team Directory + tasks (15 Dec 2026)
-- * app_users.designation (job title, e.g. "Sr. Operations Coordinator"); set in Manage Users.
-- * list_team(): the team for the Team Directory (needs Team Directory - View). No passwords.
-- * tasks: assigned by one user to another.
--     Who sees a task: the person it is assigned to, the person who assigned it, and anyone with Task Assignments - View.
--     Assign:  Task Assignments - Create.     Edit everything: Task Assignments - Edit, or the person who assigned it.
--     The assignee can change only the status and a status note.   Delete: Task Assignments - Delete, or the assigner.
--     Every change goes to the Activity Log (entity "Task").

alter table app_users add column if not exists designation text;

create or replace function public.list_team()
returns table(id uuid, user_id text, full_name text, designation text, department text, role text, role_name text, is_active boolean,
              email text, phone text, employee_id text, assigned_courses text[], last_login_at timestamptz, created_at timestamptz)
language plpgsql stable security definer set search_path to 'public' as $$
begin
  if not public.app_has_perm('team_directory', 'view') then raise exception 'You do not have access to the Team Directory.'; end if;
  return query
    select a.id, a.user_id, a.full_name, a.designation, a.department, a.role, coalesce(r.name, a.role), a.is_active,
           a.email, a.phone, a.employee_id, a.assigned_courses, a.last_login_at, a.created_at
      from app_users a left join app_roles r on r.key = a.role order by a.full_name;
end;
$$;

-- ---------- tasks ----------
create table if not exists tasks (
  id uuid primary key default gen_random_uuid(),
  title text not null check (length(trim(title)) between 1 and 200),
  details text,
  assigned_to text not null references app_users(user_id) on update cascade,
  assigned_by text not null references app_users(user_id) on update cascade,
  priority text not null default 'Medium' check (priority in ('Low', 'Medium', 'High', 'Urgent')),
  status text not null default 'Open' check (status in ('Open', 'In progress', 'Done', 'Cancelled')),
  status_note text,
  due_date date,
  batch_id uuid references batches(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz
);
create index if not exists tasks_assigned_to_idx on tasks (assigned_to, status);
create index if not exists tasks_assigned_by_idx on tasks (assigned_by);

create or replace function public.tasks_before_write()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare who text := public.app_user_id();
  s_status text; s_note text;
begin
  if tg_op = 'INSERT' then
    if who is not null then new.assigned_by := who; end if;
    new.created_at := now(); new.updated_at := now();
    if not exists (select 1 from app_users where user_id = new.assigned_to and is_active) then raise exception 'Choose an active team member.'; end if;
  else
    new.id := old.id; new.created_at := old.created_at; new.assigned_by := old.assigned_by;
    -- The assignee (without edit rights) may change only the status and the status note.
    if who is not null and who <> old.assigned_by and not public.app_has_perm('tasks', 'edit') then
      s_status := new.status; s_note := new.status_note;
      new := old;
      new.status := s_status; new.status_note := s_note;
    end if;
    if new.assigned_to is distinct from old.assigned_to
       and not exists (select 1 from app_users where user_id = new.assigned_to and is_active) then
      raise exception 'Choose an active team member.';
    end if;
    new.updated_at := now();
  end if;
  new.title := regexp_replace(trim(new.title), '\s+', ' ', 'g');
  new.details := nullif(trim(new.details), '');
  new.status_note := nullif(trim(new.status_note), '');
  if new.status = 'Done' then new.completed_at := coalesce(case when tg_op = 'UPDATE' and old.status = 'Done' then old.completed_at end, now());
  else new.completed_at := null; end if;
  return new;
end;
$$;
drop trigger if exists trg_tasks_before_write on tasks;
create trigger trg_tasks_before_write before insert or update on tasks for each row execute function public.tasks_before_write();

create or replace function public.trg_log_task()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare d jsonb;
begin
  if tg_op = 'INSERT' then
    perform log_activity('Created', 'Task', new.id::text, new.batch_id,
      format('Assigned task "%s" to %s%s (%s priority)', new.title, public.staff_label(new.assigned_to),
             case when new.due_date is not null then ', due ' || to_char(new.due_date, 'DD-Mon-YYYY') else '' end, new.priority), null);
    return new;
  elsif tg_op = 'UPDATE' then
    d := jsonb_diff(to_jsonb(old) - 'updated_at' - 'completed_at', to_jsonb(new) - 'updated_at' - 'completed_at');
    if d = '{}'::jsonb then return new; end if;
    perform log_activity('Updated', 'Task', new.id::text, new.batch_id,
      case when d ? 'status' and (select count(*) from jsonb_object_keys(d)) <= 2
        then format('Task "%s" (%s): %s → %s', new.title, public.staff_label(new.assigned_to), old.status, new.status)
        else format('Updated task "%s" (%s): %s', new.title, public.staff_label(new.assigned_to),
             (select string_agg(replace(k, '_', ' '), ', ') from jsonb_object_keys(d) k)) end, d);
    return new;
  else
    perform log_activity('Deleted', 'Task', old.id::text, old.batch_id,
      format('Deleted task "%s" (assigned to %s)', old.title, public.staff_label(old.assigned_to)), to_jsonb(old));
    return old;
  end if;
end;
$$;
drop trigger if exists trg_activity_task on tasks;
create trigger trg_activity_task after insert or update or delete on tasks for each row execute function public.trg_log_task();

alter table tasks enable row level security;
drop policy if exists tasks_read on tasks;
create policy tasks_read on tasks for select using (
  assigned_to = public.app_user_id() or assigned_by = public.app_user_id() or public.app_has_perm('tasks', 'view'));
drop policy if exists tasks_insert on tasks;
create policy tasks_insert on tasks for insert with check (public.app_has_perm('tasks', 'create'));
drop policy if exists tasks_update on tasks;
create policy tasks_update on tasks for update
  using (assigned_to = public.app_user_id() or assigned_by = public.app_user_id() or public.app_has_perm('tasks', 'edit'))
  with check (assigned_to = public.app_user_id() or assigned_by = public.app_user_id() or public.app_has_perm('tasks', 'edit'));
drop policy if exists tasks_delete on tasks;
create policy tasks_delete on tasks for delete using (public.app_has_perm('tasks', 'delete') or assigned_by = public.app_user_id());
grant select, insert, update, delete on tasks to anon, authenticated;

-- ---------- modules (the app also registers them; added here so access can be granted at once) ----------
insert into app_modules (key, name, category, description, actions, sort) values
  ('team_directory', 'Team Directory', 'Team Management', 'Team members with designation, division, role, contacts and open tasks; Export = CSV download', '{view,export}', 150),
  ('tasks', 'Task Assignments', 'Team Management', 'View = all tasks; Create = assign tasks; Edit / Delete = any task. Everyone sees and updates the tasks assigned to them.', '{view,create,edit,delete}', 160)
on conflict (key) do nothing;

-- ---------- users: designation in create / update ----------
drop function if exists public.admin_create_user(text, text, text, text[], text, text, text, text, text);
create or replace function public.admin_create_user(p_user_id text, p_full_name text, p_role text, p_courses text[], p_password text,
  p_department text default null, p_email text default null, p_phone text default null, p_employee_id text default null, p_designation text default null)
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
  insert into app_users (user_id, full_name, role, assigned_courses, password_hash, department, email, phone, employee_id, designation)
  values (uid, trim(p_full_name), p_role, coalesce(p_courses, '{}'), crypt(p_password, gen_salt('bf')), nullif(trim(p_department), ''),
          c.email, c.phone, c.emp, nullif(regexp_replace(trim(coalesce(p_designation, '')), '\s+', ' ', 'g'), ''))
  returning id into nid;
  perform public.rbac_audit('User created', 'user', uid, trim(p_full_name), p_role, null,
    jsonb_strip_nulls(jsonb_build_object('role', p_role, 'courses', coalesce(p_courses, '{}'), 'department', nullif(trim(p_department), ''),
      'designation', nullif(trim(coalesce(p_designation, '')), ''), 'email', c.email, 'phone', c.phone, 'employee_id', c.emp)),
    format('Created user %s with role %s', uid, (select name from app_roles where key = p_role)));
  return json_build_object('ok', true, 'id', nid);
exception when unique_violation then
  return json_build_object('ok', false, 'error', 'That User ID already exists.');
end;
$$;

drop function if exists public.admin_update_user(uuid, text, text, text[], text, text, text, text);
create or replace function public.admin_update_user(p_id uuid, p_full_name text, p_role text, p_courses text[], p_department text,
  p_email text default null, p_phone text default null, p_employee_id text default null, p_designation text default null)
returns json language plpgsql security definer set search_path to 'public' as $$
declare u app_users; me app_users; before jsonb; after jsonb; c record; desig text;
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
  desig := nullif(regexp_replace(trim(coalesce(p_designation, u.designation, '')), '\s+', ' ', 'g'), '');
  if c.email is not null and exists (select 1 from app_users where lower(email) = c.email and id <> u.id) then
    raise exception 'Another user already has this email address.'; end if;
  if c.emp is not null and exists (select 1 from app_users where upper(employee_id) = c.emp and id <> u.id) then
    raise exception 'Another user already has this Employee ID.'; end if;
  before := jsonb_build_object('name', u.full_name, 'role', u.role, 'courses', u.assigned_courses, 'department', u.department,
    'designation', u.designation, 'email', u.email, 'phone', u.phone, 'employee_id', u.employee_id);
  update app_users set full_name = trim(p_full_name), role = p_role, assigned_courses = coalesce(p_courses, '{}'),
         department = nullif(trim(p_department), ''), designation = desig, email = c.email, phone = c.phone, employee_id = c.emp where id = p_id;
  after := jsonb_build_object('name', trim(p_full_name), 'role', p_role, 'courses', coalesce(p_courses, '{}'), 'department', nullif(trim(p_department), ''),
    'designation', desig, 'email', c.email, 'phone', c.phone, 'employee_id', c.emp);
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

drop function if exists public.admin_list_users();
create or replace function public.admin_list_users()
returns table(id uuid, user_id text, full_name text, role text, role_name text, assigned_courses text[], department text,
              is_active boolean, created_at timestamptz, last_login_at timestamptz, locked boolean, overrides jsonb,
              email text, phone text, employee_id text, designation text)
language plpgsql stable security definer set search_path to 'public' as $$
begin
  perform public.rbac_require_admin();
  return query
    select a.id, a.user_id, a.full_name, a.role, coalesce(r.name, a.role), a.assigned_courses, a.department, a.is_active, a.created_at,
           a.last_login_at, coalesce(a.locked_until > now(), false), public.rbac_user_overrides(a.id), a.email, a.phone, a.employee_id, a.designation
      from app_users a left join app_roles r on r.key = a.role order by a.full_name;
end;
$$;

grant execute on function public.list_team(), public.admin_list_users(),
  public.admin_create_user(text, text, text, text[], text, text, text, text, text, text),
  public.admin_update_user(uuid, text, text, text[], text, text, text, text, text) to anon, authenticated;
