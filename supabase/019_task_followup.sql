-- 019: task follow-up date (set by the assigner; the assignee can't change it) and status_changed_at
-- (time of the last status change, used for "not started / no update for N days"). Applied 15 Dec 2026.
-- tasks_before_write and trg_log_task re-created: status_changed_at is stamped on insert and on every
-- status change, and is left out of the Activity Log diff. See the applied migration for the full bodies.
alter table tasks add column if not exists follow_up_date date;
alter table tasks add column if not exists status_changed_at timestamptz;
update tasks set status_changed_at = coalesce(status_changed_at, updated_at, created_at);
