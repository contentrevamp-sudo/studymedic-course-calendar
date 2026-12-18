-- 029: Subscriptions & Renewals (MIS & Budget) — 18 Dec 2026
--   ai_subscriptions          one row per subscription account
--   ai_subscription_invoices  monthly invoices (ledger)
--   ai_subscription_secrets   account passwords, encrypted with a key kept in Supabase Vault.
--                             No one reads this table directly: sub_reveal_password() decrypts for
--                             people with "Subscription credentials → View", and every reveal is logged.
-- Permissions (default deny, Super Admin always):
--   subscriptions            view / create / edit / delete / export
--   subscription_credentials view (see / copy passwords) / edit (set or change passwords)

create table if not exists ai_subscriptions (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  platform text not null,
  plan_type text not null default 'Pro Model',
  owner text not null,
  department text not null default 'Operations',
  email text,
  shared_with text[] not null default '{}',
  status text not null default 'Active' check (status in ('Active', 'Discontinued')),
  card_type text not null default 'Not Specified',
  card_last4 text,                 -- card network and last 4 digits only, e.g. Visa-2001 (never the full number)
  last_invoice date,               -- billing month (1st of the month) of the latest invoice
  next_renewal date,
  discontinued_month date,         -- 1st of the month it was cut (null = unknown / still active)
  notes text,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists ai_subscription_invoices (
  id uuid primary key default gen_random_uuid(),
  subscription_id uuid not null references ai_subscriptions(id) on delete cascade,
  billing_month date not null,     -- 1st of the month
  invoice_number text not null,
  invoice_date date not null,
  amount_usd numeric(12,2) not null default 0 check (amount_usd >= 0),
  amount_inr numeric(12,2) not null default 0 check (amount_inr >= 0),
  card_used text,
  payment_status text not null default 'Paid' check (payment_status in ('Paid', 'Pending', 'Failed')),
  created_by text,
  created_at timestamptz not null default now()
);
create index if not exists ai_sub_inv_sub_idx on ai_subscription_invoices (subscription_id, billing_month desc);

create table if not exists ai_subscription_secrets (
  subscription_id uuid primary key references ai_subscriptions(id) on delete cascade,
  password_encrypted bytea not null,
  updated_by text,
  updated_at timestamptz not null default now()
);

-- Encryption key, kept in Supabase Vault (created once).
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'subscription_vault_key') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'subscription_vault_key', 'Key for ai_subscription_secrets passwords');
  end if;
end $$;

create or replace function public.sub_vault_key()
returns text language sql stable security definer set search_path to 'public' as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'subscription_vault_key' limit 1;
$$;
revoke execute on function public.sub_vault_key() from public, anon, authenticated;

-- Row-level security
alter table ai_subscriptions enable row level security;
alter table ai_subscription_invoices enable row level security;
alter table ai_subscription_secrets enable row level security;   -- no policies: only the functions below touch it

drop policy if exists ai_subs_read on ai_subscriptions;
drop policy if exists ai_subs_insert on ai_subscriptions;
drop policy if exists ai_subs_update on ai_subscriptions;
drop policy if exists ai_subs_delete on ai_subscriptions;
create policy ai_subs_read on ai_subscriptions for select using (public.app_has_perm('subscriptions', 'view'));
create policy ai_subs_insert on ai_subscriptions for insert with check (public.app_has_perm('subscriptions', 'create'));
create policy ai_subs_update on ai_subscriptions for update using (public.app_has_perm('subscriptions', 'edit')) with check (public.app_has_perm('subscriptions', 'edit'));
create policy ai_subs_delete on ai_subscriptions for delete using (public.app_has_perm('subscriptions', 'delete'));

drop policy if exists ai_inv_read on ai_subscription_invoices;
drop policy if exists ai_inv_insert on ai_subscription_invoices;
drop policy if exists ai_inv_update on ai_subscription_invoices;
drop policy if exists ai_inv_delete on ai_subscription_invoices;
create policy ai_inv_read on ai_subscription_invoices for select using (public.app_has_perm('subscriptions', 'view'));
create policy ai_inv_insert on ai_subscription_invoices for insert with check (public.app_has_perm('subscriptions', 'edit'));
create policy ai_inv_update on ai_subscription_invoices for update using (public.app_has_perm('subscriptions', 'edit')) with check (public.app_has_perm('subscriptions', 'edit'));
create policy ai_inv_delete on ai_subscription_invoices for delete using (public.app_has_perm('subscriptions', 'delete'));

