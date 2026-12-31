-- 0049: salary and advance are server commands with a journal entry. Needs 0001-0048. Safe to run twice.
create table if not exists staff_pay (
  id uuid primary key,
  company_id uuid not null references companies(id) on delete cascade,
  request_id uuid not null,
  kind text not null check (kind in ('advance', 'salary')),
  seq int not null,
  no text not null,
  emp_id text not null,
  emp_name text not null,
  ym text,
  gross numeric(14,2) not null default 0,
  bonus numeric(14,2) not null default 0,
  other_ded numeric(14,2) not null default 0,
  adv_rec numeric(14,2) not null default 0,
  amount numeric(14,2) not null default 0,            -- money that left cash / bank
  method text not null check (method in ('cash', 'bank')),
  bank_id text,
  doc_date date not null,
  status text not null default 'posted' check (status in ('posted', 'cancelled')),
  cancel_reason text,
  entry_id uuid,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  unique (company_id, request_id),
  unique (company_id, kind, seq)
);
create unique index if not exists staff_pay_one_salary on staff_pay (company_id, emp_id, ym) where kind = 'salary' and status = 'posted';
create index if not exists staff_pay_emp on staff_pay (company_id, emp_id) where status = 'posted';
alter table staff_pay enable row level security;
revoke all on staff_pay from public, anon, authenticated;

create or replace function staff_adv_open(p_company uuid, p_emp text) returns numeric language sql stable security definer set search_path = public as $$
  select coalesce(sum(case when kind = 'advance' then amount else -adv_rec end), 0) from staff_pay where company_id = p_company and emp_id = p_emp and status = 'posted'
$$;
revoke all on function staff_adv_open(uuid, text) from public, anon, authenticated;

create or replace function staff_owner(p_company uuid) returns bigint language plpgsql security definer set search_path = public as $$
declare v_n bigint;
begin
  v_n := cloud_cmd_begin(p_company, 'expenses', null);           -- login, company active, one command at a time per company
  if not exists (select 1 from memberships where company_id = p_company and user_id = auth.uid() and status = 'active' and role = 'owner') then
    raise exception 'NOT_ALLOWED: only the owner can pay salaries and advances' using errcode = '42501';
  end if;
  return v_n;
end $$;
revoke all on function staff_owner(uuid) from public, anon, authenticated;

