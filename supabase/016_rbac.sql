-- 016: Role-based access control (15 Dec 2026)
--
-- * app_modules: central module registry. The app registers its modules (rbac.js → admin_sync_modules);
--   a newly registered module has no permissions for any role (default deny) until a SuperAdmin grants them.
-- * app_roles: roles, with a data scope: 'all' batches, or 'assigned' (own batches + assigned courses).
-- * role_permissions: which actions each role has on each module (only granted rows are stored).
-- * user_permission_overrides: per-user grant (allowed = true) or restriction (allowed = false).
-- * access_audit_log: every access-control change; read by SuperAdmins only, cannot be edited or deleted.
-- * app_has_perm(module, action): the single permission check, used by the database rules (RLS) and the app.
--   SuperAdmin always has full access. Any action needs View on the same module too.
-- Existing users, passwords, courses and data are kept. Current behaviour is migrated to role defaults
-- (no user had individual batch flags set, so there were no individual overrides to migrate).

-- ---------- tables ----------
create table if not exists app_modules (
  key text primary key check (key ~ '^[a-z][a-z0-9_]{1,40}$'),
  name text not null,
  category text not null default 'General',
  description text,
  actions text[] not null,
  sort int not null default 100,
  admin_only boolean not null default false,
  registered_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  check (actions <@ array['view','create','edit','delete','export','approve'] and 'view' = any(actions))
);

