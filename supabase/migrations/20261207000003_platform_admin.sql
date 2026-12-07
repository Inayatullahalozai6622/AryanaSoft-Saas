-- =====================================================================
-- SUPER ADMIN (aap, software ke malik) - companies ko sambhalna
--
-- Usool:
--  * Super admin company users se bilkul alag hai. Uski list platform_admins me hai, memberships me nahi.
--  * Super admin DEFAULT me kisi company ka paisa/bills/customers nahi dekhta, sirf: naam, status, plan,
--    users ki ginti, bills ki ginti, aakhri activity. (Privacy: client ka data client ka hai.)
--  * Har super admin amal audit_log me likha jata hai.
--  * Direct table access nahi: sirf in functions se, aur har function pehle check karta hai ke caller super admin hai.
-- =====================================================================
create table platform_admins (
  user_id    uuid primary key,          -- = auth.users.id
  name       text not null,
  created_at timestamptz not null default now()
);
alter table platform_admins enable row level security;   -- koi policy nahi = browser se koi nahi parh sakta

create or replace function is_platform_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from platform_admins where user_id = auth.uid());
$$;

-- Saari companies ki fehrist (sirf ginti, koi paisa nahi)
create or replace function admin_list_companies()
returns table (id uuid, name text, status text, plan text, trial_ends date, max_users int,
               users bigint, bills bigint, last_bill_at timestamptz, created_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_platform_admin() then raise exception 'NOT_ALLOWED: sirf super admin' using errcode = '42501'; end if;
  return query
    select c.id, c.name, c.status, c.plan, c.trial_ends, c.max_users,
           (select count(*) from memberships m where m.company_id = c.id and m.status = 'active'),
           (select count(*) from bills b where b.company_id = c.id),
           (select max(b.created_at) from bills b where b.company_id = c.id),
           c.created_at
    from companies c order by c.created_at desc;
end $$;

-- Company ka status / plan / user-limit badalna (suspend, activate, trial barhana)
create or replace function admin_update_company(p_company uuid, p_status text default null, p_plan text default null,
                                                p_trial_ends date default null, p_max_users int default null, p_reason text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not is_platform_admin() then raise exception 'NOT_ALLOWED: sirf super admin' using errcode = '42501'; end if;
  if p_status is not null and p_status not in ('trial','active','suspended') then raise exception 'VALIDATION: status galat'; end if;
  update companies set status = coalesce(p_status, status), plan = coalesce(p_plan, plan),
         trial_ends = coalesce(p_trial_ends, trial_ends), max_users = coalesce(p_max_users, max_users)
  where id = p_company;
  if not found then raise exception 'VALIDATION: company nahi mili'; end if;
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail)
  values (p_company, auth.uid(), 'admin.update_company', 'company', p_company,
          jsonb_build_object('status', p_status, 'plan', p_plan, 'trial_ends', p_trial_ends, 'max_users', p_max_users, 'reason', p_reason));
end $$;

revoke all on function admin_list_companies(), admin_update_company(uuid,text,text,date,int,text) from public, anon;
revoke all on function is_platform_admin() from public, anon;
grant execute on function is_platform_admin() to authenticated;
grant execute on function admin_list_companies(), admin_update_company(uuid,text,text,date,int,text) to authenticated;
