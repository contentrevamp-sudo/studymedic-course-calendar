-- 022: new Batch ID format SM-[COURSE]-[STREAM]-[YYMM]-[SEQ] (16 Dec 2026)
--   e.g. SM-MRCOG-P3-2611-01 = MRCOG Part 3, exam/intake month Nov 2026, batch 1 of that course/stream/month.
--   * Short codes live on the course/stream list (course_streams.course_code / stream_code), editable in "Edit the lists".
--   * YYMM = the batch's exam / intake month (falls back to the start date, then today).
--   * The ID is set once when the batch is created and stays fixed; a Super Admin can regenerate it.
--   * Old IDs (SM-B-…) are kept in batches.legacy_code so they stay searchable.

alter table course_streams add column if not exists course_code text;
alter table course_streams add column if not exists stream_code text;
alter table batches add column if not exists legacy_code text;

-- Short code from a name: letters and digits only, upper case.
create or replace function public.code_part(p text, p_max int default 10)
returns text language sql immutable as $$
  select nullif(left(upper(regexp_replace(coalesce(p, ''), '[^A-Za-z0-9]', '', 'g')), p_max), '');
$$;

-- Suggested stream code: "PART-2A" → P2A, "PRIMARY" → PRI, "MRCS PART-B GENERAL SURGERY" → PB, "PAPER-A" → PA.
create or replace function public.suggest_stream_code(p_course text, p_stream text)
returns text language plpgsql immutable as $$
declare s text := upper(coalesce(p_stream, '')); m text[];
begin
  s := trim(regexp_replace(s, '^' || upper(coalesce(p_course, '')) || '\s+', ''));   -- "MRCS PART-A" → "PART-A"
  m := regexp_match(s, '(PART|PAPER)[\s-]*([0-9]+[A-Z]?|[A-Z])\M');
  if m is not null then
    return left(m[1], 1) || m[2]
      || case when s ~ '\mOSCE\M' then 'OSCE' when s ~ '\mWRITTEN\M' then 'W' else '' end;
  end if;
  if s = 'PRIMARY' then return 'PRI'; end if;
  if s ~ 'REPRODUCTIVE MEDICINE' then return 'RM'; end if;
  if s ~ '&' or s ~ '\s' then   -- initials of each word: "FOP & TAS" → FOPTAS, "ABDOMINAL & PELVIC" → AP, "CAT MCQ" → CAT…
    return coalesce(public.code_part(regexp_replace(s, '\s*&\s*', '', 'g'), 6), 'GEN');
  end if;
  return coalesce(public.code_part(s, 6), 'GEN');
end;
$$;

-- Fill codes for the current list.
update course_streams set course_code = case course
    when 'Ultrasound' then 'US' when 'Diploma' then 'DIP' when 'Fellowship' then 'FEL'
    else public.code_part(course, 10) end
  where course_code is null;
update course_streams set stream_code = case
    when course = 'MRCS' and stream = 'MRCS PART-B GENERAL SURGERY' then 'PB'
    when course = 'MRCPI' and stream = 'OBG PART-2 WRITTEN' then 'P2W'
    when course = 'MRCPI' and stream = 'OBG PART-2 OSCE' then 'P2OSCE'
    when course = 'FCPS' and stream = 'OBG WRITTEN' then 'OBGW'
    when course = 'AMC' and stream = 'CAT MCQ' then 'CAT'
    when course = 'Ultrasound' and stream = 'Abdominal & Pelvic' then 'ABP'
    when course = 'Fellowship' then 'RM'
    else public.suggest_stream_code(course, stream) end
  where stream_code is null;

