-- SIRF apne computer par test ke liye. Supabase me ye pehle se maujood hota hai, isay wahan mat chalana.
-- Ye Supabase ka maahol nakal karta hai: anon/authenticated roles, aur "naye table/function par sab ko ijazat" wali default.
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as
$$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
grant usage on schema public, auth to anon, authenticated;
alter default privileges in schema public grant all on tables to anon, authenticated;
alter default privileges in schema public grant all on functions to anon, authenticated;
alter default privileges in schema public grant all on sequences to anon, authenticated;
create table if not exists auth.users (id uuid primary key, email varchar(255));

-- test helper: every cashier default switched off, plus what the test switches on
create or replace function public.test_perms(extra jsonb default '{}') returns jsonb language sql immutable set search_path = public as $$
  select (select jsonb_object_agg(f || '.' || a, false)
            from unnest(array['sale','sale_return','cust_payment','sup_payment','quotation','expenses','purchase','purchase_return','customers','inventory','investment','withdrawal','assets']) f,
                 unnest(array['view','add','edit','cancel']) a) || extra $$;
