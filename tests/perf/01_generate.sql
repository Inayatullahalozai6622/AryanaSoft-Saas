-- Fake books for the speed test: ONE big company (BIG) and 100 small ones. Run on a scratch database only (never on live: the journal can not be deleted).
\timing off
\set BIG_ENTRIES 500000
\set SMALL_COMPANIES 100
\set SMALL_ENTRIES 2000
alter table journal_lines   disable trigger user;   -- bulk load only; balance is verified afterwards with one query
alter table journal_entries disable trigger user;

insert into companies(id,name,status) values ('b1b1b1b1-0000-0000-0000-000000000001','BIG','active');
insert into companies(id,name,status)
  select ('c0000000-0000-0000-0000-' || lpad(g::text,12,'0'))::uuid, 'Small '||g, 'active' from generate_series(1,:SMALL_COMPANIES) g;

create unlogged table gen as
  select c.id as company_id, n,
         case when n % 10 < 6 then 'sale' when n % 10 < 8 then 'purchase' else 'payment' end as kind,
         round((random()*20000 + 50)::numeric, 2) as a,
         current_date - (random()*730)::int as d,
         'P' || (1 + (random()*4999)::int) as party
    from (select id from companies where name = 'BIG') c, generate_series(1,:BIG_ENTRIES) n
  union all
  select c.id, n,
         case when n % 10 < 6 then 'sale' when n % 10 < 8 then 'purchase' else 'payment' end,
         round((random()*20000 + 50)::numeric, 2), current_date - (random()*730)::int, 'P' || (1 + (random()*300)::int)
    from (select id from companies where name like 'Small %') c, generate_series(1,:SMALL_ENTRIES) n;
create index on gen (company_id, n);

insert into journal_entries (id, company_id, entry_no, entry_date, memo, source_type, source_id)
  select gen_random_uuid(), company_id, row_number() over (partition by company_id order by d, n), d, null, kind, kind || '-' || n from gen;

-- keep the link entry <-> generated row through source_id
create unlogged table gen2 as
  select g.*, e.id as entry_id from gen g join journal_entries e on e.company_id = g.company_id and e.source_id = g.kind || '-' || g.n;
create index on gen2 (company_id);
create index on accounts (company_id, system_key) where false;  -- no-op, keeps planner stats fresh below
analyze gen2; analyze accounts;

insert into journal_lines (company_id, entry_id, line_no, account_id, entry_date, debit, credit, party_ref)
select g.company_id, g.entry_id, v.ln, a.id, g.d, v.dr, v.cr, case when v.key in ('receivable','payable') then g.party end
  from gen2 g
  cross join lateral (values
     (1, 'receivable', g.a, 0::numeric, g.kind = 'sale'),
     (2, 'sales',      0::numeric, g.a, g.kind = 'sale'),
     (3, 'cogs',       round(g.a*0.8,2), 0::numeric, g.kind = 'sale'),
     (4, 'stock',      0::numeric, round(g.a*0.8,2), g.kind = 'sale'),
     (1, 'stock',      g.a, 0::numeric, g.kind = 'purchase'),
     (2, 'payable',    0::numeric, g.a, g.kind = 'purchase'),
     (1, 'cash',       g.a, 0::numeric, g.kind = 'payment'),
     (2, 'receivable', 0::numeric, g.a, g.kind = 'payment')
  ) v(ln, key, dr, cr, ok)
  join accounts a on a.company_id = g.company_id and a.system_key = v.key
 where v.ok;

alter table journal_lines   enable trigger user;
alter table journal_entries enable trigger user;
insert into doc_counters (company_id, key, last) select company_id, 'journal', count(*) from journal_entries group by company_id
  on conflict (company_id, key) do update set last = excluded.last;
drop table gen, gen2;
vacuum analyze journal_entries; vacuum analyze journal_lines;
select 'entries' as what, count(*) from journal_entries union all select 'lines', count(*) from journal_lines;
select 'UNBALANCED ENTRIES (must be 0)' as check, count(*) from (select entry_id from journal_lines group by entry_id having sum(debit) <> sum(credit)) x;