-- New list entries get codes automatically (same course code as the course's other streams).
create or replace function public.catalog_before_insert()
returns trigger language plpgsql security definer set search_path to 'public' as $function$
begin
  new.created_by := (public.app_current_user()).user_id;
  new.course_code := upper(nullif(trim(coalesce(new.course_code, '')), ''));
  new.stream_code := upper(nullif(trim(coalesce(new.stream_code, '')), ''));
  if new.course_code is null then
    select course_code into new.course_code from course_streams where course = new.course and course_code is not null limit 1;
    new.course_code := coalesce(new.course_code, public.code_part(new.course, 10), 'GEN');
  end if;
  new.stream_code := coalesce(new.stream_code, public.suggest_stream_code(new.course, new.stream));
  return new;
end;
$function$;

-- Change the short codes (course code applies to all of the course's streams). Existing Batch IDs don't change.
create or replace function public.catalog_set_codes(p_course text, p_stream text, p_course_code text, p_stream_code text)
returns json language plpgsql security definer set search_path to 'public' as $$
declare cc text := upper(trim(coalesce(p_course_code, ''))); sc text := upper(trim(coalesce(p_stream_code, '')));
begin
  if not public.app_has_perm('catalog', 'edit') then raise exception 'You do not have permission to change list codes.'; end if;
  if cc !~ '^[A-Z0-9]{1,10}$' then raise exception 'The course code must be 1–10 letters or digits (e.g. MRCOG).'; end if;
  if p_stream is not null and sc !~ '^[A-Z0-9]{1,8}$' then raise exception 'The stream code must be 1–8 letters or digits (e.g. P3).'; end if;
  if not exists (select 1 from course_streams where course = p_course) then raise exception 'Course "%" is not in the list.', p_course; end if;
  if p_stream is not null and exists (select 1 from course_streams where course = p_course and stream <> p_stream and stream_code = sc) then
    raise exception 'Another stream of % already uses the code %.', p_course, sc;
  end if;
  update course_streams set course_code = cc where course = p_course;
  if p_stream is not null then update course_streams set stream_code = sc where course = p_course and stream = p_stream; end if;
  perform log_activity('Updated', 'Course list', p_course || coalesce(' :: ' || p_stream, ''), null,
    format('Batch ID codes for %s%s set to %s%s', p_course, coalesce(' / ' || p_stream, ''), cc, coalesce('-' || nullif(sc, ''), '')), null);
  return json_build_object('ok', true, 'course_code', cc, 'stream_code', sc);
end;
$$;

-- "SM-MRCOG-P3-2611": the ID without its sequence number.
create or replace function public.batch_code_prefix(p_course text, p_stream text, p_month text, p_year text, p_start date)
returns text language plpgsql stable security definer set search_path to 'public' as $$
declare cc text; sc text; mi int; y int; d date;
begin
  select course_code, stream_code into cc, sc from course_streams where course = p_course and stream = p_stream;
  if cc is null then select course_code into cc from course_streams where course = p_course and course_code is not null limit 1; end if;
  cc := coalesce(cc, public.code_part(p_course, 10), 'GEN');
  sc := coalesce(sc, public.suggest_stream_code(p_course, p_stream));
  mi := array_position(array['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'], upper(left(trim(coalesce(p_month, '')), 3)));
  if mi is null and trim(coalesce(p_month, '')) ~ '^\d{1,2}$' and p_month::int between 1 and 12 then mi := p_month::int; end if;
  y := case when trim(coalesce(p_year, '')) ~ '^\d{4}$' then p_year::int when trim(coalesce(p_year, '')) ~ '^\d{2}$' then 2000 + p_year::int end;
  if mi is null or y is null then
    d := coalesce(p_start, current_date);
    mi := coalesce(mi, extract(month from d)::int); y := coalesce(y, extract(year from d)::int);
  end if;
  return 'SM-' || cc || '-' || sc || '-' || lpad((y % 100)::text, 2, '0') || lpad(mi::text, 2, '0');
end;
$$;

-- Next free ID for those details: highest number used under that prefix + 1 (01, 02 …).
create or replace function public.next_batch_code(p_course text, p_stream text, p_month text, p_year text, p_start date default null, p_exclude uuid default null)
returns text language plpgsql stable security definer set search_path to 'public' as $$
declare pre text := public.batch_code_prefix(p_course, p_stream, p_month, p_year, p_start); n int;
begin
  select coalesce(max(substring(batch_code from length(pre) + 2)::int), 0) + 1 into n
    from batches where batch_code like pre || '-%' and substring(batch_code from length(pre) + 2) ~ '^\d+$'
     and (p_exclude is null or id <> p_exclude);
  return pre || '-' || lpad(n::text, 2, '0');
end;
$$;
grant execute on function public.next_batch_code(text, text, text, text, date, uuid) to anon, authenticated;
grant execute on function public.catalog_set_codes(text, text, text, text) to anon, authenticated;

-- New batches: the database assigns the ID.
alter table batches alter column batch_code drop default;
create or replace function public.batches_before_insert()
returns trigger language plpgsql security definer set search_path to 'public' as $function$
begin
  new.coordinator_id := (public.app_current_user()).user_id;
  if new.team_lead_id is null then
    select so.team_lead_id into new.team_lead_id
    from stream_owners so
    where so.course = new.course_name and so.stream = new.stream_name and so.team_lead_id is not null;
  end if;
  if new.team_lead_id is null then
    select a.user_id into new.team_lead_id
    from app_users a
    where a.role = 'TeamLead' and a.is_active and new.course_name = any(a.assigned_courses)
    order by a.created_at limit 1;
  end if;
  -- One at a time per prefix, so two batches created together don't get the same number.
  perform pg_advisory_xact_lock(hashtext('batch_code:' || public.batch_code_prefix(new.course_name, new.stream_name, new.intake_month, new.intake_year, new.start_date)));
  new.batch_code := public.next_batch_code(new.course_name, new.stream_name, new.intake_month, new.intake_year, new.start_date);
  new.legacy_code := null;
  return new;
end;
$function$;

-- The ID stays fixed on edits, except through admin_regenerate_batch_code.
create or replace function public.batches_before_update()
returns trigger language plpgsql security definer set search_path to 'public' as $function$
begin
  new.id := old.id; new.created_at := old.created_at;
  if coalesce(current_setting('app.batch_code_change', true), '') <> 'on' then
    new.batch_code := old.batch_code; new.legacy_code := old.legacy_code;
  end if;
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

-- Super Admin: give a batch a fresh ID from its current details (e.g. after its course or month was corrected).
create or replace function public.admin_regenerate_batch_code(p_batch uuid)
returns text language plpgsql security definer set search_path to 'public' as $$
declare b batches; code text;
begin
  if public.app_user_id() is not null and not public.app_is_admin() then raise exception 'Only a Super Admin can change a Batch ID.'; end if;
  select * into b from batches where id = p_batch for update;
  if not found then raise exception 'Batch not found.'; end if;
  perform pg_advisory_xact_lock(hashtext('batch_code:' || public.batch_code_prefix(b.course_name, b.stream_name, b.intake_month, b.intake_year, b.start_date)));
  if left(b.batch_code, length(public.batch_code_prefix(b.course_name, b.stream_name, b.intake_month, b.intake_year, b.start_date)) + 1)
     = public.batch_code_prefix(b.course_name, b.stream_name, b.intake_month, b.intake_year, b.start_date) || '-' then
    return b.batch_code;   -- already matches its details
  end if;
  code := public.next_batch_code(b.course_name, b.stream_name, b.intake_month, b.intake_year, b.start_date, b.id);
  perform set_config('app.batch_code_change', 'on', true);
  update batches set batch_code = code, legacy_code = coalesce(legacy_code, case when batch_code like 'SM-B-%' then batch_code end) where id = p_batch;
  perform set_config('app.batch_code_change', '', true);
  return code;
end;
$$;
grant execute on function public.admin_regenerate_batch_code(uuid) to anon, authenticated;

-- Rename the existing batches, oldest start first, so the earlier batch of a month is 01.
do $$
declare r record;
begin
  for r in select id from batches where batch_code like 'SM-B-%' order by start_date nulls last, created_at loop
    perform public.admin_regenerate_batch_code(r.id);
  end loop;
end $$;
