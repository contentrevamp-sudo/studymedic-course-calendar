-- Editable course/stream and duration lists (used by the "Create New Batch" form).
-- Any signed-in user can add entries; only a SuperAdmin can remove them.

create table if not exists public.course_streams (
  id         uuid primary key default gen_random_uuid(),
  course     text not null check (length(trim(course)) between 1 and 80),
  stream     text not null check (length(trim(stream)) between 1 and 120),
  sort_order int  not null default 999999,
  created_by text,
  created_at timestamptz not null default now(),
  unique (course, stream)
);

create table if not exists public.batch_durations (
  id         uuid primary key default gen_random_uuid(),
  label      text not null unique check (length(trim(label)) between 1 and 40),
  sort_order int  not null default 999999,
  created_by text,
  created_at timestamptz not null default now()
);

-- Record who added each entry.
create or replace function public.catalog_before_insert()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  new.created_by := (public.app_current_user()).user_id;
  return new;
end;
$$;
drop trigger if exists trg_course_streams_bi on public.course_streams;
create trigger trg_course_streams_bi before insert on public.course_streams
for each row execute function public.catalog_before_insert();
drop trigger if exists trg_batch_durations_bi on public.batch_durations;
create trigger trg_batch_durations_bi before insert on public.batch_durations
for each row execute function public.catalog_before_insert();
revoke execute on function public.catalog_before_insert() from public, anon, authenticated;

alter table public.course_streams  enable row level security;
alter table public.batch_durations enable row level security;

create policy course_streams_read   on public.course_streams for select using (public.app_is_signed_in());
create policy course_streams_insert on public.course_streams for insert with check (public.app_is_signed_in());
create policy course_streams_delete on public.course_streams for delete using (public.app_is_admin());

create policy batch_durations_read   on public.batch_durations for select using (public.app_is_signed_in());
create policy batch_durations_insert on public.batch_durations for insert with check (public.app_is_signed_in());
create policy batch_durations_delete on public.batch_durations for delete using (public.app_is_admin());

-- Starting lists (the same lists that were built into the page before).
insert into public.course_streams (course, stream, sort_order) values
('MRCOG','MRCOG',0),
('MRCOG','MRCOG PART-1',1),
('MRCOG','MRCOG PART-2',2),
('MRCOG','MRCOG PART-3',3),
('MRCEM','MRCEM',100),
('MRCEM','MRCEM INTERMEDIATE SBA',101),
('MRCEM','MRCEM OSCE',102),
('MRCEM','MRCEM PRIMARY',103),
('MRCP','MRCP',200),
('MRCP','MRCP PACES',201),
('MRCP','MRCP PART-1',202),
('MRCP','MRCP PART-2',203),
('MRCPCH','MRCPCH',300),
('MRCPCH','MRCPCH AKP',301),
('MRCPCH','MRCPCH CLINICAL',302),
('MRCPCH','MRCPCH FOP & TAS',303),
('MRCPI','MRCPI',400),
('MRCPI','MRCPI OBG PART-2 OSCE',401),
('MRCPI','MRCPI OBG PART-2 WRITTEN',402),
('MRCS','MRCS',500),
('MRCS','MRCS PART-A',501),
('MRCS','MRCS PART-B ENT',502),
('MRCS','MRCS PART-B GENERAL SURGERY',503),
('MRCS','MRCS PART-B OPHTHAL',504),
('FCPS','FCPS IMM OBG',600),
('FCPS','FCPS IMM OBG TOACS',601),
('FCPS','FCPS IMM SURGERY',602),
('FCPS','FCPS OBG PART-2 EXTENDED TOACS',603),
('FCPS','FCPS OBG PART-2 WRITTEN',604),
('FCPS','FCPS PART-1',605),
('FRCR','FRCR',700),
('FRCR','FRCR PART-1',701),
('FRCR','FRCR PART-2A',702),
('FRCR','FRCR PART-2B',703),
('FRCS','FRCS SECTION 1-GENERAL SURGERY',800),
('FRCS','FRCS SECTION 2-GENERAL SURGERY',801),
('FMGE','FMGE',900),
('PLAB','PLAB',1000),
('PLAB','PLAB PART-1',1001),
('PLAB','PLAB PART-2',1002),
('USMLE','USMLE',1100),
('USMLE','USMLE STEP-1',1101),
('USMLE','USMLE STEP-2 CK',1102),
('USMLE','USMLE STEP-3',1103),
('EBCOG','EBCOG',1200),
('EBCOG','EFOG-EBCOG PART-1',1201),
('EBCOG','EFOG-EBCOG PART-2 OSCE',1202),
('AMC','AMC CAT MCQ',1300),
('AMC','AMC CLINICAL',1301),
('MRCPSYCH','MRCPSYCH',1400),
('MRCPSYCH','MRCPSYCH CASC',1401),
('MRCPSYCH','MRCPSYCH PAPER-A',1402),
('MRCPSYCH','MRCPSYCH PAPER-B',1403),
('REPRO','REPRODUCTIVE MEDICINE',1500),
('Ultrasound','Abdominal & Pelvic',1600),
('Ultrasound','OBG',1601),
('Ultrasound','Ultrasound',1602),
('Fellowship','EMERGENCY MEDICINE',1700),
('Fellowship','OBG',1701),
('Fellowship','OBSTETRICS & GYNECOLOGY',1702),
('Fellowship','ORTHOPEDICS',1703),
('Fellowship','PAEDIATRICS',1704),
('Fellowship','RADIOLOGY',1705),
('Fellowship','REPRODUCTIVE MEDICINE',1706),
('Fellowship','SURGERY',1707),
('Bachelor of Physiotherapy','Bachelor of Physiotherapy',1800),
('CPD','CPD',1900),
('Diploma','REPRODUCTIVE MEDICINE',2000),
('EDAIC','EDAIC PART 1',2100),
('FRCPath','FRCPath Part-1',2200),
('Fellowship in Reproductive Medicine','Fellowship in Reproductive Medicine',2300),
('HRO','HRO',2400),
('IBCLC','IBCLC',2500),
('IELTS','IELTS - Banglore',2600),
('IELTS','Mentor – IELTS (Mysore)',2601),
('MBBS','MBBS',2700),
('MRE','MRE',2800),
('MSRA','MSRA',2900),
('NEET PG','NEET PG',3000),
('NEET SS','NEET SS',3100),
('Nurses Training','Nurses Training',3200),
('OBG','MS/MD/DNB/OBG',3300),
('OET','OET',3400),
('Vaginal','Vaginal',3500)
on conflict do nothing;
insert into public.batch_durations (label, sort_order) values ('4M',0),('3M',1),('5M',2),('6M',3),('LongTerm',4),('6Weeks',5),('5Days',6),('3Days',7) on conflict do nothing;
