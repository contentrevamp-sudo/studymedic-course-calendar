-- 012: "Manager" role: sees every batch, session and report (Team Dashboard,
-- Management Reports) but can't change anything. Batch create/edit and
-- session rules don't include Manager, so the database keeps it read-only.
alter table public.app_users drop constraint if exists app_users_role_check;
alter table public.app_users add constraint app_users_role_check
  check (role = any (array['SuperAdmin', 'TeamLead', 'Coordinator', 'Manager']));
