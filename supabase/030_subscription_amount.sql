-- 030: Subscription price + billing cycle + start date (18 Dec 2026)
-- Used to estimate spend (amount x billing periods from the start date to today, or to the cut month)
-- next to the invoices actually logged, and to prefill new invoices.
alter table ai_subscriptions
  add column if not exists amount numeric(12,2) check (amount is null or amount >= 0),
  add column if not exists currency text not null default 'INR' check (currency in ('INR', 'USD')),
  add column if not exists billing_cycle text not null default 'Monthly' check (billing_cycle in ('Monthly', 'Yearly')),
  add column if not exists start_date date;

-- Starting values for the loaded accounts: price from the plan label, start = first logged invoice.
update ai_subscriptions s set amount = v.amt, currency = v.cur, billing_cycle = 'Monthly',
  start_date = (select min(invoice_date) from ai_subscription_invoices i where i.subscription_id = s.id)
from (values ('Claude AI Athul T Ravi', 147.50, 'USD'), ('Claude AI Akhil', 147.50, 'USD'),
             ('Claude AI Aishwarya', 23999.01, 'INR'), ('Claude AI Cimy', 1950.00, 'INR'), ('Chat Gpt Cimy', 1950.00, 'INR')) v(nm, amt, cur)
where s.name = v.nm and s.amount is null;
