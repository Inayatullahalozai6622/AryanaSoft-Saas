-- =====================================================================
-- AryanaSoft ERP  -  server functions  (browser inhe rpc se bulata hai, andar ka kaam server karta hai)
-- =====================================================================

-- ------------------------------------------------------------ permission
-- owner ko sab kuch; baaki ko perms jsonb ke mutabiq ("sale.add": true). "pin" wale baad me approval PIN se.
create or replace function has_perm(p_company uuid, p_feature text, p_action text)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((
    select m.role = 'owner' or (m.perms ->> (p_feature || '.' || p_action)) = 'true'
    from memberships m
    where m.company_id = p_company and m.user_id = auth.uid() and m.status = 'active'
  ), false);
$$;

-- ------------------------------------------------------------ numbering
-- UPDATE row ko lock karta hai: do log ek sath bill banayen to doosra pehle ke commit tak ruk kar agla number lega.
-- Transaction fail hui to number wapis (gapless).
create or replace function next_doc_no(p_company uuid, p_type text, p_prefix text, p_pad int default 4)
returns text language plpgsql security definer set search_path = public as $$
declare n bigint;
begin
  insert into doc_sequences (company_id, doc_type, last_no) values (p_company, p_type, 1)
  on conflict (company_id, doc_type) do update set last_no = doc_sequences.last_no + 1
  returning last_no into n;
  return p_prefix || '-' || lpad(n::text, p_pad, '0');
end $$;

-- ------------------------------------------------------------ company ki aaj ki tareekh (server decide karta hai)
create or replace function company_today(p_company uuid) returns date
language sql stable security definer set search_path = public as $$
  select (now() at time zone coalesce((select settings ->> 'timezone' from companies where id = p_company), 'Asia/Kabul'))::date;
$$;

-- ------------------------------------------------------------ company chal rahi hai ya band (super admin ne band ki / trial khatam)
create or replace function company_is_active(p_company uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select c.status = 'active'
                          or (c.status = 'trial' and (c.trial_ends is null or c.trial_ends >= company_today(c.id)))
                   from companies c where c.id = p_company), false);
$$;

-- ------------------------------------------------------------ customer balance (aap ka calcSOABalance)
-- + = customer hamein dene hain.  (Dasti abhi shamil nahi: dasti module banne par yahin jodenge)
create or replace function customer_balance(p_company uuid, p_party uuid, p_as_on date default null)
returns numeric language sql stable security definer set search_path = public as $$
  select coalesce((select opening_balance from parties where id = p_party and company_id = p_company), 0)
    + coalesce((select sum(net_total - net_paid + case when return_cash and net_paid > net_total then net_paid - net_total else 0 end)
                from bills where company_id = p_company and kind = 'sale' and party_id = p_party and status = 'posted'
                  and (p_as_on is null or coalesce(soa_date, bill_date) <= p_as_on)), 0)
    - coalesce((select sum(soa_adjust) from returns where company_id = p_company and kind = 'sale_return'
                and party_id = p_party and status = 'posted'
                and (p_as_on is null or ret_date <= p_as_on)), 0)
    - coalesce((select sum(case when mode = 'receive' then amount + deduction else -amount end)
                from payments where company_id = p_company and party_id = p_party and status = 'posted'
                  and (p_as_on is null or coalesce(soa_date, pay_date) <= p_as_on)), 0);
$$;

