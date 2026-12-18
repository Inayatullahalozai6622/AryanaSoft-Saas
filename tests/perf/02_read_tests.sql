-- Read speed on the fake books. Each query runs 3 times; times are in milliseconds (psql \timing).
\set BIG '''b1b1b1b1-0000-0000-0000-000000000001'''
\pset format unaligned
\pset tuples_only on
select 'SIZE journal_lines (table+indexes): ' || pg_size_pretty(pg_total_relation_size('journal_lines')) || ' for ' || (select count(*) from journal_lines) || ' lines';
select 'SIZE journal_entries (table+indexes): ' || pg_size_pretty(pg_total_relation_size('journal_entries'));
select 'BIG company lines: ' || count(*) from journal_lines where company_id = :BIG;
select set_config('request.jwt.claim.sub','11111111-1111-1111-1111-111111111111', false);
insert into memberships(company_id,user_id,name,role,perms) select id,'11111111-1111-1111-1111-111111111111','Owner','owner','{}' from companies where name = 'BIG' on conflict do nothing;
insert into memberships(company_id,user_id,name,role,perms) select id,'44444444-4444-4444-4444-444444444444','Owner of a small shop','owner','{}' from companies where name = 'Small 7' on conflict do nothing;
insert into memberships(company_id,user_id,name,role,perms) values (:BIG,'11111111-1111-1111-1111-111111111111','Owner','owner','{}') on conflict do nothing;
\timing on
\echo == A. TRIAL BALANCE, whole history of the BIG company (1.6M lines), 3 runs
select jsonb_array_length(trial_balance(:BIG)->'rows');
select jsonb_array_length(trial_balance(:BIG)->'rows');
select jsonb_array_length(trial_balance(:BIG)->'rows');
\echo == A2. TRIAL BALANCE of a small company (2000 entries)
select set_config('request.jwt.claim.sub','44444444-4444-4444-4444-444444444444', false);
select jsonb_array_length(trial_balance('c0000000-0000-0000-0000-000000000007')->'rows');
select set_config('request.jwt.claim.sub','11111111-1111-1111-1111-111111111111', false);
\echo == B. NEWEST 50 ENTRIES of the BIG company (the list screen, page 1)
select count(*) from (select id from journal_entries where company_id = :BIG order by entry_date desc, entry_no desc limit 50) x;
select count(*) from (select id from journal_entries where company_id = :BIG order by entry_date desc, entry_no desc limit 50) x;
\echo == B2. PAGE 1000 of that list (offset 50000) - deep paging
select count(*) from (select id from journal_entries where company_id = :BIG order by entry_date desc, entry_no desc offset 50000 limit 50) x;
\echo == C. LEDGER of one account (Sales) for one month, first 50 lines
select count(*) from (select l.id from journal_lines l join accounts a on a.company_id=l.company_id and a.id=l.account_id where l.company_id = :BIG and a.system_key='sales' and l.entry_date between current_date-60 and current_date-30 order by l.entry_date, l.id limit 50) x;
select count(*) from (select l.id from journal_lines l join accounts a on a.company_id=l.company_id and a.id=l.account_id where l.company_id = :BIG and a.system_key='sales' and l.entry_date between current_date-60 and current_date-30 order by l.entry_date, l.id limit 50) x;
\echo == D. ONE CUSTOMER LEDGER (party P42): last 100 lines + running total
select count(*), sum(debit)-sum(credit) from (select * from journal_lines where company_id = :BIG and party_ref='P42' order by entry_date desc, id desc limit 100) x;
select count(*), sum(debit)-sum(credit) from journal_lines where company_id = :BIG and party_ref='P42';
select count(*), sum(debit)-sum(credit) from journal_lines where company_id = :BIG and party_ref='P42';
\echo == E. ONE ACCOUNT BALANCE as of today (Cash) - the number shown on a dashboard
select sum(debit)-sum(credit) from journal_lines l join accounts a on a.company_id=l.company_id and a.id=l.account_id where l.company_id = :BIG and a.system_key='cash';
select sum(debit)-sum(credit) from journal_lines l join accounts a on a.company_id=l.company_id and a.id=l.account_id where l.company_id = :BIG and a.system_key='cash';
\echo == F. FIND ENTRIES OF ONE DOCUMENT (source sale-4242)
select count(*) from journal_entries where company_id = :BIG and source_type='sale' and source_id='sale-4242';
\echo == G. PROFIT & LOSS style total for one month (income and expense accounts)
select a.type, sum(l.credit)-sum(l.debit) from journal_lines l join accounts a on a.company_id=l.company_id and a.id=l.account_id where l.company_id = :BIG and a.type in ('income','expense') and l.entry_date between current_date-60 and current_date-30 group by a.type;
select a.type, sum(l.credit)-sum(l.debit) from journal_lines l join accounts a on a.company_id=l.company_id and a.id=l.account_id where l.company_id = :BIG and a.type in ('income','expense') and l.entry_date between current_date-60 and current_date-30 group by a.type;