-- one command for both: p = {requestId, kind, empId, empName, method, bankId, note, amount}            (advance)
--                        p = {requestId, kind, empId, empName, method, bankId, note, ym, gross, bonus, otherDed, advRec, detail} (salary)
create or replace function staff_pay_create(p_company uuid, p jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_n bigint := staff_owner(p_company); v_req uuid; old staff_pay%rowtype; v_today date; v_kind text := p ->> 'kind';
  v_emp text := btrim(coalesce(p ->> 'empId', '')); v_name text := left(btrim(coalesce(p ->> 'empName', '')), 80); v_note text := left(btrim(coalesce(p ->> 'note', '')), 300);
  v_method text := coalesce(p ->> 'method', 'cash'); v_acc text; v_ym text; v_gross numeric := 0; v_bonus numeric := 0; v_ded numeric := 0; v_rec numeric := 0;
  v_amt numeric; v_earned numeric; v_id uuid := gen_random_uuid(); v_exp uuid := gen_random_uuid(); v_seq int; v_no text; v_title text; v_now text; v_doc jsonb; v_lines jsonb; v_entry jsonb;
begin
  begin v_req := (p ->> 'requestId')::uuid; exception when others then v_req := null; end;
  if v_req is null then raise exception 'VALIDATION: requestId is required'; end if;
  select * into old from staff_pay where company_id = p_company and request_id = v_req;
  if found then return jsonb_build_object('id', old.id, 'no', old.no, 'repeat', true); end if;
  if v_kind is null or v_kind not in ('advance', 'salary') then raise exception 'VALIDATION: advance or salary?'; end if;
  if v_emp = '' or v_name = '' then raise exception 'VALIDATION: select an employee'; end if;
  perform accounting_ensure(p_company);
  v_today := company_today(p_company);
  perform money_open(p_company, v_today);

  if v_kind = 'advance' then
    v_amt := product_num(p ->> 'amount', 'Amount', 2);
    if v_amt is null or v_amt <= 0 then raise exception 'VALIDATION: enter a valid amount'; end if;
  else
    v_ym := p ->> 'ym';
    if v_ym is null or v_ym !~ '^\d{4}-(0[1-9]|1[0-2])$' then raise exception 'VALIDATION: select the month'; end if;
    if v_ym > to_char(v_today, 'YYYY-MM') then raise exception 'VALIDATION: a future month can not be paid yet'; end if;
    v_gross := coalesce(product_num(p ->> 'gross', 'Salary', 2), 0); v_bonus := coalesce(product_num(p ->> 'bonus', 'Bonus', 2), 0);
    v_ded := coalesce(product_num(p ->> 'otherDed', 'Deduction', 2), 0); v_rec := coalesce(product_num(p ->> 'advRec', 'Advance recovery', 2), 0);
    if least(v_gross, v_bonus, v_ded, v_rec) < 0 then raise exception 'VALIDATION: amounts can not be negative'; end if;
    v_earned := v_gross + v_bonus - v_ded; v_amt := v_earned - v_rec;
    if v_earned <= 0 then raise exception 'VALIDATION: there is no salary to pay'; end if;
    if v_amt < 0 then raise exception 'VALIDATION: the deductions are more than the salary'; end if;
    if v_rec > staff_adv_open(p_company, v_emp) then raise exception 'VALIDATION: the advance to recover is more than the outstanding advance'; end if;
    if exists (select 1 from staff_pay where company_id = p_company and emp_id = v_emp and ym = v_ym and kind = 'salary' and status = 'posted') then
      raise exception 'VALIDATION: the salary of this month is already paid for this employee';
    end if;
  end if;

  v_acc := money_acc(v_method, p ->> 'bankId');
  if v_amt > 0 then perform money_name(p_company, v_acc); end if;
  select coalesce(max(seq), 0) + 1 into v_seq from staff_pay where company_id = p_company and kind = v_kind;
  v_no := case v_kind when 'advance' then 'ADV-' else 'SAL-' end || lpad(v_seq::text, greatest(4, length(v_seq::text)), '0');
  v_title := case v_kind when 'advance' then 'Salary Advance' else 'Salary' end;
  v_now := to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  insert into staff_pay (id, company_id, request_id, kind, seq, no, emp_id, emp_name, ym, gross, bonus, other_ded, adv_rec, amount, method, bank_id, doc_date, created_by)
    values (v_id, p_company, v_req, v_kind, v_seq, v_no, v_emp, v_name, v_ym, v_gross, v_bonus, v_ded, v_rec, v_amt, v_method, case when v_method = 'bank' then v_acc end, v_today, auth.uid());

  if v_amt > 0 then
    perform money_move(p_company, v_acc, 'out', v_amt, 'Expense', v_title || ' — ' || v_name, v_note, 'expense-' || v_exp, v_today, v_n);
    perform money_must_cover(p_company, v_acc);
    -- the expense list the screens (and their reports) read
    perform cloud_cmd_put(p_company, 'expenses', v_exp::text, jsonb_build_object('id', v_exp::text, 'serverRef', true, 'staffRef', true, 'no', v_no, 'title', v_title, 'note', v_note,
      'method', v_method, 'bankId', case when v_method = 'bank' then v_acc end, 'bankName', case when v_method = 'bank' then money_name(p_company, v_acc) end, 'amount', v_amt,
      'vendor', v_name, 'refText', v_no || coalesce(' (' || v_ym || ')', ''), 'date', v_today::text, 'createdAt', v_now), auth.uid(), v_n);
  end if;

  if v_kind = 'advance' then
    v_lines := jsonb_build_array(jsonb_build_object('account', 'staff_advances', 'debit', v_amt, 'party', v_emp));
  else
    v_lines := jsonb_build_array(jsonb_build_object('account', 'salaries', 'debit', v_earned, 'party', v_emp));
    if v_rec > 0 then v_lines := v_lines || jsonb_build_object('account', 'staff_advances', 'credit', v_rec, 'party', v_emp); end if;
  end if;
  if v_amt > 0 then
    v_lines := v_lines || jsonb_build_object('account', case when v_method = 'cash' then 'cash' else 'bank' end, 'credit', v_amt, 'party', case when v_method = 'bank' then v_acc end);
  end if;
  v_entry := journal_post(p_company, jsonb_build_object('date', v_today, 'memo', v_title || ' ' || v_no || ' - ' || v_name, 'source_type', 'staff_pay', 'source_id', v_id::text, 'lines', v_lines));
  update staff_pay set entry_id = (v_entry ->> 'id')::uuid where id = v_id;

  v_doc := jsonb_build_object('id', v_id::text, 'serverRef', true, 'no', v_no, 'empId', v_emp, 'empName', v_name, 'method', v_method, 'bankId', case when v_method = 'bank' then v_acc end,
    'bankName', case when v_method = 'bank' and v_amt > 0 then money_name(p_company, v_acc) else '' end, 'note', v_note, 'date', v_today::text, 'createdAt', v_now,
    'expenseId', case when v_amt > 0 then v_exp::text end);
  if v_kind = 'advance' then v_doc := v_doc || jsonb_build_object('amount', v_amt);
  else v_doc := coalesce(p -> 'detail', '{}'::jsonb) || v_doc || jsonb_build_object('ym', v_ym, 'gross', v_gross, 'bonus', v_bonus, 'otherDed', v_ded, 'advRec', v_rec, 'net', v_amt);
  end if;
  perform cloud_cmd_put(p_company, case v_kind when 'advance' then 'staff_advances' else 'staff_salaries' end, v_id::text, v_doc, auth.uid(), v_n);
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail) values (p_company, auth.uid(), 'staff.' || v_kind, 'staff_pay', v_id, jsonb_build_object('no', v_no, 'amount', v_amt));
  return jsonb_build_object('id', v_id, 'no', v_no, 'repeat', false);