grant select, insert, update, delete on ai_subscriptions, ai_subscription_invoices to anon, authenticated;
revoke all on ai_subscription_secrets from anon, authenticated;

-- Tidy + stamp rows; keep the card label free of full card numbers.
create or replace function public.ai_subs_before_write()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  new.name := nullif(trim(new.name), ''); new.owner := nullif(trim(new.owner), '');
  if new.name is null then raise exception 'Please give the subscription a name.'; end if;
  if new.owner is null then raise exception 'Please give the primary owner.'; end if;
  new.platform := coalesce(nullif(trim(new.platform), ''), 'Other');
  new.plan_type := coalesce(nullif(trim(new.plan_type), ''), 'Pro Model');
  new.department := coalesce(nullif(trim(new.department), ''), 'Operations');
  new.email := nullif(trim(coalesce(new.email, '')), '');
  new.card_last4 := nullif(trim(coalesce(new.card_last4, '')), '');
  if new.card_last4 ~ '\d{7,}' then raise exception 'Only the card network and last 4 digits can be saved (e.g. Visa-2001), never the full card number.'; end if;
  new.shared_with := coalesce((select array_agg(distinct trim(x)) from unnest(new.shared_with) x where trim(x) <> ''), '{}');
  if new.status = 'Active' then new.discontinued_month := null; end if;
  if new.discontinued_month is not null then new.discontinued_month := date_trunc('month', new.discontinued_month)::date; end if;
  if tg_op = 'INSERT' then new.created_by := coalesce(new.created_by, public.app_user_id()); new.created_at := now(); end if;
  new.updated_at := now();
  return new;
end;
$$;
drop trigger if exists trg_ai_subs_before_write on ai_subscriptions;
create trigger trg_ai_subs_before_write before insert or update on ai_subscriptions
  for each row execute function public.ai_subs_before_write();

create or replace function public.ai_inv_before_write()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  new.billing_month := date_trunc('month', new.billing_month)::date;
  new.invoice_number := nullif(trim(new.invoice_number), '');
  if new.invoice_number is null then raise exception 'Please give the invoice number.'; end if;
  new.card_used := nullif(trim(coalesce(new.card_used, '')), '');
  if new.card_used ~ '\d{7,}' then raise exception 'Only the card network and last 4 digits can be saved (e.g. Visa-2001), never the full card number.'; end if;
  if tg_op = 'INSERT' then new.created_by := coalesce(new.created_by, public.app_user_id()); end if;
  return new;
end;
$$;
drop trigger if exists trg_ai_inv_before_write on ai_subscription_invoices;
create trigger trg_ai_inv_before_write before insert or update on ai_subscription_invoices
  for each row execute function public.ai_inv_before_write();

-- After an invoice: the subscription's "last invoice" month and card follow the latest invoice.
create or replace function public.ai_inv_after_write()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare sid uuid := coalesce(new.subscription_id, old.subscription_id); last record;
begin
  select billing_month, card_used into last from ai_subscription_invoices where subscription_id = sid order by billing_month desc, invoice_date desc limit 1;
  update ai_subscriptions set last_invoice = last.billing_month,
      card_last4 = coalesce(case when tg_op = 'INSERT' then new.card_used end, card_last4)
    where id = sid;
  return null;
end;
$$;
drop trigger if exists trg_ai_inv_after_write on ai_subscription_invoices;
create trigger trg_ai_inv_after_write after insert or update or delete on ai_subscription_invoices
  for each row execute function public.ai_inv_after_write();

-- Activity Log
create or replace function public.trg_log_ai_subs()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  if tg_op = 'INSERT' then
    perform log_activity('Created', 'Subscription', new.id::text, null, format('Added subscription %s (%s, %s)', new.name, new.platform, new.status), null);
  elsif tg_op = 'UPDATE' then
    perform log_activity('Updated', 'Subscription', new.id::text, null,
      format('Updated subscription %s%s', new.name, case when new.status is distinct from old.status then format(': %s → %s', old.status, new.status) else '' end), null);
  else
    perform log_activity('Deleted', 'Subscription', old.id::text, null, format('Deleted subscription %s', old.name), null);
  end if;
  return coalesce(new, old);
