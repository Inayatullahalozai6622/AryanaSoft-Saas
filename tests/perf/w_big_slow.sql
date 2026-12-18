\set r random(1,2000000000)
\set a random(100,2000000)
\set c random(1,100)
begin;
select journal_post('b1b1b1b1-0000-0000-0000-000000000001'::uuid, jsonb_build_object('key','k'||:r,'source_type','sale','lines', jsonb_build_array(
  jsonb_build_object('account','receivable','debit',:a/100.0),
  jsonb_build_object('account','sales','credit',:a/100.0),
  jsonb_build_object('account','cogs','debit',round(:a*0.8)/100.0),
  jsonb_build_object('account','stock','credit',round(:a*0.8)/100.0))));
select pg_sleep(0.05);
commit;