end $$;

create or replace function staff_pay_cancel(p_company uuid, p_id uuid, p_reason text) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_n bigint := staff_owner(p_company); h staff_pay%rowtype; v_coll text; d jsonb; e jsonb; v_exp text; v_now text;
begin
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'VALIDATION: write the reason'; end if;
  select * into h from staff_pay where company_id = p_company and id = p_id for update;
  if not found then raise exception 'NOT_FOUND: this entry does not exist'; end if;
  if h.status <> 'posted' then raise exception 'VALIDATION: this entry is already cancelled'; end if;
  perform money_open(p_company, h.doc_date);
  if h.kind = 'advance' and staff_adv_open(p_company, h.emp_id) - h.amount < 0 then
    raise exception 'VALIDATION: part of this advance was already recovered from a salary. Cancel that salary first.';
  end if;
  v_coll := case h.kind when 'advance' then 'staff_advances' else 'staff_salaries' end;
  v_now := to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  select data into d from cloud_docs where company_id = p_company and coll = v_coll and id = p_id::text and not deleted;
  v_exp := d ->> 'expenseId';
  if h.entry_id is not null then perform journal_reverse(p_company, h.entry_id); end if;
  if v_exp is not null then
    perform money_remove(p_company, 'expense-' || v_exp, v_n);
    select data into e from cloud_docs where company_id = p_company and coll = 'expenses' and id = v_exp and not deleted;
    perform cloud_cmd_del(p_company, 'expenses', v_exp, auth.uid(), v_n);
    perform cloud_cmd_put(p_company, 'cancelled_expenses', v_exp, coalesce(e, '{}'::jsonb) || jsonb_build_object('cancelled', true, 'cancelReason', btrim(p_reason), 'cancelledAt', v_now), auth.uid(), v_n);
  end if;
  perform cloud_cmd_put(p_company, v_coll, p_id::text, coalesce(d, '{}'::jsonb) || jsonb_build_object('cancelled', true, 'cancelReason', btrim(p_reason), 'cancelledAt', v_now), auth.uid(), v_n);
  update staff_pay set status = 'cancelled', cancel_reason = btrim(p_reason) where id = p_id;
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail) values (p_company, auth.uid(), 'staff.cancel', 'staff_pay', p_id, jsonb_build_object('no', h.no, 'amount', h.amount, 'reason', btrim(p_reason)));
  return jsonb_build_object('id', p_id, 'status', 'cancelled');
end $$;

do $$ declare f text; begin
  foreach f in array array['staff_pay_create(uuid,jsonb)', 'staff_pay_cancel(uuid,uuid,text)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

-- the browser can no longer write these two lists (nobody, the owner included)
create or replace function cloud_no_staff_money(p_coll text) returns void language plpgsql immutable set search_path = public as $$
begin
  if p_coll in ('staff_advances', 'staff_salaries') then raise exception 'LOCKED: % can only be changed by the server', p_coll using errcode = '42501'; end if;
end $$;
revoke all on function cloud_no_staff_money(text) from public, anon, authenticated;
do $patch$
declare v text := pg_get_functiondef('cloud_commit(uuid,uuid,jsonb)'::regprocedure); a text := 'perform cloud_write_guard(';
begin
  if position('cloud_no_staff_money' in v) > 0 then return; end if;
  if (length(v) - length(replace(v, a, ''))) / length(a) <> 1 then raise exception 'cloud_commit anchor not found exactly once'; end if;
  execute replace(v, a, 'perform cloud_no_staff_money(v_coll);
    ' || a);
end $patch$;
