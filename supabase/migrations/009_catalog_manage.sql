-- Rename and delete courses, streams and durations in the Create New Batch lists.
-- Only SuperAdmins and Team Leads. Everyone signed in can still add entries.
--
-- Rename carries the new name through everything that uses the old one, so matching keeps working:
--   batches (course / stream / duration, plus batch names built by the app if asked),
--   stream owners, stream-level key dates (batch key dates follow their batch), and mentor rows
--   spelled exactly the same. Renaming onto a name that already exists merges the two.
-- Delete is refused while any batch still uses the entry.

-- Batch names built by the app look like Course_Stream-With-Hyphens_Duration_[Tag_]MonthYear.
create or replace function public.hyph(t text) returns text language sql immutable
as $$ select regexp_replace(coalesce(t, ''), '\s+', '-', 'g') $$;

create or replace function public.catalog_rename(p_kind text, p_course text, p_old text, p_new text, p_rename_batch_names boolean default true)
returns json language plpgsql security definer set search_path = public
as $$
declare
  newv text := regexp_replace(trim(coalesce(p_new, '')), '\s+', ' ', 'g');
  n_batches int := 0; n_names int := 0; n_mentors int := 0; n_skipped int := 0; n_owners int := 0; n_kd int := 0;
  merged boolean := false;
begin
  if not public.app_can_manage() then raise exception 'Only SuperAdmins and Team Leads can rename list entries.'; end if;
  if p_kind = 'duration' then newv := regexp_replace(newv, '\s+', '', 'g'); end if;
  if newv = '' then raise exception 'Please type the new name.'; end if;
  if newv = p_old then raise exception 'The new name is the same as the old one.'; end if;
  if newv like '%::%' then raise exception 'Names can''t contain "::".'; end if;

  if p_kind = 'course' then
    if length(newv) > 80 then raise exception 'Course names can be at most 80 characters.'; end if;
    if not exists (select 1 from course_streams where course = p_old) then raise exception 'Course "%" is not in the list.', p_old; end if;
    merged := exists (select 1 from course_streams where course = newv);
    delete from course_streams o where o.course = p_old and exists (select 1 from course_streams n where n.course = newv and n.stream = o.stream);
    update course_streams set course = newv where course = p_old;

    if p_rename_batch_names then
      update batches set batch_name = newv || substr(batch_name, length(p_old) + 1)
       where course_name = p_old and left(batch_name, length(p_old) + 1) = p_old || '_';
      get diagnostics n_names = row_count;
    end if;
    update batches set course_name = newv where course_name = p_old;
    get diagnostics n_batches = row_count;

    delete from stream_owners o where o.course = p_old and exists (select 1 from stream_owners n where n.course = newv and n.stream = o.stream);
    update stream_owners set course = newv where course = p_old;
    get diagnostics n_owners = row_count;
    update stream_key_dates set course = newv where batch_id is null and course = p_old;
    get diagnostics n_kd = row_count;

    select count(*) into n_skipped from mentors m where m.courses[1] = p_old
      and exists (select 1 from mentors x where x.mentor_code = m.mentor_code and x.courses[2] = newv || ' :: ' || split_part(m.courses[2], ' :: ', 2));
    update mentors m set courses = array[newv, newv || ' :: ' || split_part(m.courses[2], ' :: ', 2)]
     where m.courses[1] = p_old
       and not exists (select 1 from mentors x where x.mentor_code = m.mentor_code and x.courses[2] = newv || ' :: ' || split_part(m.courses[2], ' :: ', 2));
    get diagnostics n_mentors = row_count;

  elsif p_kind = 'stream' then
    if length(newv) > 120 then raise exception 'Stream names can be at most 120 characters.'; end if;
    if not exists (select 1 from course_streams where course = p_course and stream = p_old) then raise exception 'Stream "%" is not in the list for %.', p_old, p_course; end if;
    merged := exists (select 1 from course_streams where course = p_course and stream = newv);
    if merged then delete from course_streams where course = p_course and stream = p_old;
    else update course_streams set stream = newv where course = p_course and stream = p_old; end if;

    if p_rename_batch_names then
      update batches set batch_name = p_course || '_' || hyph(newv) || '_' || substr(batch_name, length(p_course || '_' || hyph(p_old) || '_') + 1)
       where course_name = p_course and stream_name = p_old
         and left(batch_name, length(p_course || '_' || hyph(p_old) || '_')) = p_course || '_' || hyph(p_old) || '_';
      get diagnostics n_names = row_count;
    end if;
    update batches set stream_name = newv where course_name = p_course and stream_name = p_old;
    get diagnostics n_batches = row_count;

    if exists (select 1 from stream_owners where course = p_course and stream = newv) then
      delete from stream_owners where course = p_course and stream = p_old;
    else
      update stream_owners set stream = newv where course = p_course and stream = p_old;
      get diagnostics n_owners = row_count;
    end if;
    update stream_key_dates set stream = newv where batch_id is null and course = p_course and stream = p_old;
    get diagnostics n_kd = row_count;

    select count(*) into n_skipped from mentors m where m.courses[2] = p_course || ' :: ' || p_old
      and exists (select 1 from mentors x where x.mentor_code = m.mentor_code and x.courses[2] = p_course || ' :: ' || newv);
    update mentors m set courses = array[p_course, p_course || ' :: ' || newv]
     where m.courses[2] = p_course || ' :: ' || p_old
       and not exists (select 1 from mentors x where x.mentor_code = m.mentor_code and x.courses[2] = p_course || ' :: ' || newv);
    get diagnostics n_mentors = row_count;

  elsif p_kind = 'duration' then
    if length(newv) > 40 then raise exception 'Durations can be at most 40 characters.'; end if;
    if not exists (select 1 from batch_durations where label = p_old) then raise exception 'Duration "%" is not in the list.', p_old; end if;
    merged := exists (select 1 from batch_durations where label = newv);
    if merged then delete from batch_durations where label = p_old;
    else update batch_durations set label = newv where label = p_old; end if;

    if p_rename_batch_names then
      update batches set batch_name = course_name || '_' || hyph(stream_name) || '_' || newv || '_'
                                      || substr(batch_name, length(course_name || '_' || hyph(stream_name) || '_' || p_old || '_') + 1)
       where duration = p_old
         and left(batch_name, length(course_name || '_' || hyph(stream_name) || '_' || p_old || '_')) = course_name || '_' || hyph(stream_name) || '_' || p_old || '_';
      get diagnostics n_names = row_count;
    end if;
    update batches set duration = newv where duration = p_old;
    get diagnostics n_batches = row_count;
  else
    raise exception 'Unknown list.';
  end if;

  perform log_activity('Updated', case when p_kind = 'duration' then 'Duration list' else 'Course list' end,
    coalesce(p_course || ' :: ', '') || newv, null,
    format('Renamed %s "%s" → "%s"%s%s: %s batch%s, %s batch name%s, %s mentor row%s updated%s',
      p_kind, p_old, newv, case when p_kind = 'stream' then ' in ' || p_course else '' end,
      case when merged then ' (merged with the existing entry)' else '' end,
      n_batches, case when n_batches = 1 then '' else 'es' end, n_names, case when n_names = 1 then '' else 's' end,
      n_mentors, case when n_mentors = 1 then '' else 's' end,
      case when n_skipped > 0 then format(', %s mentor row%s left as they were (already had the new name)', n_skipped, case when n_skipped = 1 then '' else 's' end) else '' end),
    null);

  return json_build_object('ok', true, 'new', newv, 'merged', merged, 'batches', n_batches, 'batch_names', n_names,
                           'mentors', n_mentors, 'mentors_skipped', n_skipped, 'owners', n_owners, 'key_dates', n_kd);
