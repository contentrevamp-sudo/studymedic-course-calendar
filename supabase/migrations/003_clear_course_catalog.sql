-- 2 Dec 2026: the ops team asked to start the course/stream and duration lists from empty
-- and add their own entries from the Create Batch form. (No batches existed at this point.)
delete from public.course_streams;
delete from public.batch_durations;
