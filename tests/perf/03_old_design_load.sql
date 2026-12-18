-- The OLD design: every bill is one JSON document in cloud_docs, and cloud_load() sends the WHOLE company to the browser at login.
-- Fake bills of a realistic shape (3 item lines each). Scratch database only.
\set BIG '''b1b1b1b1-0000-0000-0000-000000000001'''
\set N :N
select set_config('request.jwt.claim.sub','11111111-1111-1111-1111-111111111111', false) \gset
delete from cloud_docs where company_id = :BIG and coll = 'perf_bills';
insert into cloud_docs (company_id, coll, id, data, chg)
select :BIG, 'perf_bills', 'b'||n,
  jsonb_build_object('id','b'||n,'no','INV-'||n,'date',(current_date-(random()*730)::int)::text,'partyId','P'||(1+(random()*4999)::int),'status','posted','paid',(random()*1000)::int,
    'items', jsonb_build_array(
      jsonb_build_object('itemId','it'||(1+(random()*900)::int),'name','Item name '||n,'qty',(1+random()*9)::int,'rate',round((random()*500)::numeric,2),'amount',round((random()*5000)::numeric,2),'cost',round((random()*400)::numeric,2)),
      jsonb_build_object('itemId','it'||(1+(random()*900)::int),'name','Item name b'||n,'qty',(1+random()*9)::int,'rate',round((random()*500)::numeric,2),'amount',round((random()*5000)::numeric,2),'cost',round((random()*400)::numeric,2)),
      jsonb_build_object('itemId','it'||(1+(random()*900)::int),'name','Item name c'||n,'qty',(1+random()*9)::int,'rate',round((random()*500)::numeric,2),'amount',round((random()*5000)::numeric,2),'cost',round((random()*400)::numeric,2))),
    'total',round((random()*20000)::numeric,2),'note','demo bill number '||n),
  n from generate_series(1,:N) n;
vacuum analyze cloud_docs;
\timing on
select 'bills in the store: '||count(*) from cloud_docs where company_id = :BIG and coll = 'perf_bills';
\echo == what the browser downloads at login (cloud_load), 2 runs
select pg_size_pretty(length(cloud_load(:BIG)::text)::bigint) as downloaded_at_login;
select pg_size_pretty(length(cloud_load(:BIG)::text)::bigint) as downloaded_at_login;
