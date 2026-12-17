-- 026: a request can be withdrawn only before anyone (other than the requester) has approved it (17 Dec 2026).
create or replace function public.withdraw_session_change(p_id uuid)
returns json language plpgsql security definer set search_path to 'public' as $$
declare me app_users := public.app_current_user(); r session_changes;
begin
  select * into r from session_changes where id = p_id for update;
  if not found then raise exception 'Request not found.'; end if;
  if r.stage not in ('Team Lead', 'Manager') then raise exception 'Only a request that is still waiting can be withdrawn.'; end if;
  if r.requested_by is distinct from me.user_id and me.role is distinct from 'SuperAdmin' then raise exception 'Only the person who asked can withdraw this request.'; end if;
  if me.role is distinct from 'SuperAdmin' and r.tl_at is not null and r.tl_by is distinct from r.requested_by then
    raise exception 'This request has already been approved by the Team Lead, so it can''t be withdrawn. Ask the Manager to reject it if it''s no longer needed.';
  end if;
  update session_changes set stage = 'Withdrawn', withdrawn_at = now(), updated_at = now() where id = p_id returning * into r;
  perform log_activity('Withdrawn', 'Session change', r.id::text, r.batch_id, format('%s request withdrawn by %s', r.kind, me.full_name), null);
  return row_to_json(r);
end;
$$;
