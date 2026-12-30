-- 0047: the old Day close / Year close locks are gone; Lock Dates (0045) are the only period lock. Needs 0001-0046. Safe to run twice.
create or replace function cloud_date_closed(p_company uuid, p_date text, p_kind text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(p_date <= lock_through(p_company,
    case when p_kind in ('sale', 'sale_returns') then 'sales' when p_kind in ('purchase', 'purchase_returns') then 'purchase' else 'all' end)::text, false)
$$;
revoke all on function cloud_date_closed(uuid, text, text) from public, anon, authenticated;

do $patch$
declare f text; v text; k text;
begin
  foreach f in array array['cloud_validate_doc', 'cloud_validate_return', 'cloud_validate_payment'] loop
    select pg_get_functiondef(oid) into v from pg_proc where proname = f and pronamespace = 'public'::regnamespace;
    if v !~ 'cloud_(day|year)_locked' then continue; end if;
    k := case when f = 'cloud_validate_doc' then 'coalesce(p_new ->> ''type'', p_old ->> ''type'')' else 'p_coll' end;
    v := regexp_replace(v, '[^\n]*cloud_year_locked\(p_company, v_old_date\)[^\n]*\n', '', 'g');
    v := regexp_replace(v, '[^\n]*cloud_day_locked\(p_company, v_date\)[^\n]*\n', '', 'g');
    v := regexp_replace(v, 'if cloud_day_locked\(p_company, v_old_date\)[^\n]*',
      format('if cloud_date_closed(p_company, v_old_date, %s) then raise exception ''LOCKED: %% is inside a locked period'', v_old_date; end if;', k), 'g');
    v := regexp_replace(v, 'if cloud_year_locked\(p_company, v_date\)[^\n]*',
      format('if cloud_date_closed(p_company, v_date, %s) then raise exception ''LOCKED: %% is inside a locked period'', v_date; end if;', k), 'g');
    if v ~ 'cloud_(day|year)_locked' or v !~ 'cloud_date_closed' then raise exception 'could not patch %', f; end if;
    execute v;
  end loop;
  if exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname not in ('cloud_day_locked', 'cloud_year_locked')
              and prosrc ~ 'cloud_(day|year)_locked') then
    raise exception 'something still calls the old locks';
  end if;
end $patch$;

drop function if exists cloud_day_locked(uuid, text);
drop function if exists cloud_year_locked(uuid, text);

create or replace function cloud_write_guard(p_company uuid, p_role text, p_coll text, p_id text, p_old jsonb, p_new jsonb, p_kind text)
returns void language plpgsql stable security definer set search_path = public as $$
declare
  v_new boolean := p_kind = 'put' and p_old is null;
  v_filled boolean := p_id = '__blob__' and p_kind = 'put' and p_new not in ('[]'::jsonb, '{}'::jsonb);
  v_feat text; v_may boolean;
begin
  -- nobody: these are created only by their server commands
  if p_coll in ('investments', 'withdrawals', 'assets', 'expense_categories') and (v_filled or (v_new and p_id <> '__blob__')) then
    raise exception 'LOCKED: % can only be added from its own screen (server command)', p_coll using errcode = '42501';
  end if;
  if p_kind = 'put' and p_coll in ('expenses', 'investments', 'withdrawals', 'assets')
     and p_new ->> 'serverRef' = 'true' and coalesce(p_old ->> 'serverRef', '') <> 'true' then
    raise exception 'LOCKED: this entry can only be made by the server' using errcode = '42501';
  end if;
  if p_role = 'owner' then return; end if;

  -- staff: no new expense or money row from the browser (salary / advance, which does, is Owner only)
  if p_coll in ('expenses', 'cashbook', 'bank_transactions') and (v_new or v_filled) then
    raise exception 'NOT_ALLOWED: staff can not add % directly', p_coll using errcode = '42501';
  end if;

  if p_coll in ('expenses', 'investments', 'withdrawals', 'assets') then
    v_feat := case p_coll when 'investments' then 'investment' when 'withdrawals' then 'withdrawal' else p_coll end;
    if perm_level(p_company, v_feat, case when p_kind = 'del' then 'cancel' else 'edit' end) = 'no' then
      raise exception 'NOT_ALLOWED: you do not have permission for this action (%)', v_feat using errcode = '42501';
    end if;
  end if;

  if p_coll in ('expense_categories', 'asset_categories') then
    v_feat := case p_coll when 'expense_categories' then 'expenses' else 'assets' end;
    if perm_level(p_company, v_feat, 'add') = 'no' then
      raise exception 'NOT_ALLOWED: you do not have permission for this action (%)', v_feat using errcode = '42501';
    end if;
  end if;

  -- changing or removing money rows / bank balances: only someone who may cancel something
  if p_coll in ('cashbook', 'bank_transactions', 'banks', 'stock_movements') and not v_new then
    select bool_or(perm_level(p_company, f, 'cancel') <> 'no') into v_may
      from unnest(array['sale','purchase','sale_return','purchase_return','cust_payment','sup_payment','expenses','assets']) f;
    if not v_may and not (p_coll = 'stock_movements' and perm_level(p_company, 'inventory', 'edit') <> 'no') then
      raise exception 'NOT_ALLOWED: you do not have permission to change %', p_coll using errcode = '42501';
    end if;
  end if;

  if p_coll = 'stock_movements' and (v_new or v_filled) and perm_level(p_company, 'inventory', 'edit') = 'no' then
    raise exception 'NOT_ALLOWED: you do not have permission to adjust stock' using errcode = '42501';
  end if;
end $$;

-- shared date check of the server commands: no more year_closings; the 'all' / hard lock dates apply here too
create or replace function sale_date_check(p_company uuid, p_date date) returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if p_date <= lock_through(p_company, 'all') then raise exception 'LOCKED: this date is inside a locked period'; end if;
  if exists (select 1 from cloud_docs where company_id = p_company and coll = 'cost_method_log' and not deleted and data ->> 'effective' > p_date::text
              and data ->> 'effective' <= company_today(p_company)::text and data ->> 'effective' > '1970-01-01') then
    raise exception 'LOCKED: this date is before a costing method change';
  end if;
end $$;
