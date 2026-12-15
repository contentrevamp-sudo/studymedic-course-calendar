-- 020: My To-Do (personal, private to-do list) — 15 Dec 2026
-- * Each person sees and changes only their own to-dos (not even Super Admins see other people's).
-- * Fields: title, notes, list (e.g. Inbox, Work, Personal), priority 1 (highest) – 4 (none), due date and optional time,
--   repeat (daily / weekdays / weekly / monthly), board status (todo / doing / done), subtasks (parent_id), manual order.
-- * Completing a repeating to-do creates the next one automatically (next due date), like Todoist / Google Tasks.
-- * Not written to the Activity Log (personal notes).

create table if not exists todos (
  id uuid primary key default gen_random_uuid(),
  owner text not null references app_users(user_id) on update cascade on delete cascade,
  title text not null check (length(trim(title)) between 1 and 300),
  notes text,
  list_name text not null default 'Inbox' check (length(trim(list_name)) between 1 and 40),
  priority smallint not null default 4 check (priority between 1 and 4),
  due_date date,
  due_time time,
  recurrence text not null default 'none' check (recurrence in ('none', 'daily', 'weekdays', 'weekly', 'monthly')),
  status text not null default 'todo' check (status in ('todo', 'doing', 'done')),
  done_at timestamptz,
  parent_id uuid references todos(id) on delete cascade,
  sort_order double precision not null default extract(epoch from clock_timestamp()),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists todos_owner_idx on todos (owner, status);
create index if not exists todos_parent_idx on todos (parent_id);

create or replace function public.todos_before_write()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare who text := public.app_user_id();
begin
  if tg_op = 'INSERT' then
    if who is not null then new.owner := who; end if;
    new.created_at := now();
  else
    new.id := old.id; new.owner := old.owner; new.created_at := old.created_at;
  end if;
  if new.parent_id is not null and not exists (select 1 from todos p where p.id = new.parent_id and p.owner = new.owner and p.parent_id is null) then
    raise exception 'Subtasks can only be added to your own to-dos (one level).';
  end if;
  new.title := regexp_replace(trim(new.title), '\s+', ' ', 'g');
  new.notes := nullif(trim(new.notes), '');
  new.list_name := regexp_replace(trim(coalesce(nullif(trim(new.list_name), ''), 'Inbox')), '\s+', ' ', 'g');
  if new.due_date is null then new.due_time := null; end if;
  if new.status = 'done' then new.done_at := coalesce(case when tg_op = 'UPDATE' and old.status = 'done' then old.done_at end, now());
  else new.done_at := null; end if;
  new.updated_at := now();
  return new;
end;
$$;
drop trigger if exists trg_todos_before_write on todos;
create trigger trg_todos_before_write before insert or update on todos for each row execute function public.todos_before_write();

-- Completing a repeating to-do: add the next one (same details, next due date, subtasks reopened and copied).
create or replace function public.todos_after_done()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare nd date; base date; nid uuid;
begin
  if new.status = 'done' and old.status <> 'done' and new.recurrence <> 'none' and new.parent_id is null then
    base := greatest(coalesce(new.due_date, current_date), current_date);
    nd := case new.recurrence
      when 'daily' then base + 1
      when 'weekdays' then base + case extract(isodow from base)::int when 5 then 3 when 6 then 2 else 1 end
      when 'weekly' then coalesce(new.due_date, current_date) + 7
      when 'monthly' then (coalesce(new.due_date, current_date) + interval '1 month')::date end;
    while nd < current_date and new.recurrence in ('weekly', 'monthly') loop
      nd := case new.recurrence when 'weekly' then nd + 7 else (nd + interval '1 month')::date end;
    end loop;
    insert into todos (owner, title, notes, list_name, priority, due_date, due_time, recurrence, status, sort_order)
    values (new.owner, new.title, new.notes, new.list_name, new.priority, nd, new.due_time, new.recurrence, 'todo', new.sort_order)
    returning id into nid;
    insert into todos (owner, title, list_name, priority, parent_id, status, sort_order)
    select owner, title, list_name, 4, nid, 'todo', sort_order from todos where parent_id = new.id;
  end if;
  return new;
end;
$$;
drop trigger if exists trg_todos_after_done on todos;
create trigger trg_todos_after_done after update on todos for each row execute function public.todos_after_done();

alter table todos enable row level security;
drop policy if exists todos_own on todos;
create policy todos_own on todos for all
  using (owner = public.app_user_id() and public.app_has_perm('my_todo', 'view'))
  with check (owner = public.app_user_id() and public.app_has_perm('my_todo', 'view'));
grant select, insert, update, delete on todos to anon, authenticated;

-- Module, granted to every role: it is a personal list, so everyone gets their own (can be removed per role or person).
insert into app_modules (key, name, category, description, actions, sort) values
  ('my_todo', 'My To-Do', 'Dashboard', 'Personal, private to-do list (each person sees only their own)', '{view}', 12)
on conflict (key) do nothing;
insert into role_permissions (role_key, module_key, action)
select key, 'my_todo', 'view' from app_roles where key <> 'SuperAdmin'
on conflict do nothing;
select public.rbac_audit('Module registered', 'module', 'my_todo', 'My To-Do', null, null, jsonb_build_object('actions', array['view']),
  'New module "My To-Do" (personal to-do list) added and View granted to every role');