-- =====================================================================
-- post_sale_bill  -  Sale Bill ka poora posting engine, EK transaction me
--   bill + lines + FIFO lots + stock + cashbook + bank + audit.  Ya sab hota hai, ya kuch bhi nahi.
--
-- p (jsonb) example:
-- { "idempotency_key":"c0a8...",  "party_id":"<uuid>|null",
--   "disc_type":"pct", "disc_val":5, "extra_charges":0,
--   "cash_amt":1000, "bank_splits":[{"bank_id":"<uuid>","amount":500}], "return_cash":false,
--   "comments":"...",
--   "items":[{"item_id":"<uuid>","qty":2,"rate":150,"disc":0,"dmg":false}] }
-- Server khud tay karta hai: tareekh, amount, discount, total, bill number, cost, stock.
-- =====================================================================
create or replace function post_sale_bill(p_company uuid, p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_user      uuid := auth.uid();
  v_today     date := company_today(p_company);
  v_key       text := nullif(p ->> 'idempotency_key', '');
  v_party     parties%rowtype;
  v_party_id  uuid := nullif(p ->> 'party_id', '')::uuid;
  v_pname     text := 'Walk In Customer';
  v_line      jsonb;
  v_item      items%rowtype;
  v_qty       numeric; v_rate numeric; v_disc numeric; v_amt numeric; v_dmg boolean;
  v_need      numeric; v_take numeric; v_cost_sum numeric; v_lot stock_lots%rowtype;
  v_sub       numeric := 0; v_discamt numeric; v_extra numeric; v_net numeric;
  v_cash      numeric := coalesce((p ->> 'cash_amt')::numeric, 0);
  v_bank      numeric := 0; v_paid numeric; v_rem numeric;
  v_dtype     text := coalesce(p ->> 'disc_type', 'pct');
  v_dval      numeric := coalesce((p ->> 'disc_val')::numeric, 0);
  v_retcash   boolean := coalesce((p ->> 'return_cash')::boolean, false);
  v_bill_id   uuid := gen_random_uuid();
  v_no        text; v_item_row uuid; v_ref text;
  v_split     jsonb; v_bank_id uuid; v_ba numeric;
  v_settings  jsonb; v_prefix text; v_pad int;
  v_existing  record; v_limit_mode text; v_after numeric; v_ids uuid[];
  v_prev      numeric;
begin
  -- 1. kaun hai, kya karne ki ijazat hai
  if v_user is null or not has_perm(p_company, 'sale', 'add') then
    raise exception 'NOT_ALLOWED: aap ko sale bill banane ki ijazat nahi' using errcode = '42501';
  end if;

  if not company_is_active(p_company) then
    raise exception 'COMPANY_SUSPENDED: ye company band hai ya trial khatam ho chuka hai' using errcode = '42501';
  end if;

  -- 2. double-click / dobara bhejna: wahi bill wapis, naya nahi
  if v_key is not null then
    select id, no, net_total, remaining into v_existing from bills where company_id = p_company and idempotency_key = v_key;
    if found then
      return jsonb_build_object('bill_id', v_existing.id, 'no', v_existing.no, 'net_total', v_existing.net_total,
                                'remaining', v_existing.remaining, 'duplicate', true);
    end if;
  end if;

  -- 3. basic checks
  if jsonb_typeof(p -> 'items') <> 'array' or jsonb_array_length(p -> 'items') = 0 then
    raise exception 'VALIDATION: bill me koi item nahi';
  end if;
  if v_dtype not in ('pct', 'amt') or v_dval < 0 or v_cash < 0 then raise exception 'VALIDATION: discount ya cash galat'; end if;
  if exists (select 1 from closed_days d where d.company_id = p_company and d.day = v_today
             and coalesce(d.reopened_until, '-infinity') < now()) then
    raise exception 'DAY_CLOSED: aaj ka din close ho chuka hai';
  end if;
  if exists (select 1 from year_closings y where y.company_id = p_company and y.reopened_at is null
             and v_today between y.from_date and y.to_date) then
    raise exception 'YEAR_CLOSED: ye maali saal close hai';
  end if;

  select settings into v_settings from companies where id = p_company;
  v_limit_mode := v_settings ->> 'creditLimitMode';
  v_prefix := coalesce(v_settings #>> '{numbering,salePrefix}', 'INV');
  v_pad := coalesce((v_settings #>> '{numbering,padLength}')::int, 4);

  -- 4. customer
  if v_party_id is not null then
    select * into v_party from parties where id = v_party_id and company_id = p_company and kind = 'customer' and status = 'active';
    if not found then raise exception 'VALIDATION: customer nahi mila'; end if;
    v_pname := v_party.name;
  end if;

  -- 5. items ko ek fixed tarteeb (id) me lock karo -> do bills ek sath hon to deadlock nahi, aur oversell nahi
  select array_agg(distinct (e ->> 'item_id')::uuid) into v_ids from jsonb_array_elements(p -> 'items') e;
  perform 1 from items where company_id = p_company and id = any (v_ids) order by id for update;
  if (select count(*) from items where company_id = p_company and id = any (v_ids)) <> coalesce(array_length(v_ids, 1), 0) then
    raise exception 'VALIDATION: koi item company me nahi mila';
  end if;

  -- 6. har line: amount, FIFO lot se stock uthana
  for v_line in select * from jsonb_array_elements(p -> 'items') loop
    v_qty  := (v_line ->> 'qty')::numeric;
    v_rate := (v_line ->> 'rate')::numeric;
    v_disc := coalesce((v_line ->> 'disc')::numeric, 0);
    v_dmg  := coalesce((v_line ->> 'dmg')::boolean, false);
    if v_qty is null or v_qty <= 0 or v_rate is null or v_rate < 0 or v_disc < 0 or v_disc > 100 then
      raise exception 'VALIDATION: line me qty/rate/discount galat';
    end if;
    select * into v_item from items where id = (v_line ->> 'item_id')::uuid;
    v_amt := round(greatest(0, v_rate * v_qty * (1 - v_disc / 100)), 2);
    v_sub := v_sub + v_amt;

    v_need := v_qty; v_cost_sum := 0;
    insert into bill_items (company_id, bill_id, item_id, name, qty, rate, disc_pct, amount, is_damaged)
    values (p_company, v_bill_id, v_item.id, v_item.name, v_qty, v_rate, v_disc, v_amt, v_dmg)
    returning id into v_item_row;
    for v_lot in
      select * from stock_lots
      where company_id = p_company and item_id = v_item.id and (case when v_dmg then dmg_held else remaining end) > 0
      order by created_at, id for update
    loop
      exit when v_need <= 0;
      v_take := least(v_need, case when v_dmg then v_lot.dmg_held else v_lot.remaining end);
      if v_dmg then update stock_lots set dmg_held = dmg_held - v_take where id = v_lot.id;
      else          update stock_lots set remaining = remaining - v_take where id = v_lot.id; end if;
      insert into bill_item_lots (company_id, bill_item_id, lot_id, qty, cost) values (p_company, v_item_row, v_lot.id, v_take, v_lot.unit_cost);
      v_cost_sum := v_cost_sum + v_take * v_lot.unit_cost;
      v_need := v_need - v_take;
    end loop;
    if v_need > 0 then
      raise exception 'STOCK: "%" ki quantity maujooda stock se zyada hai (kami: %)', v_item.name, v_need;
    end if;
    update bill_items set cost_price = v_cost_sum / v_qty where id = v_item_row;

    if v_dmg then
      update items set dmg_stock = dmg_stock - v_qty where id = v_item.id;
    else
      v_prev := v_item.stock;   -- (agar isi bill me same item dobara aaye to neeche re-read hota hai)
      select stock into v_prev from items where id = v_item.id;
      update items set stock = stock - v_qty where id = v_item.id;
      insert into stock_movements (company_id, item_id, type, qty, source, source_id, note, prev_stock, new_stock, mv_date, created_by)
      values (p_company, v_item.id, 'out', v_qty, 'sale', v_bill_id, 'Sale Bill', v_prev, v_prev - v_qty, v_today, v_user);
    end if;
  end loop;

  -- 7. totals (aap ka rule: subTotal - discount + extra)
  v_discamt := case when v_dtype = 'pct' then round(v_sub * v_dval / 100, 2) else least(v_dval, v_sub) end;
  v_extra   := coalesce((p ->> 'extra_charges')::numeric, 0);
  v_net     := round(greatest(0, v_sub - v_discamt) + v_extra, 2);
  for v_split in select * from jsonb_array_elements(coalesce(p -> 'bank_splits', '[]'::jsonb)) loop
    v_ba := (v_split ->> 'amount')::numeric;
    if v_ba is null or v_ba <= 0 then raise exception 'VALIDATION: bank amount galat'; end if;
    v_bank := v_bank + v_ba;
  end loop;
  v_paid := round(v_cash + v_bank, 2);
  v_rem  := round(v_net - v_paid, 2);

  if v_party_id is null and v_rem > 0.005 then
    raise exception 'VALIDATION: walk-in sale poori paid honi chahiye; udhaar ke liye customer chunein';
  end if;
  if v_party_id is not null and v_limit_mode = 'block' and v_party.credit_limit > 0 then
    v_after := customer_balance(p_company, v_party_id) + v_rem;
    if v_after > v_party.credit_limit then
      raise exception 'CREDIT_LIMIT: limit % hai, ye bill ke baad balance % hoga', v_party.credit_limit, v_after;
    end if;
  end if;

  -- 8. bill number (sab check hone ke baad, taake lock kam der rahe) aur bill
  v_no := next_doc_no(p_company, 'sale', v_prefix, v_pad);
  v_ref := 'sale-' || v_bill_id;
  -- (bill_items ki FK 'deferred' hai: transaction ke end me check hoti hai)
  insert into bills (id, company_id, kind, no, party_id, party_name, bill_date, sub_total, disc_type, disc_val, disc_amt,
                     extra_charges, net_total, net_paid, cash_amt, bank_amt, return_cash, remaining, comments,
                     idempotency_key, created_by)
  values (v_bill_id, p_company, 'sale', v_no, v_party_id, v_pname, v_today, v_sub, v_dtype, v_dval, v_discamt,
          v_extra, v_net, v_paid, v_cash, v_bank, v_retcash, v_rem, p ->> 'comments', v_key, v_user);

  -- 9. paisa: cashbook + bank
  if v_cash > 0 then
    insert into cashbook (company_id, type, amount, transaction, detail, ref, entry_date, created_by)
    values (p_company, 'in', v_cash, 'Received from Customer', v_pname || ' — #' || v_no, v_ref, v_today, v_user);
  end if;
  for v_split in select * from jsonb_array_elements(coalesce(p -> 'bank_splits', '[]'::jsonb)) loop
    v_bank_id := (v_split ->> 'bank_id')::uuid; v_ba := (v_split ->> 'amount')::numeric;
    perform 1 from banks where id = v_bank_id and company_id = p_company for update;
    if not found then raise exception 'VALIDATION: bank nahi mila'; end if;
    insert into bank_transactions (company_id, bank_id, type, amount, transaction, detail, ref, entry_date, created_by)
    values (p_company, v_bank_id, 'in', v_ba, 'Received from Customer', v_pname || ' — #' || v_no, v_ref, v_today, v_user);
    update banks set balance = balance + v_ba where id = v_bank_id;
  end loop;
  if v_retcash and v_paid > v_net then
    insert into cashbook (company_id, type, amount, transaction, detail, note, ref, entry_date, created_by)
    values (p_company, 'out', v_paid - v_net, 'Cash Return to Customer', v_pname || ' — #' || v_no, 'Change returned', 'ret-' || v_bill_id, v_today, v_user);
  end if;

  -- 10. nishan
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail)
  values (p_company, v_user, 'sale.post', 'bill', v_bill_id, jsonb_build_object('no', v_no, 'net_total', v_net, 'paid', v_paid));

  return jsonb_build_object('bill_id', v_bill_id, 'no', v_no, 'net_total', v_net, 'net_paid', v_paid,
                            'remaining', v_rem, 'duplicate', false);
end $$;

revoke all on function post_sale_bill(uuid, jsonb) from public;
grant execute on function post_sale_bill(uuid, jsonb) to authenticated;

-- =====================================================================
-- SECURITY: Supabase har naye function par anon/authenticated ko execute de deta hai.
-- Andar ke madadgar functions (jo kisi bhi company ka number/balance chhoo sakte hain) bahar se band karte hain.
-- post_sale_bill / admin_* ko sirf login-shuda (authenticated) user bula sakta hai.
-- is_member / has_perm / is_platform_admin / company_* ko RLS policy ke liye authenticated ko chahiye (ye sirf
-- bolte hain "main is company ka member hoon ya nahi", koi data nahi dete).
-- =====================================================================
revoke all on function next_doc_no(uuid, text, text, int) from public, anon, authenticated;
revoke all on function customer_balance(uuid, uuid, date)  from public, anon, authenticated;
revoke all on function post_sale_bill(uuid, jsonb)         from public, anon;
revoke all on function has_perm(uuid, text, text)          from public, anon;
revoke all on function company_today(uuid)                 from public, anon;
revoke all on function company_is_active(uuid)             from public, anon;
grant execute on function has_perm(uuid, text, text), company_today(uuid), company_is_active(uuid) to authenticated;
grant execute on function post_sale_bill(uuid, jsonb) to authenticated;