end;
$$;
drop trigger if exists trg_activity_ai_subs on ai_subscriptions;
create trigger trg_activity_ai_subs after insert or update or delete on ai_subscriptions
  for each row execute function public.trg_log_ai_subs();

create or replace function public.trg_log_ai_inv()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare nm text;
begin
  select name into nm from ai_subscriptions where id = coalesce(new.subscription_id, old.subscription_id);
  if tg_op = 'INSERT' then
    perform log_activity('Created', 'Subscription invoice', new.id::text, null,
      format('Invoice %s for %s, %s: $%s / ₹%s (%s)', new.invoice_number, nm, to_char(new.billing_month, 'Mon-YYYY'), new.amount_usd, new.amount_inr, new.payment_status), null);
  elsif tg_op = 'DELETE' then
    perform log_activity('Deleted', 'Subscription invoice', old.id::text, null, format('Deleted invoice %s for %s', old.invoice_number, nm), null);
  end if;
  return coalesce(new, old);
end;
$$;
drop trigger if exists trg_activity_ai_inv on ai_subscription_invoices;
create trigger trg_activity_ai_inv after insert or delete on ai_subscription_invoices
  for each row execute function public.trg_log_ai_inv();

-- Passwords
create or replace function public.sub_has_password(p_ids uuid[])
returns table (subscription_id uuid, updated_at timestamptz) language sql stable security definer set search_path to 'public' as $$
  select s.subscription_id, s.updated_at from ai_subscription_secrets s
   where public.app_has_perm('subscriptions', 'view') and s.subscription_id = any(p_ids);
$$;

create or replace function public.sub_reveal_password(p_id uuid)
returns text language plpgsql security definer set search_path to 'public' as $$
declare pw text; nm text;
begin
  if not public.app_has_perm('subscription_credentials', 'view') then
    raise exception 'You do not have permission to see subscription passwords.';
  end if;
  select extensions.pgp_sym_decrypt(password_encrypted, public.sub_vault_key()) into pw from ai_subscription_secrets where subscription_id = p_id;
  select name into nm from ai_subscriptions where id = p_id;
  perform log_activity('Viewed', 'Subscription password', p_id::text, null, format('Viewed the password of %s', coalesce(nm, 'a subscription')), null);
  return pw;
end;
$$;

create or replace function public.sub_set_password(p_id uuid, p_password text)
returns boolean language plpgsql security definer set search_path to 'public' as $$
declare nm text;
begin
  if not public.app_has_perm('subscription_credentials', 'edit') then
    raise exception 'You do not have permission to change subscription passwords.';
  end if;
  select name into nm from ai_subscriptions where id = p_id;
  if nm is null then raise exception 'Subscription not found.'; end if;
  if coalesce(p_password, '') = '' then
    delete from ai_subscription_secrets where subscription_id = p_id;
    perform log_activity('Updated', 'Subscription password', p_id::text, null, format('Removed the saved password of %s', nm), null);
    return false;
  end if;
  insert into ai_subscription_secrets (subscription_id, password_encrypted, updated_by, updated_at)
    values (p_id, extensions.pgp_sym_encrypt(p_password, public.sub_vault_key()), public.app_user_id(), now())
    on conflict (subscription_id) do update set password_encrypted = excluded.password_encrypted, updated_by = excluded.updated_by, updated_at = now();
  perform log_activity('Updated', 'Subscription password', p_id::text, null, format('Saved a new password for %s', nm), null);
  return true;
end;
$$;
grant execute on function public.sub_has_password(uuid[]) to anon, authenticated;
grant execute on function public.sub_reveal_password(uuid) to anon, authenticated;
grant execute on function public.sub_set_password(uuid, text) to anon, authenticated;

-- Permission modules (default deny: Super Admin only until granted in Roles & Permissions)
insert into app_modules (key, name, category, description, actions, sort) values
  ('subscriptions', 'Subscriptions & Renewals', 'MIS & Budget', 'AI tool subscriptions, monthly invoices, renewals and discontinued accounts', '{view,create,edit,delete,export}', 200),
  ('subscription_credentials', 'Subscription credentials', 'MIS & Budget', 'See / copy (View) and set (Edit) the saved passwords of subscription accounts; every view is logged', '{view,edit}', 201)
on conflict (key) do nothing;
select public.rbac_audit('Module registered', 'module', 'subscriptions', 'Subscriptions & Renewals', null, null, jsonb_build_object('actions', array['view','create','edit','delete','export']),
  'New module "Subscriptions & Renewals" added (Super Admin only until granted)');