end;
$$;

create or replace function public.catalog_delete(p_kind text, p_course text, p_value text)
returns json language plpgsql security definer set search_path = public
as $$
declare n int; d int := 0;
begin
  if not public.app_can_manage() then raise exception 'Only SuperAdmins and Team Leads can delete list entries.'; end if;
  if p_kind = 'course' then
    select count(*) into n from batches where course_name = p_value;
    if n > 0 then raise exception 'Can''t delete course "%": % batch% still use it. Rename it instead, or change those batches first.', p_value, n, case when n = 1 then '' else 'es' end; end if;
    delete from course_streams where course = p_value; get diagnostics d = row_count;
    delete from stream_owners where course = p_value;
  elsif p_kind = 'stream' then
    select count(*) into n from batches where course_name = p_course and stream_name = p_value;
    if n > 0 then raise exception 'Can''t delete stream "%": % batch% still use it. Rename it instead, or change those batches first.', p_value, n, case when n = 1 then '' else 'es' end; end if;
    delete from course_streams where course = p_course and stream = p_value; get diagnostics d = row_count;
    delete from stream_owners where course = p_course and stream = p_value;
  elsif p_kind = 'duration' then
    select count(*) into n from batches where duration = p_value;
    if n > 0 then raise exception 'Can''t delete duration "%": % batch% still use it. Rename it instead, or change those batches first.', p_value, n, case when n = 1 then '' else 'es' end; end if;
    delete from batch_durations where label = p_value; get diagnostics d = row_count;
  else
    raise exception 'Unknown list.';
  end if;
  if d = 0 then raise exception 'That entry is no longer in the list.'; end if;
  return json_build_object('ok', true, 'deleted', d);
end;
$$;

revoke execute on function public.catalog_rename(text, text, text, text, boolean) from public;
revoke execute on function public.catalog_delete(text, text, text) from public;
grant execute on function public.catalog_rename(text, text, text, text, boolean) to anon, authenticated;
grant execute on function public.catalog_delete(text, text, text) to anon, authenticated;