create table if not exists app_roles (
  key text primary key check (key ~ '^[A-Za-z][A-Za-z0-9]{1,40}$'),
  name text not null unique,
  description text,
  data_scope text not null default 'assigned' check (data_scope in ('all', 'assigned')),
  is_system boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists role_permissions (
  role_key text not null references app_roles(key) on delete cascade on update cascade,
  module_key text not null references app_modules(key) on delete cascade,
  action text not null check (action in ('view','create','edit','delete','export','approve')),
  primary key (role_key, module_key, action)
);

create table if not exists user_permission_overrides (
  user_ref uuid not null references app_users(id) on delete cascade,
  module_key text not null references app_modules(key) on delete cascade,
  action text not null check (action in ('view','create','edit','delete','export','approve')),
  allowed boolean not null,
  set_by text,
  set_at timestamptz not null default now(),
  primary key (user_ref, module_key, action)
);

create table if not exists access_audit_log (
  id bigserial primary key,
  at timestamptz not null default now(),
  admin_user_id text,
  admin_name text,
  action_type text not null,
  target_type text not null,          -- 'user' | 'role' | 'module'
  target_id text,
  target_name text,
  target_role text,
  before jsonb,
  after jsonb,
  summary text
);
create index if not exists access_audit_log_at_idx on access_audit_log (at desc);

-- ---------- users: extra fields, role linked to roles table ----------
alter table app_users add column if not exists department text;
alter table app_users add column if not exists last_login_at timestamptz;
update app_users u set last_login_at = l.last_at
  from (select user_id, max(at) last_at from activity_log where action = 'Signed in' group by user_id) l
 where l.user_id = u.user_id and u.last_login_at is null;

-- ---------- seed roles ----------
insert into app_roles (key, name, description, data_scope, is_system) values
  ('SuperAdmin', 'Super Admin', 'Full access to every module, user and permission.', 'all', true),
  ('Manager', 'Manager', 'Sees every batch, session and report. Read-only.', 'all', false),
  ('TeamLead', 'Team Lead', 'Runs batches, sessions, mentors and lists for all courses.', 'all', false),
  ('Coordinator', 'Coordinator', 'Edits own batches and sessions of assigned courses.', 'assigned', false),
  ('DocumentController', 'Document Controller', 'Edits sessions on any batch and tracks schedules sent.', 'all', false),
  ('Viewer', 'Viewer', 'View-only access to the schedule.', 'all', false)
on conflict (key) do nothing;

alter table app_users drop constraint if exists app_users_role_check;
alter table app_users drop constraint if exists app_users_role_fkey;
alter table app_users add constraint app_users_role_fkey foreign key (role) references app_roles(key) on update cascade;

-- ---------- seed modules (the app re-registers them on SuperAdmin sign-in) ----------
insert into app_modules (key, name, category, description, actions, sort, admin_only) values
  ('dashboard',     'Dashboard',                       'Workspace', 'Personal dashboard, KPIs and attention list', '{view}', 10, false),
  ('batches',       'Course Batches',                  'Workspace', 'Batch list and batch details; Export = course calendar download', '{view,create,edit,delete,export}', 20, false),
  ('sessions',      'Live Sessions',                   'Workspace', 'Session schedule inside a batch, Completed tick', '{view,create,edit,delete}', 30, false),
  ('today',         'Today''s Live Classes',           'Workspace', 'Classes running today', '{view}', 40, false),
  ('calendar',      'Calendar',                        'Workspace', 'Month / week calendar of sessions', '{view}', 50, false),
  ('schedule_sent', 'Schedule Sent',                   'Workspace', 'Mark session schedules as sent / resent', '{view,edit}', 60, false),
  ('mentors',       'Mentors',                         'Mentors',   'Mentor occupancy and mentor records', '{view,create,edit,delete}', 70, false),
  ('mentor_report', 'Mentor Assignment Report',        'Mentors',   'Mentor hours and assignments', '{view,export}', 80, false),
  ('streams',       'Streams & Owners',                'Planning',  'Stream owners (coordinator / team lead per stream)', '{view,edit}', 90, false),
  ('key_dates',     'Key Dates',                       'Planning',  'Exam, mock and revision dates. Creators can edit their own.', '{view,create,edit,delete}', 100, false),
  ('catalog',       'Course & Stream Lists',           'Planning',  'Courses, streams and durations lists', '{view,create,edit,delete}', 110, false),
  ('reports',       'Management Reports',              'Planning',  'Management reports and downloads', '{view,export}', 120, false),
  ('activity_log',  'Activity Log',                    'Admin',     'History of every change and sign-in', '{view,export}', 130, false),
  ('users',         'User & Access Management',        'Admin',     'Users, roles and permissions. Super Admin only.', '{view,create,edit,delete}', 140, true)
on conflict (key) do nothing;

-- ---------- seed role permissions = today's behaviour ----------
insert into role_permissions (role_key, module_key, action)
select r, m, a from (values
  -- Team Lead
  ('TeamLead','dashboard','view'), ('TeamLead','batches','view'), ('TeamLead','batches','create'), ('TeamLead','batches','edit'), ('TeamLead','batches','export'),
  ('TeamLead','sessions','view'), ('TeamLead','sessions','create'), ('TeamLead','sessions','edit'),
  ('TeamLead','today','view'), ('TeamLead','calendar','view'),
  ('TeamLead','mentors','view'), ('TeamLead','mentors','create'), ('TeamLead','mentors','edit'),
  ('TeamLead','mentor_report','view'), ('TeamLead','mentor_report','export'),
  ('TeamLead','streams','view'), ('TeamLead','streams','edit'),
  ('TeamLead','key_dates','view'), ('TeamLead','key_dates','create'), ('TeamLead','key_dates','edit'), ('TeamLead','key_dates','delete'),
  ('TeamLead','catalog','view'), ('TeamLead','catalog','create'), ('TeamLead','catalog','edit'), ('TeamLead','catalog','delete'),
  ('TeamLead','reports','view'), ('TeamLead','reports','export'),
  -- Coordinator
  ('Coordinator','dashboard','view'), ('Coordinator','batches','view'), ('Coordinator','batches','edit'), ('Coordinator','batches','export'),
  ('Coordinator','sessions','view'), ('Coordinator','sessions','create'), ('Coordinator','sessions','edit'),
  ('Coordinator','today','view'), ('Coordinator','calendar','view'),
  ('Coordinator','mentors','view'), ('Coordinator','mentor_report','view'), ('Coordinator','mentor_report','export'),
  ('Coordinator','streams','view'), ('Coordinator','key_dates','view'), ('Coordinator','key_dates','create'),
  ('Coordinator','catalog','view'), ('Coordinator','catalog','create'),
  -- Manager
  ('Manager','dashboard','view'), ('Manager','batches','view'), ('Manager','batches','export'), ('Manager','sessions','view'),
  ('Manager','today','view'), ('Manager','calendar','view'), ('Manager','mentors','view'),
  ('Manager','mentor_report','view'), ('Manager','mentor_report','export'), ('Manager','streams','view'),
  ('Manager','key_dates','view'), ('Manager','catalog','view'), ('Manager','reports','view'), ('Manager','reports','export'),
  -- Document Controller
  ('DocumentController','dashboard','view'), ('DocumentController','batches','view'), ('DocumentController','batches','export'),
  ('DocumentController','sessions','view'), ('DocumentController','sessions','create'), ('DocumentController','sessions','edit'),
  ('DocumentController','today','view'), ('DocumentController','calendar','view'),
  ('DocumentController','schedule_sent','view'), ('DocumentController','schedule_sent','edit'),
  ('DocumentController','mentors','view'), ('DocumentController','mentor_report','view'), ('DocumentController','streams','view'),
  ('DocumentController','key_dates','view'), ('DocumentController','catalog','view'),
  -- Viewer
  ('Viewer','dashboard','view'), ('Viewer','batches','view'), ('Viewer','sessions','view'), ('Viewer','today','view'),
  ('Viewer','calendar','view'), ('Viewer','mentors','view'), ('Viewer','streams','view'), ('Viewer','key_dates','view')
) v(r, m, a)
on conflict do nothing;

-- ---------- permission functions ----------
create or replace function public.app_perm_effective(p_user uuid, p_role text, p_module text, p_action text)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select case
    when p_role = 'SuperAdmin' then exists (select 1 from app_modules m where m.key = p_module and p_action = any(m.actions))
    when not exists (select 1 from app_modules m where m.key = p_module and p_action = any(m.actions) and not m.admin_only) then false
    else coalesce(
      (select o.allowed from user_permission_overrides o where o.user_ref = p_user and o.module_key = p_module and o.action = p_action),
      exists (select 1 from role_permissions rp where rp.role_key = p_role and rp.module_key = p_module and rp.action = p_action))
  end;
$$;

create or replace function public.app_has_perm(p_module text, p_action text default 'view')
returns boolean language plpgsql stable security definer set search_path to 'public' as $$
declare u app_users;
begin
  u := public.app_current_user();
  if u.id is null then return false; end if;
  if u.role = 'SuperAdmin' then return true; end if;
  return public.app_perm_effective(u.id, u.role, p_module, p_action)
     and (p_action = 'view' or public.app_perm_effective(u.id, u.role, p_module, 'view'));
end;
$$;

create or replace function public.app_scope_all()
returns boolean language sql stable security definer set search_path to 'public' as $$
  select coalesce((select u.role = 'SuperAdmin' or r.data_scope = 'all'
                     from public.app_current_user() u join app_roles r on r.key = u.role where u.id is not null), false);
$$;

create or replace function public.app_in_scope(p_batch uuid)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select public.app_scope_all() or exists (
    select 1 from batches b where b.id = p_batch
       and (b.coordinator_id = public.app_user_id() or b.course_name = any(public.app_user_courses())));
$$;

-- Legacy helpers now follow the permission table.
create or replace function public.app_can_edit_batch(p_batch uuid)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select public.app_has_perm('sessions', 'edit') and public.app_in_scope(p_batch);
$$;
create or replace function public.app_can_create_batch()
returns boolean language sql stable security definer set search_path to 'public' as $$ select public.app_has_perm('batches', 'create'); $$;
create or replace function public.app_can_edit_batches()
returns boolean language sql stable security definer set search_path to 'public' as $$ select public.app_has_perm('batches', 'edit'); $$;
create or replace function public.app_can_manage()
returns boolean language sql stable security definer set search_path to 'public' as $$
  select public.app_has_perm('batches', 'edit') and public.app_scope_all();
$$;
create or replace function public.app_can_mark_sent()
returns boolean language sql stable security definer set search_path to 'public' as $$ select public.app_has_perm('schedule_sent', 'edit'); $$;

-- What the signed-in user may do (the app builds its menus from this).
create or replace function public.app_my_access()
returns json language plpgsql stable security definer set search_path to 'public' as $$
declare u app_users; r app_roles; perms json;
begin
  u := public.app_current_user();
  if u.id is null then return null; end if;
  select * into r from app_roles where key = u.role;
  select coalesce(json_object_agg(m.key, acts), '{}'::json) into perms from (
    select m.key, (select array_agg(a order by array_position(m.actions, a)) from unnest(m.actions) a
                    where public.app_perm_effective(u.id, u.role, m.key, a)
                      and public.app_perm_effective(u.id, u.role, m.key, 'view')) acts
      from app_modules m) m
   where acts is not null;
  return json_build_object('role', u.role, 'role_name', coalesce(r.name, u.role),
    'scope', case when u.role = 'SuperAdmin' then 'all' else coalesce(r.data_scope, 'assigned') end,
    'perms', perms, 'is_super_admin', u.role = 'SuperAdmin');
end;
$$;

create or replace function public.app_my_permissions()
returns json language sql stable security definer set search_path to 'public' as $$
  select json_build_object('can_create_batch', public.app_can_create_batch(), 'can_edit_batch', public.app_can_edit_batches());
$$;

-- ---------- audit ----------
create or replace function public.rbac_audit(p_action text, p_target_type text, p_target_id text, p_target_name text,
  p_target_role text, p_before jsonb, p_after jsonb, p_summary text)
returns void language plpgsql security definer set search_path to 'public' as $$
declare u app_users;
begin
  u := public.app_current_user();
  insert into access_audit_log (admin_user_id, admin_name, action_type, target_type, target_id, target_name, target_role, before, after, summary)
  values (coalesce(u.user_id, 'SYSTEM'), coalesce(u.full_name, 'System'), p_action, p_target_type, p_target_id, p_target_name,
          p_target_role, p_before, p_after, p_summary);
end;
$$;

create or replace function public.access_audit_protect()
returns trigger language plpgsql as $$
begin
  raise exception 'The access audit log cannot be changed or deleted.';
end;
$$;
drop trigger if exists trg_access_audit_protect on access_audit_log;
create trigger trg_access_audit_protect before update or delete on access_audit_log
  for each row execute function public.access_audit_protect();

-- ---------- helpers for admin functions ----------
create or replace function public.rbac_role_perms(p_role text)
returns jsonb language sql stable security definer set search_path to 'public' as $$
  select coalesce(jsonb_object_agg(module_key, acts), '{}'::jsonb) from (
    select rp.module_key, jsonb_agg(rp.action order by array_position(m.actions, rp.action)) acts
      from role_permissions rp join app_modules m on m.key = rp.module_key
     where rp.role_key = p_role group by rp.module_key) x;
$$;

create or replace function public.rbac_user_overrides(p_user uuid)
returns jsonb language sql stable security definer set search_path to 'public' as $$
  select coalesce(jsonb_agg(jsonb_build_object('module', o.module_key, 'action', o.action, 'allowed', o.allowed)
                            order by m.sort, array_position(m.actions, o.action)), '[]'::jsonb)
    from user_permission_overrides o join app_modules m on m.key = o.module_key where o.user_ref = p_user;
$$;

create or replace function public.rbac_require_admin()
returns void language plpgsql stable security definer set search_path to 'public' as $$
begin
  if not public.app_is_admin() then raise exception 'Only a Super Admin can manage users, roles and permissions.'; end if;
end;
$$;

-- Clean a {module: [actions]} map: known modules, supported actions, not admin-only, View added when needed.
create or replace function public.rbac_clean_perms(p_perms jsonb)
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare k text; v jsonb; m app_modules; out jsonb := '{}'::jsonb; acts text[];
begin
  for k, v in select * from jsonb_each(coalesce(p_perms, '{}'::jsonb)) loop
    select * into m from app_modules where key = k;
    if not found then raise exception 'Unknown module "%".', k; end if;
    if m.admin_only then continue; end if;
    select array_agg(distinct a) into acts from jsonb_array_elements_text(v) a where a = any(m.actions);
    if acts is null or cardinality(acts) = 0 then continue; end if;
    if not ('view' = any(acts)) then acts := acts || 'view'::text; end if;
    select array_agg(a order by array_position(m.actions, a)) into acts from unnest(acts) a;
    out := out || jsonb_build_object(k, to_jsonb(acts));
  end loop;
  return out;
end;
$$;

-- ---------- admin: state ----------
create or replace function public.admin_rbac_state()
returns json language plpgsql stable security definer set search_path to 'public' as $$
begin
  perform public.rbac_require_admin();
  return json_build_object(
    'modules', (select coalesce(json_agg(json_build_object('key', key, 'name', name, 'category', category, 'description', description,
                  'actions', actions, 'sort', sort, 'admin_only', admin_only, 'registered_at', registered_at) order by sort, name), '[]'::json) from app_modules),
    'roles', (select coalesce(json_agg(json_build_object('key', r.key, 'name', r.name, 'description', r.description, 'data_scope', r.data_scope,
                  'is_system', r.is_system, 'updated_at', r.updated_at,
                  'user_count', (select count(*) from app_users u where u.role = r.key),
                  'active_count', (select count(*) from app_users u where u.role = r.key and u.is_active),
                  'perms', public.rbac_role_perms(r.key)) order by r.is_system desc, r.name), '[]'::json) from app_roles r));
end;
$$;

-- ---------- admin: modules ----------
create or replace function public.admin_sync_modules(p_modules jsonb)
returns json language plpgsql security definer set search_path to 'public' as $$
declare x jsonb; k text; acts text[]; old app_modules; added int := 0; changed int := 0;
begin
  perform public.rbac_require_admin();
  for x in select * from jsonb_array_elements(coalesce(p_modules, '[]'::jsonb)) loop
    k := x->>'key';
    select array_agg(a) into acts from jsonb_array_elements_text(x->'actions') a
      where a in ('view','create','edit','delete','export','approve');
    if k is null or acts is null then continue; end if;
    if not ('view' = any(acts)) then acts := 'view' || acts; end if;
    select * into old from app_modules where key = k;
    if not found then
      insert into app_modules (key, name, category, description, actions, sort, admin_only)
      values (k, coalesce(x->>'name', k), coalesce(x->>'category', 'General'), x->>'description', acts,
              coalesce((x->>'sort')::int, 100), coalesce((x->>'admin_only')::boolean, false));
      added := added + 1;
      perform public.rbac_audit('Module registered', 'module', k, coalesce(x->>'name', k), null, null,
        jsonb_build_object('actions', acts), format('New module "%s" registered with actions %s. No role has access until it is granted.',
        coalesce(x->>'name', k), array_to_string(acts, ', ')));
    else
      if old.name is distinct from coalesce(x->>'name', old.name) or old.actions is distinct from acts
         or old.category is distinct from coalesce(x->>'category', old.category)
         or old.description is distinct from coalesce(x->>'description', old.description)
         or old.sort is distinct from coalesce((x->>'sort')::int, old.sort)
         or old.admin_only is distinct from coalesce((x->>'admin_only')::boolean, old.admin_only) then
        update app_modules set name = coalesce(x->>'name', name), category = coalesce(x->>'category', category),
          description = coalesce(x->>'description', description), actions = acts, sort = coalesce((x->>'sort')::int, sort),
          admin_only = coalesce((x->>'admin_only')::boolean, admin_only), last_seen_at = now()
         where key = k;
        delete from role_permissions where module_key = k and not (action = any(acts));
        delete from user_permission_overrides where module_key = k and not (action = any(acts));
        changed := changed + 1;
        if old.actions is distinct from acts then
          perform public.rbac_audit('Module updated', 'module', k, coalesce(x->>'name', k), null,
            jsonb_build_object('actions', old.actions), jsonb_build_object('actions', acts), format('Module "%s" actions changed', coalesce(x->>'name', k)));
        end if;
      else
        update app_modules set last_seen_at = now() where key = k;
      end if;
    end if;
  end loop;
  return json_build_object('ok', true, 'added', added, 'changed', changed);
end;
$$;

-- ---------- admin: roles ----------
create or replace function public.admin_save_role(p_key text, p_name text, p_description text, p_scope text, p_perms jsonb)
returns json language plpgsql security definer set search_path to 'public' as $$
declare r app_roles; k text; nm text := regexp_replace(trim(coalesce(p_name, '')), '\s+', ' ', 'g');
  before jsonb; after jsonb; clean jsonb; i int := 1; creating boolean := p_key is null or p_key = '';
begin
  perform public.rbac_require_admin();
  if nm = '' then raise exception 'Please give the role a name.'; end if;
  if length(nm) > 60 then raise exception 'Role names can be at most 60 characters.'; end if;
  if coalesce(p_scope, 'assigned') not in ('all', 'assigned') then raise exception 'Unknown data scope.'; end if;
  if exists (select 1 from app_roles where lower(name) = lower(nm) and (creating or key <> p_key)) then
    raise exception 'A role called "%" already exists.', nm;
  end if;

  if creating then
    k := regexp_replace(initcap(nm), '[^A-Za-z0-9]', '', 'g');
    if k = '' or k !~ '^[A-Za-z]' then k := 'Role' || k; end if;
    k := left(k, 36);
    while exists (select 1 from app_roles where key = k || case when i = 1 then '' else i::text end) loop i := i + 1; end loop;
    k := k || case when i = 1 then '' else i::text end;
    clean := public.rbac_clean_perms(p_perms);
    insert into app_roles (key, name, description, data_scope) values (k, nm, nullif(trim(p_description), ''), coalesce(p_scope, 'assigned'));
    insert into role_permissions (role_key, module_key, action)
      select k, e.key, a from jsonb_each(clean) e, jsonb_array_elements_text(e.value) a;
    after := jsonb_build_object('name', nm, 'scope', coalesce(p_scope, 'assigned'), 'perms', clean);
    perform public.rbac_audit('Role created', 'role', k, nm, k, null, after, format('Created role "%s"', nm));
    return json_build_object('ok', true, 'key', k);
  end if;

  select * into r from app_roles where key = p_key;
  if not found then raise exception 'That role no longer exists.'; end if;
  before := jsonb_build_object('name', r.name, 'description', r.description, 'scope', r.data_scope, 'perms', public.rbac_role_perms(r.key));
  if r.key = 'SuperAdmin' then
    -- Super Admin always has full access; only the description can change.
    update app_roles set description = nullif(trim(p_description), ''), updated_at = now() where key = r.key;
    return json_build_object('ok', true, 'key', r.key);
  end if;
  clean := public.rbac_clean_perms(p_perms);
  update app_roles set name = nm, description = nullif(trim(p_description), ''), data_scope = coalesce(p_scope, data_scope), updated_at = now()
   where key = r.key;
  delete from role_permissions where role_key = r.key;
  insert into role_permissions (role_key, module_key, action)
    select r.key, e.key, a from jsonb_each(clean) e, jsonb_array_elements_text(e.value) a;
  after := jsonb_build_object('name', nm, 'description', nullif(trim(p_description), ''), 'scope', coalesce(p_scope, r.data_scope), 'perms', clean);
  if before is distinct from after then
    perform public.rbac_audit(case when before->'perms' is distinct from after->'perms' then 'Role permissions changed' else 'Role details changed' end,
      'role', r.key, nm, r.key, before, after,
      format('Role "%s" updated (%s users with this role)', nm, (select count(*) from app_users where role = r.key)));
  end if;
  return json_build_object('ok', true, 'key', r.key);
end;
$$;

create or replace function public.admin_duplicate_role(p_from text, p_name text)
returns json language plpgsql security definer set search_path to 'public' as $$
declare r app_roles; res json;
begin
  perform public.rbac_require_admin();
  select * into r from app_roles where key = p_from;
  if not found then raise exception 'That role no longer exists.'; end if;
  if r.key = 'SuperAdmin' then raise exception 'The Super Admin role cannot be duplicated.'; end if;
  res := public.admin_save_role(null, p_name, r.description, r.data_scope, public.rbac_role_perms(r.key));
  return res;
end;
$$;

create or replace function public.admin_delete_role(p_key text)
returns json language plpgsql security definer set search_path to 'public' as $$
declare r app_roles; n int;
begin
  perform public.rbac_require_admin();
  select * into r from app_roles where key = p_key;
  if not found then raise exception 'That role no longer exists.'; end if;
  if r.is_system then raise exception 'The % role cannot be deleted.', r.name; end if;
  select count(*) into n from app_users where role = r.key;
  if n > 0 then raise exception '% user% still % this role. Move them to another role first.', n, case when n = 1 then '' else 's' end, case when n = 1 then 'has' else 'have' end; end if;
  perform public.rbac_audit('Role deleted', 'role', r.key, r.name, r.key,
    jsonb_build_object('name', r.name, 'scope', r.data_scope, 'perms', public.rbac_role_perms(r.key)), null, format('Deleted role "%s"', r.name));
  delete from app_roles where key = r.key;
  return json_build_object('ok', true);
end;
$$;

-- ---------- admin: users ----------
drop function if exists public.admin_list_users();
create or replace function public.admin_list_users()
returns table(id uuid, user_id text, full_name text, role text, role_name text, assigned_courses text[], department text,
              is_active boolean, created_at timestamptz, last_login_at timestamptz, locked boolean, overrides jsonb)
language plpgsql stable security definer set search_path to 'public' as $$
begin
  perform public.rbac_require_admin();
  return query
    select a.id, a.user_id, a.full_name, a.role, coalesce(r.name, a.role), a.assigned_courses, a.department, a.is_active, a.created_at,
           a.last_login_at, coalesce(a.locked_until > now(), false), public.rbac_user_overrides(a.id)
      from app_users a left join app_roles r on r.key = a.role order by a.full_name;
end;
$$;

drop function if exists public.admin_create_user(text, text, text, text[], text);
create or replace function public.admin_create_user(p_user_id text, p_full_name text, p_role text, p_courses text[], p_password text,
  p_department text default null)
returns json language plpgsql security definer set search_path to 'public', 'extensions' as $$
declare uid text := upper(trim(coalesce(p_user_id, ''))); nid uuid;
begin
  if not public.app_is_admin() then return json_build_object('ok', false, 'error', 'Only a Super Admin can add users.'); end if;
  if uid !~ '^[A-Z0-9_.-]{3,40}$' then return json_build_object('ok', false, 'error', 'User ID: 3–40 letters, numbers or _ (e.g. SM_ATHULYA).'); end if;
  if trim(coalesce(p_full_name, '')) = '' then return json_build_object('ok', false, 'error', 'Please type the full name.'); end if;
  if not exists (select 1 from app_roles where key = p_role) then return json_build_object('ok', false, 'error', 'Choose a role.'); end if;
  if length(coalesce(p_password, '')) < 8 then return json_build_object('ok', false, 'error', 'Password must be at least 8 characters.'); end if;
  insert into app_users (user_id, full_name, role, assigned_courses, password_hash, department)
  values (uid, trim(p_full_name), p_role, coalesce(p_courses, '{}'), crypt(p_password, gen_salt('bf')), nullif(trim(p_department), ''))
  returning id into nid;
  perform public.rbac_audit('User created', 'user', uid, trim(p_full_name), p_role, null,
    jsonb_build_object('role', p_role, 'courses', coalesce(p_courses, '{}'), 'department', nullif(trim(p_department), '')),
    format('Created user %s with role %s', uid, (select name from app_roles where key = p_role)));
  return json_build_object('ok', true, 'id', nid);
exception when unique_violation then
  return json_build_object('ok', false, 'error', 'That User ID already exists.');
end;
$$;

create or replace function public.admin_update_user(p_id uuid, p_full_name text, p_role text, p_courses text[], p_department text)
returns json language plpgsql security definer set search_path to 'public' as $$
declare u app_users; me app_users; before jsonb; after jsonb;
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
  before := jsonb_build_object('name', u.full_name, 'role', u.role, 'courses', u.assigned_courses, 'department', u.department);
  update app_users set full_name = trim(p_full_name), role = p_role, assigned_courses = coalesce(p_courses, '{}'),
         department = nullif(trim(p_department), '') where id = p_id;
  after := jsonb_build_object('name', trim(p_full_name), 'role', p_role, 'courses', coalesce(p_courses, '{}'), 'department', nullif(trim(p_department), ''));
  if before is distinct from after then
    perform public.rbac_audit(case when u.role is distinct from p_role then 'Role changed' else 'User details changed' end,
      'user', u.user_id, trim(p_full_name), p_role, before, after,
      case when u.role is distinct from p_role
        then format('%s: role %s → %s', u.user_id, (select name from app_roles where key = u.role), (select name from app_roles where key = p_role))
        else format('%s: details updated', u.user_id) end);
  end if;
  if u.role is distinct from p_role then delete from app_sessions where user_ref = u.id; end if;  -- sign in again with the new role
  return json_build_object('ok', true);
end;
$$;

create or replace function public.admin_set_user_active(p_id uuid, p_active boolean)
returns void language plpgsql security definer set search_path to 'public' as $$
declare u app_users;
begin
  perform public.rbac_require_admin();
  if p_id = (public.app_current_user()).id then raise exception 'You cannot deactivate yourself.'; end if;
  select * into u from app_users where id = p_id;
  if not found then raise exception 'That user no longer exists.'; end if;
  if not p_active and u.role = 'SuperAdmin' and u.is_active
     and (select count(*) from app_users where role = 'SuperAdmin' and is_active) <= 1 then
    raise exception 'This is the last active Super Admin and cannot be deactivated.';
  end if;
  if u.is_active = p_active then return; end if;
  update app_users set is_active = p_active where id = p_id;
  if not p_active then delete from app_sessions where user_ref = p_id; end if;
  perform public.rbac_audit(case when p_active then 'User activated' else 'User deactivated' end, 'user', u.user_id, u.full_name, u.role,
    jsonb_build_object('active', u.is_active), jsonb_build_object('active', p_active),
    format('%s %s', u.user_id, case when p_active then 'activated' else 'deactivated' end));
end;
$$;

create or replace function public.admin_reset_password(p_id uuid, p_password text)
returns json language plpgsql security definer set search_path to 'public', 'extensions' as $$
declare u app_users;
begin
  if not public.app_is_admin() then return json_build_object('ok', false, 'error', 'Not allowed'); end if;
  if length(coalesce(p_password, '')) < 8 then return json_build_object('ok', false, 'error', 'Password must be at least 8 characters.'); end if;
  select * into u from app_users where id = p_id;
  if not found then return json_build_object('ok', false, 'error', 'That user no longer exists.'); end if;
  update app_users set password_hash = crypt(p_password, gen_salt('bf')), failed_attempts = 0, locked_until = null where id = p_id;
  delete from app_sessions where user_ref = p_id and p_id <> (public.app_current_user()).id;
  perform public.rbac_audit('Password reset', 'user', u.user_id, u.full_name, u.role, null, null, format('Password reset for %s', u.user_id));
  return json_build_object('ok', true);
end;
$$;

create or replace function public.admin_set_user_overrides(p_id uuid, p_overrides jsonb)
returns json language plpgsql security definer set search_path to 'public' as $$
declare u app_users; me app_users; before jsonb; after jsonb; x jsonb; m app_modules; role_has boolean;
begin
  perform public.rbac_require_admin();
  me := public.app_current_user();
  select * into u from app_users where id = p_id;
  if not found then raise exception 'That user no longer exists.'; end if;
  if u.id = me.id then raise exception 'You cannot change your own permissions.'; end if;
  if u.role = 'SuperAdmin' then raise exception 'Super Admins always have full access; individual permissions do not apply.'; end if;
  before := public.rbac_user_overrides(u.id);
  delete from user_permission_overrides where user_ref = u.id;
  for x in select * from jsonb_array_elements(coalesce(p_overrides, '[]'::jsonb)) loop
    select * into m from app_modules where key = x->>'module';
    if not found or m.admin_only or not ((x->>'action') = any(m.actions)) then
      raise exception 'Permission %/% cannot be set.', x->>'module', x->>'action';
    end if;
    role_has := exists (select 1 from role_permissions where role_key = u.role and module_key = m.key and action = x->>'action');
    if role_has = (x->>'allowed')::boolean then continue; end if;   -- same as the role: no override needed
    insert into user_permission_overrides (user_ref, module_key, action, allowed, set_by)
    values (u.id, m.key, x->>'action', (x->>'allowed')::boolean, me.user_id)
    on conflict (user_ref, module_key, action) do update set allowed = excluded.allowed, set_by = excluded.set_by, set_at = now();
  end loop;
  after := public.rbac_user_overrides(u.id);
  if before is distinct from after then
    perform public.rbac_audit(case when jsonb_array_length(after) = 0 then 'Reset to role defaults' else 'Individual permissions changed' end,
      'user', u.user_id, u.full_name, u.role, before, after,
      format('%s: %s individual permission%s', u.user_id, jsonb_array_length(after), case when jsonb_array_length(after) = 1 then '' else 's' end));
  end if;
  return json_build_object('ok', true, 'overrides', after);
end;
$$;

-- ---------- login: remember last sign-in ----------
create or replace function public.app_login(p_user_id text, p_password text)
returns json language plpgsql security definer set search_path to 'public', 'extensions' as $function$
declare
  u app_users;
  t uuid;
  attempts int;
  uid text := upper(trim(p_user_id));
begin
  select * into u from app_users where user_id = uid;
  if not found then
    insert into activity_log (user_id, user_name, action, entity, entity_id, summary)
    values (left(uid, 60), 'Unknown user', 'Sign-in failed', 'Sign-in', left(uid, 60), format('Sign-in failed: no account with User ID %s', left(uid, 60)));
    return json_build_object('ok', false, 'error', 'Invalid User ID or Password.');
  end if;
  if not u.is_active then
    insert into activity_log (user_id, user_name, user_role, action, entity, entity_id, summary)
    values (u.user_id, u.full_name, u.role, 'Sign-in failed', 'Sign-in', u.user_id, 'Sign-in refused: account is deactivated');
    return json_build_object('ok', false, 'error', 'Account deactivated. Contact SuperAdmin.');
  end if;
  if u.locked_until is not null and u.locked_until > now() then
    insert into activity_log (user_id, user_name, user_role, action, entity, entity_id, summary)
    values (u.user_id, u.full_name, u.role, 'Sign-in failed', 'Sign-in', u.user_id, 'Sign-in refused: account is locked after too many failed attempts');
    return json_build_object('ok', false, 'error', 'Account temporarily locked due to multiple failed attempts.');
  end if;
  if u.password_hash <> crypt(p_password, u.password_hash) then
    attempts := u.failed_attempts + 1;
    update app_users
       set failed_attempts = attempts,
           locked_until = case when attempts >= 5 then now() + interval '30 minutes' else null end
     where id = u.id;
    insert into activity_log (user_id, user_name, user_role, action, entity, entity_id, summary)
    values (u.user_id, u.full_name, u.role, 'Sign-in failed', 'Sign-in', u.user_id,
            case when attempts >= 5 then 'Wrong password — account locked for 30 minutes' else format('Wrong password (attempt %s of 5)', attempts) end);
    return json_build_object('ok', false, 'error',
      case when attempts >= 5 then 'Too many failed attempts. Account locked for 30 minutes.'
           else format('Invalid credentials (%s attempts left).', 5 - attempts) end);
  end if;

  update app_users set failed_attempts = 0, locked_until = null, last_login_at = now() where id = u.id;
  delete from app_sessions where expires_at < now();
  insert into app_sessions (user_ref) values (u.id) returning token into t;
  insert into activity_log (user_id, user_name, user_role, action, entity, entity_id, summary)
  values (u.user_id, u.full_name, u.role, 'Signed in', 'Sign-in', u.user_id, 'Signed in');

  return json_build_object('ok', true, 'token', t, 'user', json_build_object(
    'id', u.id, 'user_id', u.user_id, 'full_name', u.full_name,
    'role', u.role, 'assigned_courses', u.assigned_courses));
end;
$function$;

drop function if exists public.admin_set_user_permissions(uuid, boolean, boolean);

-- ---------- database rules (RLS) now use permissions ----------
alter table app_modules enable row level security;
alter table app_roles enable row level security;
alter table role_permissions enable row level security;
alter table user_permission_overrides enable row level security;
alter table access_audit_log enable row level security;

drop policy if exists app_modules_read on app_modules;
create policy app_modules_read on app_modules for select using (public.app_is_signed_in());
drop policy if exists app_roles_read on app_roles;
create policy app_roles_read on app_roles for select using (public.app_is_signed_in());
drop policy if exists role_permissions_read on role_permissions;
create policy role_permissions_read on role_permissions for select using (public.app_is_admin());
drop policy if exists user_overrides_read on user_permission_overrides;
create policy user_overrides_read on user_permission_overrides for select using (public.app_is_admin());
drop policy if exists access_audit_read on access_audit_log;
create policy access_audit_read on access_audit_log for select using (public.app_is_admin());

drop policy if exists activity_log_read on activity_log;
create policy activity_log_read on activity_log for select using (public.app_has_perm('activity_log', 'view'));

drop policy if exists batches_insert on batches;
create policy batches_insert on batches for insert with check (public.app_has_perm('batches', 'create'));
drop policy if exists batches_update on batches;
create policy batches_update on batches for update
  using (public.app_has_perm('batches', 'edit') and (public.app_scope_all() or coordinator_id = public.app_user_id() or course_name = any(public.app_user_courses())))
  with check (public.app_has_perm('batches', 'edit') and (public.app_scope_all() or coordinator_id = public.app_user_id() or course_name = any(public.app_user_courses())));
drop policy if exists batches_delete on batches;
create policy batches_delete on batches for delete using (public.app_has_perm('batches', 'delete'));

drop policy if exists sessions_insert on live_sessions;
create policy sessions_insert on live_sessions for insert with check (public.app_has_perm('sessions', 'create') and public.app_in_scope(batch_id));
drop policy if exists sessions_update on live_sessions;
create policy sessions_update on live_sessions for update
  using ((public.app_has_perm('sessions', 'edit') and public.app_in_scope(batch_id)) or public.app_has_perm('schedule_sent', 'edit'))
  with check ((public.app_has_perm('sessions', 'edit') and public.app_in_scope(batch_id)) or public.app_has_perm('schedule_sent', 'edit'));
drop policy if exists sessions_delete on live_sessions;
create policy sessions_delete on live_sessions for delete using (public.app_has_perm('sessions', 'delete') and public.app_in_scope(batch_id));

drop policy if exists mentors_insert on mentors;
create policy mentors_insert on mentors for insert with check (public.app_has_perm('mentors', 'create'));
drop policy if exists mentors_update on mentors;
create policy mentors_update on mentors for update using (public.app_has_perm('mentors', 'edit')) with check (public.app_has_perm('mentors', 'edit'));
drop policy if exists mentors_delete on mentors;
create policy mentors_delete on mentors for delete using (public.app_has_perm('mentors', 'delete'));

drop policy if exists stream_owners_insert on stream_owners;
create policy stream_owners_insert on stream_owners for insert with check (public.app_has_perm('streams', 'edit'));
drop policy if exists stream_owners_update on stream_owners;
create policy stream_owners_update on stream_owners for update using (public.app_has_perm('streams', 'edit')) with check (public.app_has_perm('streams', 'edit'));
drop policy if exists stream_owners_delete on stream_owners;
create policy stream_owners_delete on stream_owners for delete using (public.app_has_perm('streams', 'edit'));

drop policy if exists key_dates_insert on stream_key_dates;
create policy key_dates_insert on stream_key_dates for insert with check (public.app_has_perm('key_dates', 'create'));
drop policy if exists key_dates_update on stream_key_dates;
create policy key_dates_update on stream_key_dates for update
  using (public.app_has_perm('key_dates', 'edit') or (created_by = public.app_user_id() and public.app_has_perm('key_dates', 'create')))
  with check (public.app_has_perm('key_dates', 'edit') or (created_by = public.app_user_id() and public.app_has_perm('key_dates', 'create')));
drop policy if exists key_dates_delete on stream_key_dates;
create policy key_dates_delete on stream_key_dates for delete
  using (public.app_has_perm('key_dates', 'delete') or (created_by = public.app_user_id() and public.app_has_perm('key_dates', 'create')));

drop policy if exists course_streams_insert on course_streams;
create policy course_streams_insert on course_streams for insert
  with check (public.app_has_perm('catalog', 'create') or public.app_has_perm('batches', 'create') or public.app_has_perm('batches', 'edit'));
drop policy if exists course_streams_delete on course_streams;
create policy course_streams_delete on course_streams for delete using (public.app_has_perm('catalog', 'delete'));
drop policy if exists batch_durations_insert on batch_durations;
create policy batch_durations_insert on batch_durations for insert
  with check (public.app_has_perm('catalog', 'create') or public.app_has_perm('batches', 'create') or public.app_has_perm('batches', 'edit'));
drop policy if exists batch_durations_delete on batch_durations;
create policy batch_durations_delete on batch_durations for delete using (public.app_has_perm('catalog', 'delete'));

-- ---------- triggers / functions that checked role names ----------
create or replace function public.batches_before_update()
returns trigger language plpgsql security definer set search_path to 'public' as $function$
begin
  new.id := old.id; new.batch_code := old.batch_code; new.created_at := old.created_at;
  if (new.coordinator_id is distinct from old.coordinator_id or new.team_lead_id is distinct from old.team_lead_id)
     and public.app_user_id() is not null and not public.app_can_manage() then
    raise exception 'Only users who can edit all batches can change the coordinator or team lead of a batch.';
  end if;
  new.batch_name := nullif(regexp_replace(trim(new.batch_name), '\s+', ' ', 'g'), '');
  new.course_name := nullif(trim(new.course_name), '');
  new.stream_name := nullif(trim(new.stream_name), '');
  if new.batch_name is null then raise exception 'The batch name can''t be empty.'; end if;
  if new.course_name is null or new.stream_name is null then raise exception 'Choose a course and a stream.'; end if;
  if new.start_date is not null and new.end_date is not null and new.end_date < new.start_date then raise exception 'The end date is before the start date.'; end if;
  return new;
end;
$function$;

-- Schedule-sent-only users (edit on Schedule Sent but not on Live Sessions) can change only the sent status.
create or replace function public.live_sessions_tracking()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare
  who text := public.app_user_id();
  fmt text;
  priv boolean := session_user in ('postgres', 'supabase_admin') and who is null;
  can_sent boolean := priv or public.app_has_perm('schedule_sent', 'edit');
  s_status text; s_at timestamptz; s_by text; s_date date; s_start time; s_end time; s_note text;
begin
  if tg_op = 'INSERT' then
    if not can_sent then
      new.sched_status := 'Not sent'; new.sched_sent_at := null; new.sched_sent_by := null;
      new.sched_sent_date := null; new.sched_sent_start := null; new.sched_sent_end := null; new.sched_note := null;
    end if;
    if new.is_completed then
      if new.session_date > (now() at time zone 'Asia/Kolkata')::date then raise exception 'A session can only be marked completed on or after its date.'; end if;
      new.completed_at := coalesce(new.completed_at, now()); new.completed_by := coalesce(new.completed_by, who);
    end if;
    return new;
  end if;

  -- Without session edit rights (in scope), only the schedule-sent fields may change.
  if not priv and not (public.app_has_perm('sessions', 'edit') and public.app_in_scope(old.batch_id)) then
    s_status := new.sched_status; s_at := new.sched_sent_at; s_by := new.sched_sent_by; s_date := new.sched_sent_date;
    s_start := new.sched_sent_start; s_end := new.sched_sent_end; s_note := new.sched_note;
    new := old;
    new.sched_status := s_status; new.sched_sent_at := s_at; new.sched_sent_by := s_by; new.sched_sent_date := s_date;
    new.sched_sent_start := s_start; new.sched_sent_end := s_end; new.sched_note := s_note;
  end if;

  if not can_sent then
    new.sched_status := old.sched_status; new.sched_sent_at := old.sched_sent_at; new.sched_sent_by := old.sched_sent_by;
    new.sched_sent_date := old.sched_sent_date; new.sched_sent_start := old.sched_sent_start;
    new.sched_sent_end := old.sched_sent_end; new.sched_note := old.sched_note;
  end if;

  if new.sched_status = 'Sent' and (old.sched_status is distinct from 'Sent' or new.sched_sent_at is distinct from old.sched_sent_at) then
    new.sched_sent_at := now();
    new.sched_sent_by := who;
    new.sched_sent_date := new.session_date; new.sched_sent_start := new.start_time; new.sched_sent_end := new.end_time;
    new.sched_note := null;
  elsif new.sched_status = 'Not sent' and old.sched_status is distinct from 'Not sent' then
    new.sched_sent_at := null; new.sched_sent_by := null; new.sched_sent_date := null;
    new.sched_sent_start := null; new.sched_sent_end := null; new.sched_note := null;
  end if;

  if new.sched_status in ('Sent', 'Resend needed') and new.sched_sent_date is not null
     and (new.session_date, new.start_time, new.end_time) is distinct from (old.session_date, old.start_time, old.end_time) then
    if (new.session_date, new.start_time, new.end_time) = (new.sched_sent_date, new.sched_sent_start, new.sched_sent_end) then
      new.sched_status := 'Sent'; new.sched_note := null;
    else
      fmt := 'DD-Mon-YYYY';
      new.sched_status := 'Resend needed';
      new.sched_note := format('Rescheduled: sent as %s %s–%s, now %s %s–%s',
        to_char(new.sched_sent_date, fmt), to_char(new.sched_sent_start, 'HH24:MI'), to_char(new.sched_sent_end, 'HH24:MI'),
        to_char(new.session_date, fmt), to_char(new.start_time, 'HH24:MI'), to_char(new.end_time, 'HH24:MI'));
    end if;
  end if;

  if new.is_completed is distinct from old.is_completed then
    if new.is_completed then
      if new.session_date > (now() at time zone 'Asia/Kolkata')::date then raise exception 'A session can only be marked completed on or after its date.'; end if;
      new.completed_at := now(); new.completed_by := who;
    else
      new.completed_at := null; new.completed_by := null;
    end if;
  end if;
  return new;
end;
$$;

-- catalog_rename / catalog_delete: permission checks replace the role check (rest unchanged).
do $$
declare d text;
begin
  select pg_get_functiondef('public.catalog_rename(text,text,text,text,boolean)'::regprocedure) into d;
  d := replace(d, 'if not public.app_can_manage() then raise exception ''Only SuperAdmins and Team Leads can rename list entries.''; end if;',
                  'if not public.app_has_perm(''catalog'', ''edit'') then raise exception ''You do not have permission to rename list entries.''; end if;');
  if position('app_has_perm' in d) = 0 then raise exception 'catalog_rename check not replaced'; end if;
  execute d;
  select pg_get_functiondef('public.catalog_delete(text,text,text)'::regprocedure) into d;
  d := replace(d, 'if not public.app_can_manage() then raise exception ''Only SuperAdmins and Team Leads can delete list entries.''; end if;',
                  'if not public.app_has_perm(''catalog'', ''delete'') then raise exception ''You do not have permission to delete list entries.''; end if;');
  if position('app_has_perm' in d) = 0 then raise exception 'catalog_delete check not replaced'; end if;
  execute d;
end $$;

-- Execute rights: admin and permission functions are callable by the app (they check the caller themselves).
grant execute on function public.app_has_perm(text, text), public.app_my_access(), public.admin_rbac_state(),
  public.admin_sync_modules(jsonb), public.admin_save_role(text, text, text, text, jsonb), public.admin_duplicate_role(text, text),
  public.admin_delete_role(text), public.admin_list_users(), public.admin_create_user(text, text, text, text[], text, text),
  public.admin_update_user(uuid, text, text, text[], text), public.admin_set_user_overrides(uuid, jsonb) to anon, authenticated;
grant select on app_modules, app_roles, role_permissions, user_permission_overrides, access_audit_log to anon, authenticated;

-- Internal helpers are not callable from the app directly.
revoke all on function public.rbac_audit(text, text, text, text, text, jsonb, jsonb, text), public.app_perm_effective(uuid, text, text, text),
  public.rbac_role_perms(text), public.rbac_user_overrides(uuid), public.rbac_clean_perms(jsonb) from public, anon, authenticated;
