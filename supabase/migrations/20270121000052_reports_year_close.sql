-- 0052: Trial Balance / P&L / Balance Sheet from the journal, and year closing. Needs 0001-0051. Safe to run twice.
create index if not exists journal_lines_report on journal_lines (company_id, entry_date, account_id);

create table if not exists year_closes (
  company_id uuid not null references companies(id) on delete cascade,
  year_end date not null,
  entry_id uuid,
  profit numeric(16,2) not null,
  closed_by uuid not null,
  closed_at timestamptz not null default now(),
  reopened_at timestamptz,
  reason text
);
create unique index if not exists year_closes_live on year_closes (company_id, year_end) where reopened_at is null;
alter table year_closes enable row level security;
revoke all on year_closes from public, anon, authenticated;

create or replace function acc_report(p_company uuid, p_from date, p_to date) returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if perm_level(p_company, 'financial', 'view') <> 'yes' or not company_is_active(p_company) then
    raise exception 'NOT_ALLOWED: you do not have permission to see the accounts' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_from > p_to then raise exception 'VALIDATION: choose a correct date range'; end if;
  return jsonb_build_object('from', p_from, 'to', p_to,
    'accounts', coalesce((select jsonb_agg(jsonb_build_object('code', a.code, 'name', a.name, 'type', a.type,
        'opening', coalesce(t.opening, 0), 'debit', coalesce(t.debit, 0), 'credit', coalesce(t.credit, 0), 'activity', coalesce(t.activity, 0)) order by a.code)
      from accounts a
      left join (select l.account_id,
                   sum(l.debit - l.credit) filter (where l.entry_date < p_from) as opening,
                   sum(l.debit) filter (where l.entry_date >= p_from) as debit,
                   sum(l.credit) filter (where l.entry_date >= p_from) as credit,
                   sum(l.debit - l.credit) filter (where l.entry_date >= p_from and j.source_type <> 'year_close') as activity
                 from journal_lines l join journal_entries j on j.id = l.entry_id
                 where l.company_id = p_company and l.entry_date <= p_to group by l.account_id) t on t.account_id = a.id
      where a.company_id = p_company and (t.account_id is not null)), '[]'::jsonb),
    'closes', coalesce((select jsonb_agg(jsonb_build_object('yearEnd', year_end, 'profit', profit) order by year_end desc)
      from year_closes where company_id = p_company and reopened_at is null), '[]'::jsonb));
end $$;

-- move every income and expense balance into Retained Earnings and lock the books up to the year end
create or replace function year_close(p_company uuid, p_year_end date) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_user uuid := lock_owner(p_company); v_lines jsonb; v_sum numeric; v_entry jsonb; v_ex uuid; l accounting_locks; v_re uuid;
begin
  perform pg_advisory_xact_lock(hashtext('year_close:' || p_company::text));
  perform accounting_ensure(p_company);
  if p_year_end is null or p_year_end >= company_today(p_company) then raise exception 'VALIDATION: the year has not ended yet'; end if;
  if exists (select 1 from year_closes where company_id = p_company and reopened_at is null and year_end >= p_year_end) then
    raise exception 'VALIDATION: this year is already closed';
  end if;
  select * into l from accounting_locks where company_id = p_company;
  if l.hard_through >= p_year_end then raise exception 'LOCKED: a hard lock already covers this date'; end if;
  select jsonb_agg(jsonb_build_object('account_id', x.account_id, 'debit', greatest(-x.bal, 0), 'credit', greatest(x.bal, 0))), sum(x.bal)
    into v_lines, v_sum
    from (select jl.account_id, sum(jl.debit - jl.credit) bal from journal_lines jl join accounts a on a.id = jl.account_id
           where jl.company_id = p_company and jl.entry_date <= p_year_end and a.type in ('income', 'expense')
           group by jl.account_id having sum(jl.debit - jl.credit) <> 0) x;
  if v_lines is null then raise exception 'VALIDATION: there is nothing to close up to this date'; end if;
  if v_sum <> 0 then
    select id into v_re from accounts where company_id = p_company and system_key = 'retained_earnings';
    v_lines := v_lines || jsonb_build_object('account_id', v_re, 'debit', greatest(v_sum, 0), 'credit', greatest(-v_sum, 0));
  end if;
  -- the closing entry itself may be dated inside an ordinary lock: a one-minute pass for this command only
  insert into lock_exceptions (company_id, user_id, scope, until_at, reason, granted_by)
    values (p_company, v_user, 'all', now() + interval '1 minute', 'year closing', v_user) returning id into v_ex;
  v_entry := journal_post(p_company, jsonb_build_object('date', p_year_end, 'memo', 'Year closing ' || p_year_end, 'source_type', 'year_close', 'source_id', p_year_end::text, 'lines', v_lines));
  update lock_exceptions set revoked_at = now() where id = v_ex;
  insert into year_closes (company_id, year_end, entry_id, profit, closed_by) values (p_company, p_year_end, (v_entry ->> 'id')::uuid, -v_sum, v_user);
  if l.locked_through is null or l.locked_through < p_year_end then perform lock_set(p_company, 'all', p_year_end, 'year closing'); end if;
  insert into audit_log (company_id, user_id, action, detail) values (p_company, v_user, 'year.close', jsonb_build_object('yearEnd', p_year_end, 'profit', -v_sum));
  return jsonb_build_object('yearEnd', p_year_end, 'profit', -v_sum);
end $$;

-- only the newest closed year; the books are reopened from the day before that year end
create or replace function year_reopen(p_company uuid, p_year_end date, p_reason text) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_user uuid := lock_owner(p_company); c year_closes%rowtype; l accounting_locks;
begin
  perform pg_advisory_xact_lock(hashtext('year_close:' || p_company::text));
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'VALIDATION: give a reason for reopening'; end if;
  select * into c from year_closes where company_id = p_company and reopened_at is null order by year_end desc limit 1;
  if not found or c.year_end <> p_year_end then raise exception 'VALIDATION: only the latest closed year can be reopened'; end if;
  select * into l from accounting_locks where company_id = p_company;
  if l.hard_through >= p_year_end then raise exception 'LOCKED: a hard lock covers this year, it can not be reopened'; end if;
  if l.locked_through >= p_year_end then perform lock_set(p_company, 'all', p_year_end - 1, p_reason); end if;
  perform journal_reverse(p_company, c.entry_id, p_year_end, 'Year reopened: ' || btrim(p_reason));
  update year_closes set reopened_at = now(), reason = btrim(p_reason) where company_id = p_company and year_end = p_year_end and reopened_at is null;
  insert into audit_log (company_id, user_id, action, detail) values (p_company, v_user, 'year.reopen', jsonb_build_object('yearEnd', p_year_end, 'reason', p_reason));
  return jsonb_build_object('yearEnd', p_year_end);
end $$;

do $$ declare f text; begin
  foreach f in array array['acc_report(uuid,date,date)', 'year_close(uuid,date)', 'year_reopen(uuid,date,text)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