select public.rbac_audit('Module registered', 'module', 'subscription_credentials', 'Subscription credentials', null, null, jsonb_build_object('actions', array['view','edit']),
  'New module "Subscription credentials" added (Super Admin only until granted)');

-- Starting data: the 9 accounts and 5 invoices from Subscription 2026-2027.xlsx (only if the table is empty).
-- The prototype's demo passwords are not loaded; set real ones in the app.
do $$
declare s record; nid uuid;
begin
  if exists (select 1 from ai_subscriptions) then return; end if;
  for s in select * from (values
    ('Claude AI Athul T Ravi', 'Claude AI', '$147.50 / mo Plan', 'Athul T Ravi', 'athulravi@studymedic.com', '{}'::text[], 'Discontinued', 'Credit Card', 'Visa-6329', '2026-10-24'::date, '2026-10-01'::date, 'INV-CL-001', '2026-09-24'::date, 147.50, 0),
    ('Claude AI Aishwarya', 'Claude AI', 'Premium Model (₹23,999.01)', 'Aishwarya', 'planning@studymedic.com', '{Planning Team}', 'Active', 'Credit Card', 'Visa-2001', '2026-10-21', null, 'INV-CL-002', '2026-09-21', 0, 23999.01),
    ('Claude AI Akhil', 'Claude AI', '$147.50 / mo Plan', 'Akhil', 'akhil.anand@studymedic.org', '{}', 'Discontinued', 'Credit Card', 'Master-1686', '2026-10-14', '2026-10-01', 'INV-CL-003', '2026-09-14', 147.50, 0),
    ('Claude AI Cimy', 'Claude AI', 'Pro Model (₹1,950 / mo)', 'Cimy', 'Cimy@studymedic.org', '{}', 'Discontinued', 'Credit Card', 'Visa-6329', '2026-10-21', '2026-10-01', 'INV-CL-004', '2026-09-21', 0, 1950.00),
    ('Chat Gpt Cimy', 'ChatGPT', 'Pro Model (₹1,950 / mo)', 'Cimy', 'Cimy@studymedic.org', '{}', 'Discontinued', 'Credit Card', 'Visa-6329', '2026-10-21', '2026-10-01', 'INV-GP-001', '2026-09-21', 0, 1950.00),
    ('Chat Gpt Athul T Ravi', 'ChatGPT', 'Pro Model', 'Athul T Ravi', 'athulravi@studymedic.com', '{}', 'Discontinued', 'Not Specified', null, null, null, null, null, null, null),
    ('Chat Gpt Aishwrya', 'ChatGPT', 'Pro Model', 'Aishwarya', 'aiswaryad@studymedic.com', '{}', 'Discontinued', 'Not Specified', null, null, null, null, null, null, null),
    ('Google Ai Pro Aishwarya (Planning)', 'Google AI Pro', 'Pro Model', 'Aishwarya', 'planning@studymedic.com', '{}', 'Active', 'Not Specified', null, null, null, null, null, null, null),
    ('Google Ai Pro Aishwarya (Cimy)', 'Google AI Pro', 'Pro Model', 'Aishwarya', 'Cimy@studymedic.org', '{Cimy}', 'Active', 'Not Specified', null, null, null, null, null, null, null)
  ) v(name, platform, plan, owner, email, shared, status, ctype, card, renew, cut, inv_no, inv_date, usd, inr)
  loop
    insert into ai_subscriptions (name, platform, plan_type, owner, email, shared_with, status, card_type, card_last4, next_renewal, discontinued_month, created_by)
      values (s.name, s.platform, s.plan, s.owner, s.email, s.shared, 'Active', s.ctype, s.card, s.renew, null, 'SYSTEM') returning id into nid;
    if s.inv_no is not null then
      insert into ai_subscription_invoices (subscription_id, billing_month, invoice_number, invoice_date, amount_usd, amount_inr, card_used, payment_status, created_by)
        values (nid, date_trunc('month', s.inv_date)::date, s.inv_no, s.inv_date, s.usd, s.inr, s.card, 'Paid', 'SYSTEM');
    end if;
    if s.status = 'Discontinued' then update ai_subscriptions set status = 'Discontinued', discontinued_month = s.cut where id = nid; end if;
  end loop;
end $$;
