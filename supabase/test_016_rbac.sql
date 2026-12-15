-- Dry-run checks for 016 (run after the migration in the same transaction; ends with an error so everything rolls back).
do $T$
declare
  out text := '';
  t_sa uuid; t_co uuid; t_co2 uuid; t_mg uuid; t_dc uuid; t_tl uuid;
  id_sa uuid; id_co uuid; id_co2 uuid; id_mg uuid; id_dc uuid; id_tl uuid;
  sid uuid; bid uuid; n int; j json; e text; v text; tm time;
  newb uuid;
begin
  select id into id_sa from app_users where user_id = 'SM_DILEEP';
  select id into id_co from app_users where user_id = 'SM_THASLEEMA';
  select id into id_co2 from app_users where user_id = 'SM_JELIN';
  select id into id_mg from app_users where user_id = 'SM_DILEEPRAJ';
  select id into id_dc from app_users where user_id = 'SM_VIKAS';
  select id into id_tl from app_users where user_id = 'SM_SIJIN';
  insert into app_sessions(user_ref) values (id_sa) returning token into t_sa;
  insert into app_sessions(user_ref) values (id_co) returning token into t_co;
  insert into app_sessions(user_ref) values (id_co2) returning token into t_co2;
  insert into app_sessions(user_ref) values (id_mg) returning token into t_mg;
  insert into app_sessions(user_ref) values (id_dc) returning token into t_dc;
  insert into app_sessions(user_ref) values (id_tl) returning token into t_tl;
  select id into bid from batches where batch_code = 'SM-B-1018';
  select id into sid from live_sessions where batch_id = bid order by session_date limit 1;

  -- 1. my access per role
  perform set_config('request.headers', json_build_object('x-app-token', t_co)::text, true); set local role authenticated;
  j := app_my_access(); out := out || ' |1 CO scope=' || (j->>'scope') || ' mods=' || (select count(*) from json_object_keys(j->'perms'));
  out := out || ' create_batch=' || app_has_perm('batches','create') || ' edit_sess=' || app_has_perm('sessions','edit');
  -- own batch session edit ok
  update live_sessions set remarks = coalesce(remarks,'') where id = sid; get diagnostics n = row_count; out := out || ' |2 CO own edit rows=' || n;
  begin insert into batches(batch_name, course_name, stream_name) values ('X','MRCPCH','X'); out := out || ' |3 CO create batch ALLOWED(bad)';
  exception when others then out := out || ' |3 CO create batch refused'; end;
  begin perform admin_rbac_state(); out := out || ' |4 CO admin state ALLOWED(bad)'; exception when others then out := out || ' |4 CO admin refused'; end;
  begin perform admin_set_user_overrides(id_co, '[{"module":"batches","action":"create","allowed":true}]'); out := out || ' |5 CO self-escalate ALLOWED(bad)';
  exception when others then out := out || ' |5 CO self-escalate refused'; end;
  select count(*) into n from access_audit_log; out := out || ' |6 CO audit rows visible=' || n;
  select count(*) into n from activity_log; out := out || ' CO activity rows=' || n;
  reset role;

  -- other coordinator: not their batch
  perform set_config('request.headers', json_build_object('x-app-token', t_co2)::text, true); set local role authenticated;
  update live_sessions set remarks = coalesce(remarks,'') where id = sid; get diagnostics n = row_count; out := out || ' |7 CO2 other batch rows=' || n;
  reset role;

  -- manager
  perform set_config('request.headers', json_build_object('x-app-token', t_mg)::text, true); set local role authenticated;
  j := app_my_access(); out := out || ' |8 MG mods=' || (select count(*) from json_object_keys(j->'perms')) || ' reports=' || coalesce(j->'perms'->>'reports','-');
  update live_sessions set remarks = coalesce(remarks,'') where id = sid; get diagnostics n = row_count; out := out || ' MG edit rows=' || n;
  select count(*) into n from activity_log; out := out || ' MG activity rows=' || n;
  reset role;

  -- document controller
  perform set_config('request.headers', json_build_object('x-app-token', t_dc)::text, true); set local role authenticated;
  update live_sessions set sched_status = 'Sent' where id = sid; get diagnostics n = row_count;
  reset role; select sched_status into v from live_sessions where id = sid; out := out || ' |9 DC sent rows=' || n || ' status=' || v;
  set local role authenticated;
  begin update batches set batch_name = batch_name where id = bid; get diagnostics n = row_count; out := out || ' DC batch edit rows=' || n;
  exception when others then out := out || ' DC batch edit err'; end;
  reset role;

  -- team lead: owner change allowed (scope all + batches.edit)
  perform set_config('request.headers', json_build_object('x-app-token', t_tl)::text, true); set local role authenticated;
  begin update batches set team_lead_id = 'SM_AJAY' where id = bid; get diagnostics n = row_count; out := out || ' |10 TL owner change rows=' || n;
  exception when others then out := out || ' |10 TL owner change err ' || sqlerrm; end;
  reset role;

  -- super admin: RBAC actions
  perform set_config('request.headers', json_build_object('x-app-token', t_sa)::text, true); set local role authenticated;
  j := admin_rbac_state(); out := out || ' |11 SA roles=' || json_array_length(j->'roles') || ' modules=' || json_array_length(j->'modules');
  -- individual restriction for coordinator: no session edit
  perform admin_set_user_overrides(id_co, '[{"module":"sessions","action":"edit","allowed":false},{"module":"batches","action":"create","allowed":true}]');
  begin perform admin_set_user_overrides(id_sa, '[]'); out := out || ' SA self overrides ALLOWED(bad)'; exception when others then out := out || ' SA self overrides refused'; end;
  begin perform admin_update_user(id_sa, 'Dileep', 'Manager', '{}', null); out := out || ' SA self demote ALLOWED(bad)'; exception when others then out := out || ' SA self demote refused'; end;
  begin perform admin_set_user_active(id_sa, false); out := out || ' SA self deactivate ALLOWED(bad)'; exception when others then out := out || ' SA self deactivate refused'; end;
  -- new module registered: default deny
  perform admin_sync_modules('[{"key":"test_mod","name":"Test module","category":"Test","actions":["view","approve"]}]');
  -- role duplicate + new schedule-only role
  j := admin_duplicate_role('Coordinator', 'Coordinator Copy'); out := out || ' dup=' || (j->>'key');
  j := admin_save_role(null, 'Sent Only', 'test', 'all', '{"schedule_sent":["edit"],"sessions":["view"]}'); out := out || ' new=' || (j->>'key');
  perform admin_update_user(id_co2, 'Jelin', 'SentOnly', '{}', 'Ops');
  reset role; insert into app_sessions(user_ref) values (id_co2) returning token into t_co2; set local role authenticated;
  begin perform admin_delete_role('SentOnly'); out := out || ' delete used role ALLOWED(bad)'; exception when others then out := out || ' delete used role refused'; end;
  begin perform admin_delete_role('SuperAdmin'); out := out || ' delete SA role ALLOWED(bad)'; exception when others then out := out || ' delete SA role refused'; end;
  select count(*) into n from access_audit_log; out := out || ' audit=' || n;
  begin update access_audit_log set summary = 'x'; out := out || ' audit edit ALLOWED(bad)'; exception when others then out := out || ' audit edit refused'; end;
  select count(*) into n from activity_log; out := out || ' SA activity>0=' || (n > 0);
  out := out || ' SA test_mod=' || app_has_perm('test_mod','approve');
  reset role;

  -- coordinator after overrides
  perform set_config('request.headers', json_build_object('x-app-token', t_co)::text, true); set local role authenticated;
  update live_sessions set remarks = 'x' where id = sid; get diagnostics n = row_count; out := out || ' |12 CO restricted edit rows=' || n;
  out := out || ' create_batch=' || app_has_perm('batches','create') || ' test_mod=' || app_has_perm('test_mod','view');
  begin insert into batches(batch_name, course_name, stream_name, start_date) values ('TEST_RBAC','MRCPCH','FOP & TAS', current_date) returning id into newb;
  exception when others then e := sqlerrm; end;
  out := out || ' insert batch err=' || coalesce(e, 'none');
  reset role;

  -- sent-only user: can change sent status, not the time
  perform set_config('request.headers', json_build_object('x-app-token', t_co2)::text, true); set local role authenticated;
  update live_sessions set start_time = start_time + interval '1 hour', sched_status = 'Not sent' where id = sid; get diagnostics n = row_count;
  reset role; select sched_status, start_time into v, tm from live_sessions where id = sid;
  out := out || ' |13 SentOnly rows=' || n || ' status=' || v || ' start=' || tm;

  raise exception 'RESULTS:%', out;
end $T$;
