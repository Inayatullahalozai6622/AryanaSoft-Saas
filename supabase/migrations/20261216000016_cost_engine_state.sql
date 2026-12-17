-- =====================================================================
-- 0016: COSTING ENGINE, part 1 - the stock / cost STATE of an item, computed on the server (read-only)
--  A line-by-line port of the local engine (src/modules/inventory-core.jsx: fifoState + costReplay): lots from opening stock, purchase bills (with the
--  bill discount spread into the cost), dasti received and audit found; consumption by sales, dasti given, audit, purchase returns, sale returns, the damaged
--  bucket and scrapped units; FIFO or Average (cost_method_log), including the avg -> fifo re-pricing. Every number is a DOUBLE PRECISION value
--  calculated in the same order as the local code, so the answer is identical to the last digit (tests/engine compares both, with zero tolerance).
--  Nothing in the app calls it yet: this step only proves the server gives the same numbers as the local engine.
--  Needs: 0015.
-- =====================================================================
do $$ begin
  if to_regprocedure('item_save(uuid,jsonb)') is null then raise exception 'RUN MIGRATION 0015 FIRST'; end if;
end $$;

-- parseFloat(v) || 0
create or replace function fifo_num(p jsonb) returns float8 language plpgsql immutable as $$
declare m text[];
begin
  if p is null then return 0; end if;
  if jsonb_typeof(p) = 'number' then return (p #>> '{}')::float8; end if;
  if jsonb_typeof(p) = 'string' then
    m := regexp_match(p #>> '{}', '^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)');
    if m is null then return 0; end if;
    return m[1]::float8;
  end if;
  return 0;
end $$;

-- a ?? b  (null and undefined only)
create or replace function fifo_nn(a jsonb, b jsonb) returns jsonb language sql immutable as $$
  select case when a is null or jsonb_typeof(a) = 'null' then b else a end;
$$;

-- JavaScript truthiness of a JSON value
create or replace function fifo_truthy(p jsonb) returns boolean language sql immutable as $$
  select case when p is null then false
              when jsonb_typeof(p) = 'boolean' then (p #>> '{}')::boolean
              when jsonb_typeof(p) = 'number' then (p #>> '{}')::float8 <> 0
              when jsonb_typeof(p) = 'string' then (p #>> '{}') <> ''
              when jsonb_typeof(p) = 'null' then false
              else true end;
$$;

-- Math.round(v*1e6)/1e6  (ties go up, like JavaScript)
create or replace function fifo_r6(x float8) returns float8 language plpgsql immutable as $$
declare y float8 := x * 1e6; f float8;
begin f := floor(y); if y - f >= 0.5 then f := f + 1; end if; return f / 1e6; end $$;

create or replace function fifo_mget(m jsonb, k text) returns float8 language sql immutable as $$
  select coalesce((m ->> k)::float8, 0);
$$;
create or replace function fifo_mset(m jsonb, k text, v float8) returns jsonb language sql immutable as $$
  select jsonb_set(m, array[k], to_jsonb(v), true);
$$;
create or replace function fifo_madd(m jsonb, k text, delta float8) returns jsonb language sql immutable as $$
  select jsonb_set(m, array[k], to_jsonb(coalesce((m ->> k)::float8, 0) + delta), true);
$$;

-- local date of an ISO timestamp in the shop's timezone (isoToLocalDate)
create or replace function fifo_iso_local(p text, p_tz text) returns text language plpgsql stable as $$
declare t timestamptz;
begin
  if p is null or p = '' then return ''; end if;
  if length(p) <= 10 then return p; end if;
  begin t := p::timestamptz; exception when others then return left(p, 10); end;
  return (t at time zone p_tz)::date::text;
end $$;

-- costMethodAt(date, log)
create or replace function fifo_method_at(p_date text, p_log jsonb) returns text language plpgsql immutable as $$
declare m text := 'fifo'; e jsonb;
begin
  for e in select * from jsonb_array_elements(coalesce(p_log, '[]'::jsonb)) loop
    if (e ->> 'effective') collate "C" <= coalesce(p_date, '') then m := e ->> 'method'; else exit; end if;
  end loop;
  return m;
end $$;

-- takes q units off the TAIL (newest lot first) of an allocation: returns {got: [...], stack: [...]}  (fifoTailTaker)
create or replace function fifo_take(p_stack jsonb, p_q float8) returns jsonb language plpgsql immutable set extra_float_digits = 3 as $$
declare st jsonb := coalesce(p_stack, '[]'::jsonb); need float8 := p_q; i int; t float8; q float8; got jsonb := '[]'::jsonb; g jsonb;
begin
  i := jsonb_array_length(st) - 1;
  while i >= 0 and need > 1e-7 loop
    q := fifo_num(st -> i -> 'qty');
    t := least(q, need);
    if t > 0 then
      st := jsonb_set(st, array[i::text, 'qty'], to_jsonb(q - t));
      need := need - t;
      g := jsonb_build_object('lotId', st -> i -> 'lotId', 'qty', t);
      if (st -> i) ? 'cost' then g := g || jsonb_build_object('cost', st -> i -> 'cost'); end if;
      got := got || jsonb_build_array(g);
    end if;
    i := i - 1;
  end loop;
  return jsonb_build_object('got', got, 'stack', st);
end $$;

-- addLot: lots with the same id (two lines of one purchase bill) are merged with a weighted cost
create or replace function fifo_add_lot(p_lots jsonb, l jsonb) returns jsonb language plpgsql immutable set extra_float_digits = 3 as $$
declare id text := l ->> 'id'; o jsonb; tq float8; lq float8 := fifo_num(l -> 'qty'); lc float8 := fifo_num(l -> 'cost'); oq float8; oc float8; ex text;
begin
  if not (lq > 0) then return p_lots; end if;
  o := p_lots -> id;
  if o is not null then
    oq := fifo_num(o -> 'qty'); oc := fifo_num(o -> 'cost');
    tq := oq + lq;
    o := o || jsonb_build_object('cost', (oc * oq + lc * lq) / tq, 'qty', tq);
    ex := coalesce(l ->> 'expiry', '');
    if ex <> '' and (coalesce(o ->> 'expiry', '') = '' or ex collate "C" < (o ->> 'expiry')) then o := o || jsonb_build_object('expiry', ex); end if;
    return jsonb_set(p_lots, array[id], o);
  end if;
  return jsonb_set(p_lots, array[id], l || jsonb_build_object('qty', lq, 'cost', lc, 'purRet', 0, 'sold', 0, 'other', 0, 'dmgIn', 0, 'pDmg', 0, 'sDmg', 0, 'scrap', 0));
end $$;

-- costReplay: the event replay used when the cost log contains an Average period.  p_lots = the sorted lots (with remaining / dmgHeld),
-- p_cons = consumers, p_ret = sale returns (already sorted), p_log = cost log, p_dasti_in = dasti received.
create or replace function fifo_cost_replay(p_company uuid, p_item text, p_lots jsonb, p_cons jsonb, p_ret jsonb, p_log jsonb, p_dasti_in jsonb, p_today text)
returns jsonb language plpgsql stable security definer set search_path = public set extra_float_digits = 3 as $$
declare
  EPS constant float8 := 1e-7;
  ev jsonb := '[]'::jsonb; evseq int := 0;
  e jsonb; l jsonb; c jsonb; d jsonb; r jsonb; x jsonb; a jsonb; it jsonb; pr record; sc record; alloc jsonb; g jsonb; back jsonb; k text;
  lot_cost jsonb := '{}'::jsonb; orig jsonb := '{}'::jsonb; rem jsonb := '{}'::jsonb; dmg jsonb := '{}'::jsonb;
  o_sale jsonb := '{}'::jsonb; o_ret jsonb := '{}'::jsonb; o_audit jsonb := '{}'::jsonb; o_scrap jsonb := '{}'::jsonb; o_unit jsonb := '{}'::jsonb; o_ev jsonb := '{}'::jsonb;
  unit_by_lot jsonb := '{}'::jsonb; takers jsonb := '{}'::jsonb;
  vv float8 := 0; qq float8 := 0; last_avg float8 := 0; last_in float8; has_last_in boolean := false; cur_m text := 'fifo';
  m text; key text; cost float8; q float8; u float8; ul jsonb; value float8; dl float8; dq float8; dd float8; avg float8; cc float8; ids text[]; i int; st jsonb; tk jsonb; c0 jsonb; lotid text; t text;
  has_c0 boolean; b jsonb; idk text; nn int; evs jsonb;
begin
  -- ---- events ----
  for l in select * from jsonb_array_elements(p_lots) loop
    ev := ev || jsonb_build_array(jsonb_build_object('t', coalesce(nullif(l ->> 'createdAt', ''), l ->> 'date', ''), 'p', 0, 's', evseq, 'type', 'in', 'lot', l)); evseq := evseq + 1;
  end loop;
  for d in select * from jsonb_array_elements(coalesce(p_dasti_in, '[]'::jsonb)) loop
    if fifo_num(d -> 'returned') > 0 then
      ev := ev || jsonb_build_array(jsonb_build_object('t', coalesce(nullif(d ->> 'createdAt', ''), d ->> 'date', ''), 'p', 1, 's', evseq, 'type', 'dret', 'lotId', 'D|' || (d ->> 'id'), 'q', fifo_num(d -> 'returned'))); evseq := evseq + 1;
    end if;
  end loop;
  for c in select * from jsonb_array_elements(p_cons) loop
    if c -> 'alloc' is null or jsonb_typeof(c -> 'alloc') <> 'array' or jsonb_array_length(c -> 'alloc') = 0 then continue; end if;
    alloc := c -> 'alloc';
    if c ->> 'kind' = 'dasti' and fifo_num(c -> 'returned') > 0 then      -- net of what came back
      back := fifo_take(c -> 'alloc', fifo_num(c -> 'returned')) -> 'got';
      g := '[]'::jsonb;   -- ordered {lotId, qty}
      for a in select * from jsonb_array_elements(c -> 'alloc') loop
        idk := a ->> 'lotId';
        if exists (select 1 from jsonb_array_elements(g) z where z ->> 'lotId' = idk) then
          select jsonb_agg(case when z ->> 'lotId' = idk then jsonb_build_object('lotId', idk, 'qty', fifo_num(z -> 'qty') + fifo_num(a -> 'qty')) else z end) into g from jsonb_array_elements(g) z;
        else g := g || jsonb_build_array(jsonb_build_object('lotId', idk, 'qty', fifo_num(a -> 'qty'))); end if;
      end loop;
      for b in select * from jsonb_array_elements(back) loop
        select jsonb_agg(case when z ->> 'lotId' = b ->> 'lotId' then jsonb_build_object('lotId', z ->> 'lotId', 'qty', fifo_num(z -> 'qty') - fifo_num(b -> 'qty')) else z end) into g from jsonb_array_elements(g) z;
      end loop;
      select coalesce(jsonb_agg(z), '[]'::jsonb) into alloc from jsonb_array_elements(g) z where fifo_num(z -> 'qty') > EPS;
    end if;
    ev := ev || jsonb_build_array(jsonb_build_object('t', coalesce(nullif(c ->> 'createdAt', ''), c ->> 'date', ''), 'p', 3, 's', evseq, 'type', 'out', 'c', c, 'alloc', alloc)); evseq := evseq + 1;
  end loop;
  for r in select * from jsonb_array_elements(p_ret) loop
    ev := ev || jsonb_build_array(jsonb_build_object('t', coalesce(nullif(r ->> 'createdAt', ''), r ->> 'date', ''), 'p', 2, 's', evseq, 'type', 'ret', 'r', r)); evseq := evseq + 1;
  end loop;
  for pr in select data from cloud_docs where company_id = p_company and coll = 'purchase_returns' and not deleted
              and (data -> 'items') @> jsonb_build_array(jsonb_build_object('itemId', p_item)) order by seq loop
    for it in select * from jsonb_array_elements(coalesce(pr.data -> 'items', '[]'::jsonb)) loop
      if it ->> 'itemId' is distinct from p_item then continue; end if;
      ev := ev || jsonb_build_array(jsonb_build_object('t', coalesce(nullif(pr.data ->> 'createdAt', ''), pr.data ->> 'date', ''), 'p', 4, 's', evseq, 'type', 'pr', 'r', pr.data, 'it', it)); evseq := evseq + 1;
    end loop;
  end loop;
  for sc in select data from cloud_docs where company_id = p_company and coll = 'damaged_scraps' and not deleted and data ->> 'itemId' = p_item order by seq loop
    ev := ev || jsonb_build_array(jsonb_build_object('t', coalesce(nullif(sc.data ->> 'createdAt', ''), sc.data ->> 'date', ''), 'p', 5, 's', evseq, 'type', 'scrap', 'x', sc.data)); evseq := evseq + 1;
  end loop;
  select coalesce(jsonb_agg(z order by (z ->> 't') collate "C", (z ->> 'p')::int, (z ->> 's')::int), '[]'::jsonb) into evs from jsonb_array_elements(ev) z;

  -- ---- replay ----
  for e in select * from jsonb_array_elements(evs) loop
    if e ->> 'type' = 'in' then
      l := e -> 'lot'; cc := fifo_num(l -> 'cost');
      if l ->> 'kind' = 'audit' then
        if qq > EPS then cc := vv / qq; elsif has_last_in then cc := last_in; end if;     -- "found" stock comes in at the average cost on hand
      else last_in := cc; has_last_in := true; end if;
      orig := fifo_mset(orig, l ->> 'id', cc); lot_cost := fifo_mset(lot_cost, l ->> 'id', cc);
      rem := fifo_mset(rem, l ->> 'id', fifo_mget(rem, l ->> 'id') + fifo_num(l -> 'qty'));
      vv := vv + fifo_num(l -> 'qty') * cc; qq := qq + fifo_num(l -> 'qty');
      if qq > EPS then last_avg := vv / qq; end if;
      continue;
    end if;
    if e ->> 'type' = 'dret' then
      u := coalesce((lot_cost ->> (e ->> 'lotId'))::float8, 0);
      rem := fifo_mset(rem, e ->> 'lotId', fifo_mget(rem, e ->> 'lotId') - fifo_num(e -> 'q'));
      vv := vv - fifo_num(e -> 'q') * u; qq := qq - fifo_num(e -> 'q');
      continue;
    end if;
    if e ->> 'type' = 'out' then
      c := e -> 'c'; m := fifo_method_at(c ->> 'date', p_log);
      if m <> cur_m then   -- bump(m)
        if cur_m = 'avg' and m = 'fifo' then
          avg := case when qq > EPS then vv / qq else last_avg end;
          for k in select jsonb_object_keys(lot_cost) loop
            if fifo_mget(rem, k) + fifo_mget(dmg, k) > EPS then lot_cost := fifo_mset(lot_cost, k, avg); end if;
          end loop;
        end if;
        cur_m := m;
      end if;
      key := case when c ->> 'kind' = 'sale' then (c ->> 'docId') || case when fifo_truthy(c -> 'dmg') then '|d' else '' end
                  when c ->> 'kind' = 'dasti' then 'D|' || (c ->> 'docId') else c ->> 'docId' end;
      alloc := e -> 'alloc';
      if c ->> 'kind' = 'auditDmg' then
        cost := 0; q := 0;
        for a in select * from jsonb_array_elements(alloc) loop
          rem := fifo_mset(rem, a ->> 'lotId', fifo_mget(rem, a ->> 'lotId') - fifo_num(a -> 'qty'));
          dmg := fifo_mset(dmg, a ->> 'lotId', fifo_mget(dmg, a ->> 'lotId') + fifo_num(a -> 'qty'));
        end loop;
        for a in select * from jsonb_array_elements(alloc) loop
          u := case when m = 'avg' then (case when qq > EPS then vv / qq else last_avg end) else coalesce((lot_cost ->> (a ->> 'lotId'))::float8, 0) end;
          cost := cost + fifo_num(a -> 'qty') * u;
        end loop;
        q := 0; for a in select * from jsonb_array_elements(alloc) loop q := q + fifo_num(a -> 'qty'); end loop;
        o_ev := fifo_mset(o_ev, 'audD|' || (c ->> 'docId'), case when q > 0 then cost / q else 0 end);
        continue;
      end if;
      cost := 0; q := 0; ul := '{}'::jsonb;
      for a in select * from jsonb_array_elements(alloc) loop
        u := case when m = 'avg' then (case when qq > EPS then vv / qq else last_avg end) else coalesce((lot_cost ->> (a ->> 'lotId'))::float8, 0) end;
        ul := fifo_mset(ul, a ->> 'lotId', u);
        cost := cost + fifo_num(a -> 'qty') * u; q := q + fifo_num(a -> 'qty');
        if c ->> 'kind' = 'sale' and fifo_truthy(c -> 'dmg') then dmg := fifo_mset(dmg, a ->> 'lotId', fifo_mget(dmg, a ->> 'lotId') - fifo_num(a -> 'qty'));
        else rem := fifo_mset(rem, a ->> 'lotId', fifo_mget(rem, a ->> 'lotId') - fifo_num(a -> 'qty')); end if;
      end loop;
      vv := vv - cost; qq := qq - q;
      if c ->> 'kind' = 'sale' then
        unit_by_lot := jsonb_set(unit_by_lot, array[key], ul, true);
        o_sale := fifo_mset(o_sale, c ->> 'docId', fifo_mget(o_sale, c ->> 'docId') + cost);
        o_unit := fifo_mset(o_unit, key, case when q > 0 then cost / q else 0 end);
        if fifo_truthy(c -> 'dmg') then o_ev := fifo_mset(o_ev, 'sale|' || key, case when q > 0 then cost / q else 0 end); end if;
      elsif c ->> 'kind' = 'dasti' then o_unit := fifo_mset(o_unit, key, case when q > 0 then cost / q else 0 end);
      elsif c ->> 'kind' = 'audit' then o_audit := fifo_mset(o_audit, c ->> 'docId', cost); end if;
      continue;
    end if;
    if e ->> 'type' = 'ret' then
      r := e -> 'r';
      c0 := null;
      select z into c0 from jsonb_array_elements(p_cons) z where z ->> 'kind' = 'sale' and z ->> 'docId' = r ->> 'billId' limit 1;
      if c0 is null or c0 -> 'alloc' is null or jsonb_typeof(c0 -> 'alloc') = 'null' then continue; end if;
      key := (c0 ->> 'docId') || case when fifo_truthy(c0 -> 'dmg') then '|d' else '' end;
      ul := unit_by_lot -> key; if ul is null then continue; end if;
      if takers -> (r ->> 'billId') is null then takers := jsonb_set(takers, array[r ->> 'billId'], coalesce(c0 -> 'alloc', '[]'::jsonb), true); end if;
      tk := fifo_take(takers -> (r ->> 'billId'), fifo_num(r -> 'qty'));
      takers := jsonb_set(takers, array[r ->> 'billId'], tk -> 'stack', true);
      value := 0; dl := case when fifo_truthy(c0 -> 'dmg') then 0 else fifo_num(r -> 'dmg') end;
      for b in select * from jsonb_array_elements(tk -> 'got') loop
        lotid := b ->> 'lotId';
        u := coalesce((ul ->> lotid)::float8, (lot_cost ->> lotid)::float8, 0);
        value := value + fifo_num(b -> 'qty') * u;
        if fifo_truthy(c0 -> 'dmg') then dmg := fifo_mset(dmg, lotid, fifo_mget(dmg, lotid) + fifo_num(b -> 'qty'));
        else rem := fifo_mset(rem, lotid, fifo_mget(rem, lotid) + fifo_num(b -> 'qty')); end if;
        dq := least(fifo_num(b -> 'qty'), dl);
        if dq > 0 then rem := fifo_mset(rem, lotid, fifo_mget(rem, lotid) - dq); dmg := fifo_mset(dmg, lotid, fifo_mget(dmg, lotid) + dq); dl := dl - dq; end if;
      end loop;
      vv := vv + value; qq := qq + fifo_num(r -> 'qty');
      if qq > EPS then last_avg := vv / qq; end if;
      o_ret := fifo_mset(o_ret, r ->> 'id', value);
      if fifo_num(r -> 'dmg') > 0 then o_ev := fifo_mset(o_ev, 'ret|' || (r ->> 'id'), case when fifo_num(r -> 'qty') > 0 then value / fifo_num(r -> 'qty') else 0 end); end if;
      continue;
    end if;
    if e ->> 'type' = 'pr' then
      r := e -> 'r'; it := e -> 'it'; idk := 'P|' || (r ->> 'billId'); m := fifo_method_at(r ->> 'date', p_log);
      if m <> cur_m then
        if cur_m = 'avg' and m = 'fifo' then
          avg := case when qq > EPS then vv / qq else last_avg end;
          for k in select jsonb_object_keys(lot_cost) loop
            if fifo_mget(rem, k) + fifo_mget(dmg, k) > EPS then lot_cost := fifo_mset(lot_cost, k, avg); end if;
          end loop;
        end if;
        cur_m := m;
      end if;
      q := fifo_num(it -> 'returnQty');
      if q <= 0 or (orig -> idk) is null then continue; end if;
      dq := least(q, fifo_num(it -> 'dmgQty')); dd := least(dq, fifo_num(it -> 'dmgDirect'));
      rem := fifo_mset(rem, idk, fifo_mget(rem, idk) - (q - dq + dd));
      dmg := fifo_mset(dmg, idk, fifo_mget(dmg, idk) - (dq - dd));
      u := case when m = 'avg' then (orig ->> idk)::float8 else coalesce((lot_cost ->> idk)::float8, 0) end;
      vv := vv - q * u; qq := qq - q; o_ev := fifo_mset(o_ev, 'pr|' || (r ->> 'id'), u);
      continue;
    end if;
    if e ->> 'type' = 'scrap' then
      x := e -> 'x'; m := fifo_method_at(x ->> 'date', p_log);
      if m <> cur_m then
        if cur_m = 'avg' and m = 'fifo' then
          avg := case when qq > EPS then vv / qq else last_avg end;
          for k in select jsonb_object_keys(lot_cost) loop
            if fifo_mget(rem, k) + fifo_mget(dmg, k) > EPS then lot_cost := fifo_mset(lot_cost, k, avg); end if;
          end loop;
        end if;
        cur_m := m;
      end if;
      cost := 0; q := 0;
      for a in select * from jsonb_array_elements(coalesce(x -> 'lots', '[]'::jsonb)) loop
        u := case when m = 'avg' then (case when qq > EPS then vv / qq else last_avg end) else coalesce((lot_cost ->> (a ->> 'lotId'))::float8, 0) end;
        cost := cost + fifo_num(a -> 'qty') * u; q := q + fifo_num(a -> 'qty');
        dmg := fifo_mset(dmg, a ->> 'lotId', fifo_mget(dmg, a ->> 'lotId') - fifo_num(a -> 'qty'));
      end loop;
      vv := vv - cost; qq := qq - q; o_scrap := fifo_mset(o_scrap, x ->> 'id', cost);
      o_ev := fifo_mset(o_ev, 'scrap|' || (x ->> 'id'), case when q > 0 then cost / q else 0 end);
    end if;
  end loop;
  -- bump(methodOf(today)): the valuation of what is on hand follows the method in force today
  m := fifo_method_at(p_today, p_log);
  if m <> cur_m then
    if cur_m = 'avg' and m = 'fifo' then
      avg := case when qq > EPS then vv / qq else last_avg end;
      for k in select jsonb_object_keys(lot_cost) loop
        if fifo_mget(rem, k) + fifo_mget(dmg, k) > EPS then lot_cost := fifo_mset(lot_cost, k, avg); end if;
      end loop;
    end if;
    cur_m := m;
  end if;
  return jsonb_build_object('@vv@', vv, '@qq@', qq, 'avg', case when qq > EPS then vv / qq else last_avg end, 'lotCost', lot_cost, 'finalM', cur_m,
                            'saleCost', o_sale, 'retCost', o_ret, 'auditCost', o_audit, 'scrapCost', o_scrap, 'unitByKey', o_unit, 'evUnit', o_ev);
end $$;

-- fifoState(itemId, asOn): the stock / cost state of ONE item.  p_today = today's date in the shop (the method in force today); p_tz = the shop's timezone.
create or replace function cloud_fifo_state(p_company uuid, p_item text, p_as_on text default null, p_today text default null, p_tz text default null)
returns jsonb language plpgsql stable security definer set search_path = public set extra_float_digits = 3 as $$
declare
  EPS constant float8 := 1e-7;
  v_asof text := nullif(p_as_on, '');
  v_today text := coalesce(p_today, company_today(p_company)::text);
  v_tz text := coalesce(p_tz, (select settings ->> 'timezone' from companies where id = p_company), 'Asia/Kabul');
  v_inv jsonb; v_odate text; v_log jsonb; v_has_avg boolean;
  lots jsonb := '{}'::jsonb;
  b jsonb; it jsonb; d jsonb; mv jsonb; r jsonb; x jsonb; a jsonb; c jsonb; bd record; l jsonb;
  sub float8; factor float8; qq float8; q float8; dq float8; dd float8; cc float8; dl float8; cost float8; take jsonb; got jsonb; back jsonb; gb jsonb; lotid text; idk text; k text;
  dasti jsonb := '[]'::jsonb; ret_by_bill jsonb := '{}'::jsonb; ret_list jsonb := '[]'::jsonb; cons jsonb := '[]'::jsonb; unalloc jsonb := '[]'::jsonb; issues jsonb := '[]'::jsonb;
  sale_cost jsonb := '{}'::jsonb; sale_ret_cost jsonb := '{}'::jsonb; takers jsonb := '{}'::jsonb; gross jsonb; c0 jsonb; stk jsonb; lt jsonb;
  arr jsonb; remn float8; dmgh float8; stock float8 := 0; val float8 := 0; dstock float8 := 0; dval float8 := 0; next_cost float8; avg_cost float8; stock_value float8; dmg_val float8;
  open_first float8; has_open boolean := false; last_cost float8; n int; rp jsonb; out_lots jsonb; ex jsonb; seg boolean;
begin
  -- the item
  select data into v_inv from cloud_docs where company_id = p_company and coll = 'inventory' and id = p_item and not deleted;
  v_inv := coalesce(v_inv, '{}'::jsonb);
  -- the cost method log
  select coalesce(jsonb_agg(e.data order by (e.data ->> 'effective') collate "C", e.seq), '[]'::jsonb) into v_log
    from cloud_docs e where e.company_id = p_company and e.coll = 'cost_method_log' and not e.deleted and coalesce(e.data ->> 'effective', '') <> '' and coalesce(e.data ->> 'method', '') <> '';
  v_has_avg := exists (select 1 from jsonb_array_elements(v_log) z where z ->> 'method' = 'avg');

  -- ---- lots ----
  if fifo_num(v_inv -> 'openingStock') > 0 then
    v_odate := coalesce(nullif(fifo_iso_local(v_inv ->> 'createdAt', v_tz), ''), '1970-01-01');
    if v_asof is null or v_odate collate "C" <= v_asof then
      lots := fifo_add_lot(lots, jsonb_build_object('id', 'O|' || p_item, 'kind', 'opening', 'srcId', p_item, 'srcNo', 'Opening', 'date', v_odate,
                'createdAt', coalesce(v_inv ->> 'createdAt', ''), 'qty', fifo_num(v_inv -> 'openingStock'), 'cost', fifo_num(v_inv -> 'openingCost'), 'expiry', coalesce(nullif(v_inv ->> 'openingExpiry', ''), '')));
    end if;
  end if;
  for bd in select data from cloud_docs where company_id = p_company and coll = 'bills' and not deleted
              and (data -> 'items') @> jsonb_build_array(jsonb_build_object('itemId', p_item)) order by seq loop
    b := bd.data;
    if not (v_asof is null or coalesce(b ->> 'date', '') collate "C" <= v_asof) then continue; end if;
    if b ->> 'type' = 'purchase' then
      sub := 0;
      for it in select * from jsonb_array_elements(coalesce(b -> 'items', '[]'::jsonb)) loop
        sub := sub + fifo_num(it -> 'qty') * fifo_num(fifo_nn(it -> 'cp', it -> 'rate'));
      end loop;
      factor := case when sub > 0 then greatest(0, 1 - least(fifo_num(b -> 'discAmt'), sub) / sub) else 1 end;
      for it in select * from jsonb_array_elements(coalesce(b -> 'items', '[]'::jsonb)) loop
        if it ->> 'itemId' is distinct from p_item then continue; end if;
        lots := fifo_add_lot(lots, jsonb_build_object('id', 'P|' || (b ->> 'id'), 'kind', 'purchase', 'srcId', b ->> 'id', 'srcNo', b ->> 'no', 'date', b ->> 'date',
                  'createdAt', coalesce(nullif(b ->> 'createdAt', ''), b ->> 'date'), 'qty', fifo_num(it -> 'qty'), 'cost', fifo_num(fifo_nn(it -> 'cp', it -> 'rate')) * factor,
                  'expiry', coalesce(nullif(it ->> 'expiry', ''), '')));
      end loop;
    end if;
  end loop;
  -- dasti (stock) of this item
  select coalesce(jsonb_agg(z.data order by z.seq), '[]'::jsonb) into dasti from cloud_docs z
   where z.company_id = p_company and z.coll = 'dasti' and not z.deleted and z.data ->> 'kind' = 'stock' and z.data ->> 'itemId' = p_item
     and (v_asof is null or coalesce(z.data ->> 'date', '') collate "C" <= v_asof);
  for d in select * from jsonb_array_elements(dasti) loop
    if d ->> 'direction' = 'in' then
      lots := fifo_add_lot(lots, jsonb_build_object('id', 'D|' || (d ->> 'id'), 'kind', 'dasti', 'srcId', d ->> 'id', 'srcNo', d ->> 'refNo', 'date', d ->> 'date',
                'createdAt', coalesce(nullif(d ->> 'createdAt', ''), d ->> 'date'), 'qty', fifo_num(d -> 'qty'), 'cost', fifo_num(d -> 'lotCost')));
    end if;
  end loop;
  -- audit movements of this item
  for bd in select data from cloud_docs where company_id = p_company and coll = 'stock_movements' and not deleted and data ->> 'itemId' = p_item and data ->> 'source' = 'audit'
              and (v_asof is null or coalesce(data ->> 'date', '') collate "C" <= v_asof) order by seq loop
    mv := bd.data;
    if mv ->> 'type' = 'in' then
      lots := fifo_add_lot(lots, jsonb_build_object('id', 'A|' || (mv ->> 'id'), 'kind', 'audit', 'srcId', mv ->> 'id', 'srcNo', 'Audit', 'date', mv ->> 'date',
                'createdAt', coalesce(nullif(mv ->> 'createdAt', ''), mv ->> 'date'), 'qty', fifo_num(mv -> 'qty'), 'cost', fifo_num(mv -> 'lotCost')));
    end if;
  end loop;

  -- ---- purchase returns take units back out of their purchase lot ----
  for bd in select data from cloud_docs where company_id = p_company and coll = 'purchase_returns' and not deleted
              and (data -> 'items') @> jsonb_build_array(jsonb_build_object('itemId', p_item)) and (v_asof is null or coalesce(data ->> 'date', '') collate "C" <= v_asof) order by seq loop
    r := bd.data;
    for it in select * from jsonb_array_elements(coalesce(r -> 'items', '[]'::jsonb)) loop
      if it ->> 'itemId' is distinct from p_item then continue; end if;
      q := fifo_num(it -> 'returnQty'); dq := least(q, fifo_num(it -> 'dmgQty')); dd := least(dq, fifo_num(it -> 'dmgDirect'));
      idk := 'P|' || (r ->> 'billId');
      if lots ? idk and q > 0 then
        lots := jsonb_set(lots, array[idk, 'purRet'], to_jsonb(fifo_num(lots -> idk -> 'purRet') + (q - dq + dd)));
        lots := jsonb_set(lots, array[idk, 'pDmg'], to_jsonb(fifo_num(lots -> idk -> 'pDmg') + (dq - dd)));
      end if;
    end loop;
  end loop;

  -- ---- sale returns ----
  for bd in select data from cloud_docs where company_id = p_company and coll = 'sale_returns' and not deleted
              and (data -> 'items') @> jsonb_build_array(jsonb_build_object('itemId', p_item)) and (v_asof is null or coalesce(data ->> 'date', '') collate "C" <= v_asof) order by seq loop
    r := bd.data;
    for it in select * from jsonb_array_elements(coalesce(r -> 'items', '[]'::jsonb)) loop
      if it ->> 'itemId' is distinct from p_item then continue; end if;
      q := fifo_num(it -> 'returnQty'); if q <= 0 then continue; end if;
      ret_by_bill := fifo_madd(ret_by_bill, r ->> 'billId', q);
      ret_list := ret_list || jsonb_build_array(jsonb_build_object('id', r ->> 'id', 'billId', r ->> 'billId', 'qty', q, 'dmg', least(q, fifo_num(it -> 'dmgQty')),
                    'date', coalesce(r ->> 'date', ''), 'createdAt', coalesce(nullif(r ->> 'createdAt', ''), nullif(r ->> 'date', ''), '')));
    end loop;
  end loop;

  -- ---- consumers: sales, dasti given, audit (missing / good -> damaged) ----
  for bd in select data from cloud_docs where company_id = p_company and coll = 'bills' and not deleted
              and (data -> 'items') @> jsonb_build_array(jsonb_build_object('itemId', p_item)) order by seq loop
    b := bd.data;
    if not (v_asof is null or coalesce(b ->> 'date', '') collate "C" <= v_asof) then continue; end if;
    if b ->> 'type' <> 'sale' then continue; end if;
    for it in select * from jsonb_array_elements(coalesce(b -> 'items', '[]'::jsonb)) loop
      if it ->> 'itemId' is distinct from p_item then continue; end if;
      cons := cons || jsonb_build_array(jsonb_build_object('kind', 'sale', 'dmg', fifo_truthy(it -> 'dmg'), 'docId', b ->> 'id', 'no', b ->> 'no', 'date', b ->> 'date',
                'createdAt', coalesce(nullif(b ->> 'createdAt', ''), b ->> 'date'), 'qty', fifo_num(it -> 'qty'), 'alloc', it -> 'lots', 'returned', fifo_mget(ret_by_bill, b ->> 'id')));
    end loop;
  end loop;
  for d in select * from jsonb_array_elements(dasti) loop
    if d ->> 'direction' = 'out' then
      cons := cons || jsonb_build_array(jsonb_build_object('kind', 'dasti', 'docId', d ->> 'id', 'no', d ->> 'refNo', 'date', d ->> 'date',
                'createdAt', coalesce(nullif(d ->> 'createdAt', ''), d ->> 'date'), 'qty', fifo_num(d -> 'qty'), 'alloc', d -> 'lots', 'returned', fifo_num(d -> 'returned')));
    end if;
  end loop;
  for bd in select data from cloud_docs where company_id = p_company and coll = 'stock_movements' and not deleted and data ->> 'itemId' = p_item and data ->> 'source' = 'audit'
              and (v_asof is null or coalesce(data ->> 'date', '') collate "C" <= v_asof) order by seq loop
    mv := bd.data;
    if mv ->> 'type' = 'out' then
      cons := cons || jsonb_build_array(jsonb_build_object('kind', case when fifo_truthy(mv -> 'toDamaged') then 'auditDmg' else 'audit' end, 'docId', mv ->> 'id', 'no', 'Audit', 'date', mv ->> 'date',
                'createdAt', coalesce(nullif(mv ->> 'createdAt', ''), mv ->> 'date'), 'qty', fifo_num(mv -> 'qty'), 'alloc', mv -> 'lots', 'returned', 0));
    end if;
  end loop;

  -- ---- apply consumption to the lots ----
  for c in select * from jsonb_array_elements(cons) loop
    if c -> 'alloc' is null or jsonb_typeof(c -> 'alloc') <> 'array' or jsonb_array_length(c -> 'alloc') = 0 then unalloc := unalloc || jsonb_build_array(c); continue; end if;
    take := fifo_take(c -> 'alloc', fifo_num(c -> 'returned'));
    back := take -> 'got';
    gross := '[]'::jsonb;    -- ordered list of {lotId, qty}
    for a in select * from jsonb_array_elements(c -> 'alloc') loop
      lotid := a ->> 'lotId';
      if exists (select 1 from jsonb_array_elements(gross) z where z ->> 'lotId' = lotid) then
        select jsonb_agg(case when z ->> 'lotId' = lotid then jsonb_build_object('lotId', lotid, 'qty', fifo_num(z -> 'qty') + fifo_num(a -> 'qty')) else z end) into gross from jsonb_array_elements(gross) z;
      else gross := gross || jsonb_build_array(jsonb_build_object('lotId', lotid, 'qty', fifo_num(a -> 'qty'))); end if;
    end loop;
    for a in select * from jsonb_array_elements(back) loop
      select jsonb_agg(case when z ->> 'lotId' = a ->> 'lotId' then jsonb_build_object('lotId', z ->> 'lotId', 'qty', fifo_num(z -> 'qty') - fifo_num(a -> 'qty')) else z end) into gross from jsonb_array_elements(gross) z;
    end loop;
    for a in select * from jsonb_array_elements(gross) loop
      lotid := a ->> 'lotId'; q := fifo_num(a -> 'qty');
      if not lots ? lotid then
        if q > EPS then issues := issues || jsonb_build_array(jsonb_build_object('type', 'orphan', 'doc', c ->> 'no', 'lotId', lotid)); end if;
        continue;
      end if;
      if c ->> 'kind' = 'sale' and fifo_truthy(c -> 'dmg') then lots := jsonb_set(lots, array[lotid, 'sDmg'], to_jsonb(fifo_num(lots -> lotid -> 'sDmg') + q));
      elsif c ->> 'kind' = 'auditDmg' then lots := jsonb_set(lots, array[lotid, 'dmgIn'], to_jsonb(fifo_num(lots -> lotid -> 'dmgIn') + q));
      elsif c ->> 'kind' in ('sale', 'audit') then lots := jsonb_set(lots, array[lotid, 'sold'], to_jsonb(fifo_num(lots -> lotid -> 'sold') + q));
      else lots := jsonb_set(lots, array[lotid, 'other'], to_jsonb(fifo_num(lots -> lotid -> 'other') + q)); end if;
    end loop;
    if c ->> 'kind' = 'sale' then
      cost := 0;
      for a in select * from jsonb_array_elements(c -> 'alloc') loop
        cost := cost + fifo_num(a -> 'qty') * coalesce((lots -> (a ->> 'lotId') ->> 'cost')::float8, fifo_num(a -> 'cost'));
      end loop;
      sale_cost := fifo_madd(sale_cost, c ->> 'docId', cost);
    end if;
  end loop;

  -- ---- cost of sale returns (they bring back the newest units of the bill, the damaged ones first go to the damaged bucket) ----
  select coalesce(jsonb_agg(z.e order by ((z.e ->> 'date') || (z.e ->> 'createdAt')) collate "C", z.ord), '[]'::jsonb) into ret_list
    from (select e, ord from jsonb_array_elements(ret_list) with ordinality as t(e, ord)) z;
  for r in select * from jsonb_array_elements(ret_list) loop
    c0 := null;
    select z into c0 from jsonb_array_elements(cons) z where z ->> 'kind' = 'sale' and z ->> 'docId' = r ->> 'billId' limit 1;
    if c0 is null or c0 -> 'alloc' is null or jsonb_typeof(c0 -> 'alloc') = 'null' then continue; end if;
    if takers -> (r ->> 'billId') is null then takers := jsonb_set(takers, array[r ->> 'billId'], c0 -> 'alloc', true); end if;
    take := fifo_take(takers -> (r ->> 'billId'), fifo_num(r -> 'qty'));
    takers := jsonb_set(takers, array[r ->> 'billId'], take -> 'stack', true);
    cost := 0; dl := case when fifo_truthy(c0 -> 'dmg') then 0 else fifo_num(r -> 'dmg') end;
    for b in select * from jsonb_array_elements(take -> 'got') loop
      lotid := b ->> 'lotId';
      cost := cost + fifo_num(b -> 'qty') * coalesce((lots -> lotid ->> 'cost')::float8, fifo_num(b -> 'cost'));
      dq := least(fifo_num(b -> 'qty'), dl);
      if dq > 0 and lots ? lotid then
        lots := jsonb_set(lots, array[lotid, 'dmgIn'], to_jsonb(fifo_num(lots -> lotid -> 'dmgIn') + dq)); dl := dl - dq;
      end if;
    end loop;
    sale_ret_cost := fifo_mset(sale_ret_cost, r ->> 'id', cost);
  end loop;

  -- ---- scrapped damaged units, dasti received that was handed back ----
  for bd in select data from cloud_docs where company_id = p_company and coll = 'damaged_scraps' and not deleted and data ->> 'itemId' = p_item
              and (v_asof is null or coalesce(data ->> 'date', '') collate "C" <= v_asof) order by seq loop
    x := bd.data;
    for a in select * from jsonb_array_elements(coalesce(x -> 'lots', '[]'::jsonb)) loop
      if lots ? (a ->> 'lotId') then lots := jsonb_set(lots, array[a ->> 'lotId', 'scrap'], to_jsonb(fifo_num(lots -> (a ->> 'lotId') -> 'scrap') + fifo_num(a -> 'qty'))); end if;
    end loop;
  end loop;
  for d in select * from jsonb_array_elements(dasti) loop
    if d ->> 'direction' = 'in' and lots ? ('D|' || (d ->> 'id')) then
      lots := jsonb_set(lots, array['D|' || (d ->> 'id'), 'other'], to_jsonb(fifo_num(lots -> ('D|' || (d ->> 'id')) -> 'other') + fifo_num(d -> 'returned')));
    end if;
  end loop;

  -- ---- sort the lots (oldest first) and work out what is left ----
  select coalesce(jsonb_agg(z.v order by ((z.v ->> 'date') || '|' || (z.v ->> 'createdAt') || '|' || (z.v ->> 'id')) collate "C"), '[]'::jsonb) into arr from jsonb_each(lots) z(k, v);
  out_lots := '[]'::jsonb;
  for lt in select * from jsonb_array_elements(arr) loop
    remn := fifo_r6(fifo_num(lt -> 'qty') - fifo_num(lt -> 'purRet') - fifo_num(lt -> 'sold') - fifo_num(lt -> 'other') - fifo_num(lt -> 'dmgIn'));
    dmgh := fifo_r6(fifo_num(lt -> 'dmgIn') - fifo_num(lt -> 'pDmg') - fifo_num(lt -> 'sDmg') - fifo_num(lt -> 'scrap'));
    lt := lt || jsonb_build_object('remaining', remn, 'dmgHeld', dmgh, 'origCost', fifo_num(lt -> 'cost'));
    out_lots := out_lots || jsonb_build_array(lt);
  end loop;
  for lt in select * from jsonb_array_elements(out_lots) loop
    if fifo_num(lt -> 'remaining') < -EPS then issues := issues || jsonb_build_array(jsonb_build_object('type', 'negative', 'lotId', lt ->> 'id', 'remaining', fifo_num(lt -> 'remaining'))); end if;
    if fifo_num(lt -> 'dmgHeld') < -EPS then issues := issues || jsonb_build_array(jsonb_build_object('type', 'negativeDmg', 'lotId', lt ->> 'id', 'remaining', fifo_num(lt -> 'dmgHeld'))); end if;
  end loop;
  n := jsonb_array_length(out_lots);
  stock := 0; val := 0; dstock := 0; dval := 0;
  for lt in select * from jsonb_array_elements(out_lots) loop
    stock := stock + greatest(0, fifo_num(lt -> 'remaining'));
    val := val + greatest(0, fifo_num(lt -> 'remaining')) * fifo_num(lt -> 'cost');
    dstock := dstock + greatest(0, fifo_num(lt -> 'dmgHeld'));
    dval := dval + greatest(0, fifo_num(lt -> 'dmgHeld')) * fifo_num(lt -> 'cost');
    if not has_open and fifo_num(lt -> 'remaining') > EPS then has_open := true; open_first := fifo_num(lt -> 'cost'); end if;
  end loop;
  stock := fifo_r6(stock); dstock := fifo_r6(dstock);
  next_cost := case when has_open then open_first when n > 0 then fifo_num(out_lots -> (n - 1) -> 'cost')
                    else coalesce(nullif(fifo_num(v_inv -> 'cp'), 0), fifo_num(v_inv -> 'purchasePrice')) end;
  stock_value := val; dmg_val := dval; avg_cost := case when stock > 0 then val / stock else next_cost end;

  if v_has_avg then
    rp := fifo_cost_replay(p_company, p_item, out_lots, cons, ret_list, v_log, (select coalesce(jsonb_agg(z), '[]'::jsonb) from jsonb_array_elements(dasti) z where z ->> 'direction' = 'in'), v_today);
    -- lots take the replayed cost
    select coalesce(jsonb_agg(case when (rp -> 'lotCost') ? (t.z ->> 'id') then t.z || jsonb_build_object('cost', (rp -> 'lotCost' ->> (t.z ->> 'id'))::float8) else t.z end order by t.ord), '[]'::jsonb) into out_lots
      from jsonb_array_elements(out_lots) with ordinality as t(z, ord);
    -- (a cost recorded by the replay replaces the one on the sale / return)
    sale_cost := sale_cost || (rp -> 'saleCost');
    sale_ret_cost := sale_ret_cost || (rp -> 'retCost');
    if rp ->> 'finalM' = 'avg' then
      stock_value := stock * (rp ->> 'avg')::float8; dmg_val := dstock * (rp ->> 'avg')::float8; avg_cost := (rp ->> 'avg')::float8; next_cost := (rp ->> 'avg')::float8;
    else
      stock_value := 0; dmg_val := 0;
      for lt in select * from jsonb_array_elements(out_lots) loop
        stock_value := stock_value + greatest(0, fifo_num(lt -> 'remaining')) * fifo_num(lt -> 'cost');
        dmg_val := dmg_val + greatest(0, fifo_num(lt -> 'dmgHeld')) * fifo_num(lt -> 'cost');
      end loop;
      avg_cost := case when stock > 0 then stock_value / stock else next_cost end;
    end if;
  end if;

  return jsonb_build_object('itemId', p_item, 'lots', out_lots, 'stock', stock, 'value', stock_value, 'dmgStock', dstock, 'dmgValue', dmg_val, 'avgCost', avg_cost, 'nextCost', next_cost,
            'unallocated', (select coalesce(jsonb_agg(z ->> 'docId'), '[]'::jsonb) from jsonb_array_elements(unalloc) z), '_unalloc', unalloc, 'issues', issues,
            'saleLineCost', sale_cost, 'saleReturnCost', sale_ret_cost)
         || case when v_has_avg then jsonb_build_object('costMethod', rp ->> 'finalM', 'unitByKey', rp -> 'unitByKey', 'auditCost', rp -> 'auditCost', 'scrapCost', rp -> 'scrapCost', 'evUnit', rp -> 'evUnit') else '{}'::jsonb end;
end $$;

-- fifoPlan: which lots does a sale / dasti / audit of p_qty units take?  p_st = a state from cloud_fifo_state, p_old = the allocation the document already
-- has (an edit keeps what it had and only adds or gives back the difference), p_cutoff = only lots created up to that time, p_dmg = take from the damaged bucket.
create or replace function fifo_plan(p_st jsonb, p_qty float8, p_cutoff text default null, p_old jsonb default null, p_dmg boolean default false)
returns jsonb language plpgsql immutable set extra_float_digits = 3 as $$
declare
  EPS constant float8 := 1e-7;
  f text := case when p_dmg then 'dmgHeld' else 'remaining' end;
  alloc jsonb := coalesce(p_old, '[]'::jsonb); a jsonb; l jsonb; have float8 := 0; cut float8; t float8; i int; need float8; avail float8 := 0; e_idx int;
  pool jsonb := '[]'::jsonb; ord jsonb := '{}'::jsonb; n int := 0; out_alloc jsonb := '[]'::jsonb; total float8 := 0; cost float8 := 0; lotsarr jsonb := p_st -> 'lots'; k int; unit float8;
  tmp jsonb;
begin
  for a in select * from jsonb_array_elements(alloc) loop have := have + fifo_num(a -> 'qty'); end loop;
  if p_qty < have - EPS then
    cut := have - p_qty;
    i := jsonb_array_length(alloc) - 1;
    while i >= 0 and cut > EPS loop
      t := least(fifo_num(alloc -> i -> 'qty'), cut);
      alloc := jsonb_set(alloc, array[i::text, 'qty'], to_jsonb(fifo_num(alloc -> i -> 'qty') - t));
      cut := cut - t; i := i - 1;
    end loop;
    select coalesce(jsonb_agg(z), '[]'::jsonb) into alloc from jsonb_array_elements(alloc) z where fifo_num(z -> 'qty') > EPS;
  elsif p_qty > have + EPS then
    need := p_qty - have;
    for l in select * from jsonb_array_elements(lotsarr) loop
      if fifo_num(l -> f) > EPS and (p_cutoff is null or p_cutoff = '' or coalesce(l ->> 'createdAt', '') collate "C" <= p_cutoff) then
        pool := pool || jsonb_build_array(l); avail := avail + fifo_num(l -> f);
      end if;
    end loop;
    if avail + EPS < need then
      return jsonb_build_object('ok', false, 'short', fifo_r6(need - avail), 'available', fifo_r6(have + avail));
    end if;
    for l in select * from jsonb_array_elements(pool) loop
      if need <= EPS then exit; end if;
      t := least(fifo_num(l -> f), need);
      e_idx := null;
      for i in 0 .. jsonb_array_length(alloc) - 1 loop
        if alloc -> i ->> 'lotId' = l ->> 'id' then e_idx := i; exit; end if;
      end loop;
      if e_idx is not null then alloc := jsonb_set(alloc, array[e_idx::text, 'qty'], to_jsonb(fifo_num(alloc -> e_idx -> 'qty') + t));
      else alloc := alloc || jsonb_build_array(jsonb_build_object('lotId', l ->> 'id', 'qty', t)); end if;
      need := need - t;
    end loop;
  end if;
  -- sort by the lot order of the state (unknown lots go last), keep the sort stable
  for l in select * from jsonb_array_elements(lotsarr) loop ord := jsonb_set(ord, array[l ->> 'id'], to_jsonb(n)); n := n + 1; end loop;
  select coalesce(jsonb_agg(z.a order by coalesce((ord ->> (z.a ->> 'lotId'))::float8, 1e9), z.o), '[]'::jsonb) into alloc from jsonb_array_elements(alloc) with ordinality as z(a, o);
  for a in select * from jsonb_array_elements(alloc) loop
    k := null;
    out_alloc := out_alloc || jsonb_build_array(
      jsonb_build_object('lotId', a ->> 'lotId', 'qty', fifo_r6(fifo_num(a -> 'qty')))
      || case when a ? 'cost' and not exists (select 1 from jsonb_array_elements(lotsarr) z where z ->> 'id' = a ->> 'lotId') then jsonb_build_object('cost', a -> 'cost') else '{}'::jsonb end);
  end loop;
  for a in select * from jsonb_array_elements(out_alloc) loop total := total + fifo_num(a -> 'qty'); end loop;
  if total > 0 then
    for a in select * from jsonb_array_elements(out_alloc) loop
      unit := coalesce((select (z ->> 'cost')::float8 from jsonb_array_elements(lotsarr) z where z ->> 'id' = a ->> 'lotId' limit 1), fifo_num(a -> 'cost'));
      cost := cost + fifo_num(a -> 'qty') * unit;
    end loop;
    cost := cost / total;
  end if;
  return jsonb_build_object('ok', true, 'lots', out_alloc, 'cost', cost, 'qty', total);
end $$;

-- ---------------------------------------------------------------------------------------------------------------------------------------------
-- fifoReallocate: after an edit / cancel the allocation of EVERY stock-out document is re-derived by replaying the item's whole history in time order
-- (lots arrive, sales / audit-out / dasti-given take the OLDEST lot that exists at that moment, sale returns go back to the lots of their sale, purchase returns
-- leave a named lot, scrap leaves the damaged bucket). Nothing is written here: the function says what would change, or why the change is impossible.
-- ---------------------------------------------------------------------------------------------------------------------------------------------
create or replace function fifo_re_take(p_bucket jsonb, p_open jsonb, p_lots jsonb, p_q float8) returns jsonb
language plpgsql immutable set extra_float_digits = 3 as $$
declare EPS constant float8 := 1e-7; need float8 := p_q; got jsonb := '[]'::jsonb; bucket jsonb := p_bucket; l jsonb; id text; t float8; b float8;
begin
  for l in select * from jsonb_array_elements(p_lots) loop
    exit when need <= EPS;
    id := l ->> 'id';
    b := fifo_mget(bucket, id);
    if (p_open ->> id) is null or not (b > EPS) then continue; end if;
    t := least(b, need);
    bucket := fifo_mset(bucket, id, b - t); need := need - t;
    got := got || jsonb_build_array(jsonb_build_object('lotId', id, 'qty', t));
  end loop;
  return jsonb_build_object('got', got, 'short', case when need > EPS then fifo_r6(need) else 0 end, 'bucket', bucket);
end $$;

create or replace function fifo_reallocate(p_company uuid, p_item text, p_st jsonb) returns jsonb
language plpgsql stable security definer set search_path = public set extra_float_digits = 3 as $$
declare
  EPS constant float8 := 1e-7;
  lots jsonb := p_st -> 'lots'; ord jsonb := '{}'::jsonb; n int := 0; ev jsonb := '[]'::jsonb; evseq int := 0; evs jsonb;
  bd record; b jsonb; it jsonb; d jsonb; m jsonb; r jsonb; x jsonb; l jsonb; e jsonb; c jsonb; a jsonb; li int; cid text;
  sales jsonb := '[]'::jsonb; rem jsonb := '{}'::jsonb; dmg jsonb := '{}'::jsonb; cost jsonb := '{}'::jsonb; opn jsonb := '{}'::jsonb; outm jsonb := '{}'::jsonb;
  audit_cost jsonb := '{}'::jsonb; takers jsonb := '{}'::jsonb; last_in float8; has_last_in boolean := false; conflict text := null;
  vv float8; qq float8; cc float8; res jsonb; bucket jsonb; alloc jsonb; tk jsonb; c0 jsonb; al jsonb; dl2 float8; dq float8; dd float8; q float8; lotid text; k text; bk jsonb;
  writes jsonb := '[]'::jsonb; cost_writes jsonb := '[]'::jsonb; changed boolean := false; norm_old jsonb; norm_new jsonb; ref jsonb; rec record; bad_msg text; qs text;
begin
  if jsonb_array_length(lots) = 0 then return jsonb_build_object('ok', true, 'changed', false); end if;
  for l in select * from jsonb_array_elements(lots) loop ord := fifo_mset(ord, l ->> 'id', n); n := n + 1; end loop;

  -- ---- events (same order of insertion as the local code) ----
  for l in select * from jsonb_array_elements(lots) loop
    ev := ev || jsonb_build_array(jsonb_build_object('t', coalesce(nullif(l ->> 'createdAt', ''), l ->> 'date', ''), 'p', 0, 's', evseq, 'type', 'in', 'lot', l)); evseq := evseq + 1;
  end loop;
  -- dasti received that was handed back
  for bd in select z.data from cloud_docs z where z.company_id = p_company and z.coll = 'dasti' and not z.deleted and z.data ->> 'kind' = 'stock' and z.data ->> 'itemId' = p_item order by z.seq loop
    d := bd.data;
    if d ->> 'direction' = 'in' and fifo_num(d -> 'returned') > 0 then
      ev := ev || jsonb_build_array(jsonb_build_object('t', coalesce(nullif(d ->> 'createdAt', ''), d ->> 'date', ''), 'p', 1, 's', evseq, 'type', 'dret', 'lotId', 'D|' || (d ->> 'id'), 'q', fifo_num(d -> 'returned'))); evseq := evseq + 1;
    end if;
  end loop;
  for bd in select z.data from cloud_docs z where z.company_id = p_company and z.coll = 'bills' and not z.deleted and z.data ->> 'type' = 'sale'
              and (z.data -> 'items') @> jsonb_build_array(jsonb_build_object('itemId', p_item)) order by z.seq loop
    b := bd.data; li := -1;
    for it in select * from jsonb_array_elements(coalesce(b -> 'items', '[]'::jsonb)) loop
      li := li + 1;
      if it ->> 'itemId' is distinct from p_item then continue; end if;
      c := jsonb_build_object('kind', 'sale', 'cid', 'bills|' || (b ->> 'id') || '|' || li, 'coll', 'bills', 'docId', b ->> 'id', 'line', li, 'no', b ->> 'no', 'dmg', fifo_truthy(it -> 'dmg'), 'qty', fifo_num(it -> 'qty'), 'ret', 0, 'oldLots', it -> 'lots');
      sales := sales || jsonb_build_array(c);
      ev := ev || jsonb_build_array(jsonb_build_object('t', coalesce(nullif(b ->> 'createdAt', ''), b ->> 'date', ''), 'p', 3, 's', evseq, 'type', 'out', 'c', c)); evseq := evseq + 1;
    end loop;
  end loop;
  for bd in select z.data from cloud_docs z where z.company_id = p_company and z.coll = 'dasti' and not z.deleted and z.data ->> 'kind' = 'stock' and z.data ->> 'itemId' = p_item order by z.seq loop
    d := bd.data;
    if d ->> 'direction' = 'out' then
      c := jsonb_build_object('kind', 'dasti', 'cid', 'dasti|' || (d ->> 'id'), 'coll', 'dasti', 'docId', d ->> 'id', 'no', d ->> 'refNo', 'qty', fifo_num(d -> 'qty'), 'ret', fifo_num(d -> 'returned'), 'oldLots', d -> 'lots');
      ev := ev || jsonb_build_array(jsonb_build_object('t', coalesce(nullif(d ->> 'createdAt', ''), d ->> 'date', ''), 'p', 3, 's', evseq, 'type', 'out', 'c', c)); evseq := evseq + 1;
    end if;
  end loop;
  for bd in select z.data from cloud_docs z where z.company_id = p_company and z.coll = 'stock_movements' and not z.deleted and z.data ->> 'itemId' = p_item and z.data ->> 'source' = 'audit' order by z.seq loop
    m := bd.data;
    if m ->> 'type' = 'out' then
      c := jsonb_build_object('kind', case when fifo_truthy(m -> 'toDamaged') then 'auditDmg' else 'audit' end, 'cid', 'stock_movements|' || (m ->> 'id'), 'coll', 'stock_movements', 'docId', m ->> 'id', 'no', 'Audit', 'qty', fifo_num(m -> 'qty'), 'ret', 0, 'oldLots', m -> 'lots');
      ev := ev || jsonb_build_array(jsonb_build_object('t', coalesce(nullif(m ->> 'createdAt', ''), m ->> 'date', ''), 'p', 3, 's', evseq, 'type', 'out', 'c', c)); evseq := evseq + 1;
    end if;
  end loop;
  for bd in select z.data from cloud_docs z where z.company_id = p_company and z.coll = 'sale_returns' and not z.deleted and (z.data -> 'items') @> jsonb_build_array(jsonb_build_object('itemId', p_item)) order by z.seq loop
    r := bd.data;
    for it in select * from jsonb_array_elements(coalesce(r -> 'items', '[]'::jsonb)) loop
      if it ->> 'itemId' is distinct from p_item then continue; end if;
      q := fifo_num(it -> 'returnQty'); if q <= 0 then continue; end if;
      ev := ev || jsonb_build_array(jsonb_build_object('t', coalesce(nullif(r ->> 'createdAt', ''), r ->> 'date', ''), 'p', 2, 's', evseq, 'type', 'ret', 'billId', r ->> 'billId', 'q', q, 'dmg', least(q, fifo_num(it -> 'dmgQty')))); evseq := evseq + 1;
    end loop;
  end loop;
  for bd in select z.data from cloud_docs z where z.company_id = p_company and z.coll = 'purchase_returns' and not z.deleted and (z.data -> 'items') @> jsonb_build_array(jsonb_build_object('itemId', p_item)) order by z.seq loop
    r := bd.data;
    for it in select * from jsonb_array_elements(coalesce(r -> 'items', '[]'::jsonb)) loop
      if it ->> 'itemId' is distinct from p_item then continue; end if;
      ev := ev || jsonb_build_array(jsonb_build_object('t', coalesce(nullif(r ->> 'createdAt', ''), r ->> 'date', ''), 'p', 4, 's', evseq, 'type', 'pr', 'billId', r ->> 'billId', 'refNo', r ->> 'refNo', 'it', it)); evseq := evseq + 1;
    end loop;
  end loop;
  for bd in select z.data from cloud_docs z where z.company_id = p_company and z.coll = 'damaged_scraps' and not z.deleted and z.data ->> 'itemId' = p_item order by z.seq loop
    x := bd.data;
    ev := ev || jsonb_build_array(jsonb_build_object('t', coalesce(nullif(x ->> 'createdAt', ''), x ->> 'date', ''), 'p', 5, 's', evseq, 'type', 'scrap', 'x', x)); evseq := evseq + 1;
  end loop;
  select coalesce(jsonb_agg(z order by (z ->> 't') collate "C", (z ->> 'p')::int, (z ->> 's')::int), '[]'::jsonb) into evs from jsonb_array_elements(ev) z;

  -- ---- replay ----
  for e in select * from jsonb_array_elements(evs) loop
    exit when conflict is not null;
    if e ->> 'type' = 'in' then
      l := e -> 'lot'; opn := jsonb_set(opn, array[l ->> 'id'], 'true'::jsonb, true);
      rem := fifo_mset(rem, l ->> 'id', fifo_mget(rem, l ->> 'id') + fifo_num(l -> 'qty'));
      dmg := fifo_mset(dmg, l ->> 'id', fifo_mget(dmg, l ->> 'id'));
      cc := fifo_num(fifo_nn(l -> 'origCost', l -> 'cost'));
      if l ->> 'kind' = 'audit' then
        vv := 0; qq := 0;
        for a in select * from jsonb_array_elements(lots) loop
          if a ->> 'id' <> l ->> 'id' and (opn ->> (a ->> 'id')) is not null and fifo_mget(rem, a ->> 'id') > EPS then
            vv := vv + fifo_mget(rem, a ->> 'id') * fifo_mget(cost, a ->> 'id'); qq := qq + fifo_mget(rem, a ->> 'id');
          end if;
        end loop;
        if qq > EPS then cc := vv / qq; elsif has_last_in then cc := last_in; end if;
        audit_cost := fifo_mset(audit_cost, l ->> 'srcId', cc);
      else last_in := cc; has_last_in := true; end if;
      cost := fifo_mset(cost, l ->> 'id', cc);
      continue;
    end if;
    if e ->> 'type' = 'dret' then
      rem := fifo_mset(rem, e ->> 'lotId', fifo_mget(rem, e ->> 'lotId') - fifo_num(e -> 'q'));
      if fifo_mget(rem, e ->> 'lotId') < -EPS then conflict := 'Stock received on Dasti would go below zero.'; end if;
      continue;
    end if;
    if e ->> 'type' = 'out' then
      c := e -> 'c';
      if c ->> 'kind' = 'sale' and fifo_truthy(c -> 'dmg') then bk := dmg; else bk := rem; end if;
      res := fifo_re_take(bk, opn, lots, fifo_num(c -> 'qty'));
      if (res ->> 'short')::float8 > 0 then
        conflict := regexp_replace((case when c ->> 'kind' = 'sale' then 'Sale Bill' when c ->> 'kind' = 'dasti' then 'Dasti entry' else 'Stock audit' end) || ' ' || coalesce(c ->> 'no', '') ||
                    ' would be short by ' || ((res -> 'short') #>> '{}') || ' pcs after this change, because the stock it used is no longer there.', '\s+', ' ', 'g');
        continue;
      end if;
      if c ->> 'kind' = 'sale' and fifo_truthy(c -> 'dmg') then dmg := res -> 'bucket'; else rem := res -> 'bucket'; end if;
      alloc := res -> 'got'; outm := jsonb_set(outm, array[c ->> 'cid'], alloc, true);
      if c ->> 'kind' = 'auditDmg' then
        for a in select * from jsonb_array_elements(alloc) loop dmg := fifo_mset(dmg, a ->> 'lotId', fifo_mget(dmg, a ->> 'lotId') + fifo_num(a -> 'qty')); end loop;
      end if;
      if c ->> 'kind' = 'dasti' and fifo_num(c -> 'ret') > 0 then
        tk := fifo_take(alloc, fifo_num(c -> 'ret'));
        for a in select * from jsonb_array_elements(tk -> 'got') loop rem := fifo_mset(rem, a ->> 'lotId', fifo_mget(rem, a ->> 'lotId') + fifo_num(a -> 'qty')); end loop;
      end if;
      continue;
    end if;
    if e ->> 'type' = 'ret' then
      c0 := null; select z into c0 from jsonb_array_elements(sales) z where z ->> 'docId' = e ->> 'billId' limit 1;
      if c0 is null then continue; end if;
      al := outm -> (c0 ->> 'cid'); if al is null then continue; end if;
      if takers -> (e ->> 'billId') is null then takers := jsonb_set(takers, array[e ->> 'billId'], al, true); end if;
      tk := fifo_take(takers -> (e ->> 'billId'), fifo_num(e -> 'q'));
      takers := jsonb_set(takers, array[e ->> 'billId'], tk -> 'stack', true);
      dl2 := case when fifo_truthy(c0 -> 'dmg') then 0 else fifo_num(e -> 'dmg') end;
      for a in select * from jsonb_array_elements(tk -> 'got') loop
        lotid := a ->> 'lotId';
        if fifo_truthy(c0 -> 'dmg') then dmg := fifo_mset(dmg, lotid, fifo_mget(dmg, lotid) + fifo_num(a -> 'qty'));
        else rem := fifo_mset(rem, lotid, fifo_mget(rem, lotid) + fifo_num(a -> 'qty')); end if;
        dq := least(fifo_num(a -> 'qty'), dl2);
        if dq > 0 then rem := fifo_mset(rem, lotid, fifo_mget(rem, lotid) - dq); dmg := fifo_mset(dmg, lotid, fifo_mget(dmg, lotid) + dq); dl2 := dl2 - dq; end if;
      end loop;
      continue;
    end if;
    if e ->> 'type' = 'pr' then
      lotid := 'P|' || (e ->> 'billId');
      if (opn ->> lotid) is null then continue; end if;
      q := fifo_num(e -> 'it' -> 'returnQty'); if q <= 0 then continue; end if;
      dq := least(q, fifo_num(e -> 'it' -> 'dmgQty')); dd := least(dq, fifo_num(e -> 'it' -> 'dmgDirect'));
      rem := fifo_mset(rem, lotid, fifo_mget(rem, lotid) - (q - dq + dd)); dmg := fifo_mset(dmg, lotid, fifo_mget(dmg, lotid) - (dq - dd));
      if fifo_mget(rem, lotid) < -EPS or fifo_mget(dmg, lotid) < -EPS then
        conflict := regexp_replace('Purchase Return ' || coalesce(e ->> 'refNo', '') || ' would need ' || (to_jsonb(q) #>> '{}') || ' pcs from its purchase lot, but that lot would not have them left after this change.', '\s+', ' ', 'g');
      end if;
      continue;
    end if;
    if e ->> 'type' = 'scrap' then
      for a in select * from jsonb_array_elements(coalesce(e -> 'x' -> 'lots', '[]'::jsonb)) loop
        dmg := fifo_mset(dmg, a ->> 'lotId', fifo_mget(dmg, a ->> 'lotId') - fifo_num(a -> 'qty'));
        if fifo_mget(dmg, a ->> 'lotId') < -EPS and conflict is null then conflict := 'Scrapped damaged stock would no longer be available after this change.'; end if;
      end loop;
    end if;
  end loop;
  if conflict is not null then return jsonb_build_object('ok', false, 'msg', conflict); end if;
  for l in select * from jsonb_array_elements(lots) loop
    if fifo_mget(rem, l ->> 'id') < -EPS or fifo_mget(dmg, l ->> 'id') < -EPS then
      return jsonb_build_object('ok', false, 'msg', regexp_replace('Stock of lot ' || coalesce(l ->> 'srcNo', '') || ' would go below zero after this change.', '\s+', ' ', 'g'));
    end if;
  end loop;

  -- ---- what differs from what is stored ----
  for c in select * from jsonb_array_elements(sales) loop
    alloc := outm -> (c ->> 'cid'); if alloc is null then continue; end if;
    select coalesce(jsonb_agg(jsonb_build_object('lotId', z.a ->> 'lotId', 'qty', fifo_r6(fifo_num(z.a -> 'qty'))) order by coalesce((ord ->> (z.a ->> 'lotId'))::float8, 1e9), z.o), '[]'::jsonb) into norm_new from jsonb_array_elements(alloc) with ordinality as z(a, o);
    select coalesce(jsonb_agg(jsonb_build_object('lotId', z.a ->> 'lotId', 'qty', fifo_r6(fifo_num(z.a -> 'qty'))) order by coalesce((ord ->> (z.a ->> 'lotId'))::float8, 1e9), z.o), '[]'::jsonb) into norm_old
      from jsonb_array_elements(case when jsonb_typeof(c -> 'oldLots') = 'array' then c -> 'oldLots' else '[]'::jsonb end) with ordinality as z(a, o);
    if norm_old is distinct from norm_new then changed := true; writes := writes || jsonb_build_array(jsonb_build_object('coll', 'bills', 'id', c ->> 'docId', 'line', (c ->> 'line')::int, 'lots', norm_new)); end if;
  end loop;
  for bd in select z.data from cloud_docs z where z.company_id = p_company and z.coll = 'dasti' and not z.deleted and z.data ->> 'kind' = 'stock' and z.data ->> 'itemId' = p_item and z.data ->> 'direction' = 'out' order by z.seq loop
    d := bd.data; alloc := outm -> ('dasti|' || (d ->> 'id')); if alloc is null then continue; end if;
    select coalesce(jsonb_agg(jsonb_build_object('lotId', z.a ->> 'lotId', 'qty', fifo_r6(fifo_num(z.a -> 'qty'))) order by coalesce((ord ->> (z.a ->> 'lotId'))::float8, 1e9), z.o), '[]'::jsonb) into norm_new from jsonb_array_elements(alloc) with ordinality as z(a, o);
    select coalesce(jsonb_agg(jsonb_build_object('lotId', z.a ->> 'lotId', 'qty', fifo_r6(fifo_num(z.a -> 'qty'))) order by coalesce((ord ->> (z.a ->> 'lotId'))::float8, 1e9), z.o), '[]'::jsonb) into norm_old
      from jsonb_array_elements(case when jsonb_typeof(d -> 'lots') = 'array' then d -> 'lots' else '[]'::jsonb end) with ordinality as z(a, o);
    if norm_old is distinct from norm_new then changed := true; writes := writes || jsonb_build_array(jsonb_build_object('coll', 'dasti', 'id', d ->> 'id', 'lots', norm_new)); end if;
  end loop;
  for bd in select z.data from cloud_docs z where z.company_id = p_company and z.coll = 'stock_movements' and not z.deleted and z.data ->> 'itemId' = p_item and z.data ->> 'source' = 'audit' order by z.seq loop
    m := bd.data;
    if m ->> 'type' = 'out' then
      alloc := outm -> ('stock_movements|' || (m ->> 'id')); if alloc is null then continue; end if;
      select coalesce(jsonb_agg(jsonb_build_object('lotId', z.a ->> 'lotId', 'qty', fifo_r6(fifo_num(z.a -> 'qty'))) order by coalesce((ord ->> (z.a ->> 'lotId'))::float8, 1e9), z.o), '[]'::jsonb) into norm_new from jsonb_array_elements(alloc) with ordinality as z(a, o);
      select coalesce(jsonb_agg(jsonb_build_object('lotId', z.a ->> 'lotId', 'qty', fifo_r6(fifo_num(z.a -> 'qty'))) order by coalesce((ord ->> (z.a ->> 'lotId'))::float8, 1e9), z.o), '[]'::jsonb) into norm_old
        from jsonb_array_elements(case when jsonb_typeof(m -> 'lots') = 'array' then m -> 'lots' else '[]'::jsonb end) with ordinality as z(a, o);
      if norm_old is distinct from norm_new then changed := true; writes := writes || jsonb_build_array(jsonb_build_object('coll', 'stock_movements', 'id', m ->> 'id', 'lots', norm_new)); end if;
    elsif m ->> 'type' = 'in' and (audit_cost ->> (m ->> 'id')) is not null and abs(fifo_num(m -> 'lotCost') - (audit_cost ->> (m ->> 'id'))::float8) > 1e-9 then
      changed := true; cost_writes := cost_writes || jsonb_build_array(jsonb_build_object('id', m ->> 'id', 'lotCost', (audit_cost ->> (m ->> 'id'))::float8));
    end if;
  end loop;
  return jsonb_build_object('ok', true, 'changed', changed, 'writes', writes, 'costWrites', cost_writes, 'rem', rem, 'dmg', dmg);
end $$;

-- fifoAllocCost: the unit cost of an allocation, from the lot costs of the state
create or replace function fifo_alloc_cost(p_alloc jsonb, p_lots jsonb) returns float8
language plpgsql immutable set extra_float_digits = 3 as $$
declare total float8 := 0; c float8 := 0; a jsonb; lc float8;
begin
  if p_alloc is null or jsonb_typeof(p_alloc) <> 'array' then return 0; end if;
  for a in select * from jsonb_array_elements(p_alloc) loop total := total + coalesce((a ->> 'qty')::float8, 0); end loop;
  if not (total > 0) then return 0; end if;
  for a in select * from jsonb_array_elements(p_alloc) loop
    lc := coalesce((select (z ->> 'cost')::float8 from jsonb_array_elements(p_lots) z where z ->> 'id' = a ->> 'lotId' limit 1), fifo_num(a -> 'cost'));
    c := c + coalesce((a ->> 'qty')::float8, 0) * lc;
  end loop;
  return c / total;
end $$;

-- recomputeItemCost: the single entry point after ANY stock or cost change of an item.  Gives old documents their lots (fifoEnsureAllocations),
-- re-derives the allocation of every stock-out document (fifoReallocate), refreshes the cost frozen on sale lines / dasti-out records and writes
-- stock, cost, value and damaged stock on the item.  Runs inside the caller's transaction: if anything is impossible the conflict message is returned
-- and nothing of the re-allocation is written.  p_n = the change number of the command.
create or replace function cloud_recompute_item(p_company uuid, p_item text, p_user uuid, p_n bigint, p_today text default null, p_tz text default null)
returns jsonb language plpgsql security definer set search_path = public set extra_float_digits = 3 as $$
declare
  EPS constant float8 := 1e-7;
  v_today text := coalesce(p_today, company_today(p_company)::text);
  v_tz text := coalesce(p_tz, (select settings ->> 'timezone' from companies where id = p_company), 'Asia/Kabul');
  st jsonb; inv0 jsonb; inv jsonb; mrow record; d jsonb; b jsonb; it jsonb; c jsonb; plan jsonb; res jsonb; w jsonb; lots jsonb; todo jsonb; pool_need float8; t float8; legacy float8; li int;
  mchanged boolean := false; dchanged boolean := false; conflict text := null; touched jsonb := '{}'::jsonb; key text; doc jsonb; newlots jsonb; alloc jsonb; l jsonb; unit float8; cp float8; idx int; ln jsonb;
  need float8; pool jsonb; ok boolean; a jsonb; items jsonb; found boolean; bchanged boolean; ukey text; n_written int := 0; post jsonb; mism boolean; lrow record;
begin
  select data into inv0 from cloud_docs where company_id = p_company and coll = 'inventory' and id = p_item and not deleted;
  if inv0 is null then return jsonb_build_object('ok', false, 'msg', 'item not found'); end if;
  st := cloud_fifo_state(p_company, p_item, null, v_today, v_tz);

  -- ---- fifoEnsureAllocations: old audit-in / dasti-in records without a cost get the item's cost ----
  for mrow in select z.id, z.data from cloud_docs z where z.company_id = p_company and z.coll = 'stock_movements' and not z.deleted and z.data ->> 'itemId' = p_item and z.data ->> 'source' = 'audit' and z.data ->> 'type' = 'in' and not z.data ? 'lotCost' loop
    perform cloud_cmd_put(p_company, 'stock_movements', mrow.id, mrow.data || jsonb_build_object('lotCost', fifo_num(inv0 -> 'cp')), p_user, p_n); mchanged := true;
  end loop;
  if mchanged then st := cloud_fifo_state(p_company, p_item, null, v_today, v_tz); end if;
  for mrow in select z.id, z.data from cloud_docs z where z.company_id = p_company and z.coll = 'dasti' and not z.deleted and z.data ->> 'kind' = 'stock' and z.data ->> 'itemId' = p_item and z.data ->> 'direction' = 'in' and not z.data ? 'lotCost' loop
    perform cloud_cmd_put(p_company, 'dasti', mrow.id, mrow.data || jsonb_build_object('lotCost', fifo_num(inv0 -> 'cp')), p_user, p_n); dchanged := true;
  end loop;
  if dchanged then st := cloud_fifo_state(p_company, p_item, null, v_today, v_tz); end if;

  if jsonb_array_length(st -> '_unalloc') > 0 then
    lots := st -> 'lots';
    select coalesce(jsonb_agg(z.c order by ((coalesce(z.c ->> 'date', '')) || (coalesce(z.c ->> 'createdAt', ''))) collate "C", z.o), '[]'::jsonb) into todo from jsonb_array_elements(st -> '_unalloc') with ordinality as z(c, o);
    for c in select * from jsonb_array_elements(todo) loop
      plan := fifo_plan(st, fifo_num(c -> 'qty'), nullif(c ->> 'createdAt', ''), '[]'::jsonb, false);
      if not (plan ->> 'ok')::boolean then       -- old data that cannot be satisfied: take what exists, the rest at the legacy cost
        need := fifo_num(c -> 'qty'); alloc := '[]'::jsonb;
        for l in select * from jsonb_array_elements(lots) loop
          exit when need <= EPS;
          if fifo_num(l -> 'remaining') > EPS and coalesce(l ->> 'createdAt', '') collate "C" <= coalesce(c ->> 'createdAt', '') then
            t := least(fifo_num(l -> 'remaining'), need); alloc := alloc || jsonb_build_array(jsonb_build_object('lotId', l ->> 'id', 'qty', t)); need := need - t;
          end if;
        end loop;
        legacy := 0;
        if c ->> 'kind' = 'sale' then
          key := 'bills|' || (c ->> 'docId');
          doc := coalesce(touched -> key, (select z.data from cloud_docs z where z.company_id = p_company and z.coll = 'bills' and z.id = c ->> 'docId' and not z.deleted));
          if doc is not null then
            select fifo_num(z -> 'cp') into legacy from jsonb_array_elements(coalesce(doc -> 'items', '[]'::jsonb)) z where z ->> 'itemId' = p_item limit 1;
          end if;
        end if;
        if not coalesce(legacy, 0) <> 0 then legacy := fifo_num(inv0 -> 'cp'); end if;
        if need > EPS then alloc := alloc || jsonb_build_array(jsonb_build_object('lotId', 'NEG|' || p_item, 'qty', fifo_r6(need), 'cost', legacy)); end if;
        select coalesce(jsonb_agg(jsonb_build_object('lotId', z ->> 'lotId', 'qty', fifo_r6(fifo_num(z -> 'qty'))) || case when z ? 'cost' then jsonb_build_object('cost', z -> 'cost') else '{}'::jsonb end order by o), '[]'::jsonb)
          into alloc from jsonb_array_elements(alloc) with ordinality as q(z, o);
        plan := jsonb_build_object('ok', true, 'lots', alloc);
      end if;
      -- the state the next document sees has these units taken
      select coalesce(jsonb_agg(case when exists (select 1 from jsonb_array_elements(plan -> 'lots') pa where pa ->> 'lotId' = z.l ->> 'id')
                       then z.l || jsonb_build_object('remaining', fifo_r6(fifo_num(z.l -> 'remaining') - (select sum(fifo_num(pa -> 'qty')) from jsonb_array_elements(plan -> 'lots') pa where pa ->> 'lotId' = z.l ->> 'id')))
                       else z.l end order by z.o), '[]'::jsonb) into lots from jsonb_array_elements(lots) with ordinality as z(l, o);
      st := jsonb_set(st, array['lots'], lots);
      if c ->> 'kind' = 'sale' then
        key := 'bills|' || (c ->> 'docId');
        doc := coalesce(touched -> key, (select z.data from cloud_docs z where z.company_id = p_company and z.coll = 'bills' and z.id = c ->> 'docId' and not z.deleted));
        if doc is not null then
          idx := null; li := -1;
          for it in select * from jsonb_array_elements(coalesce(doc -> 'items', '[]'::jsonb)) loop li := li + 1; if it ->> 'itemId' = p_item then idx := li; exit; end if; end loop;
          if idx is not null then
            doc := jsonb_set(doc, array['items', idx::text, 'lots'], plan -> 'lots');
            doc := jsonb_set(doc, array['items', idx::text, 'cp'], to_jsonb(fifo_alloc_cost(plan -> 'lots', lots)));
            touched := jsonb_set(touched, array[key], doc, true);
          end if;
        end if;
      elsif c ->> 'kind' = 'dasti' then
        key := 'dasti|' || (c ->> 'docId');
        doc := coalesce(touched -> key, (select z.data from cloud_docs z where z.company_id = p_company and z.coll = 'dasti' and z.id = c ->> 'docId' and not z.deleted));
        if doc is not null then touched := jsonb_set(touched, array[key], doc || jsonb_build_object('lots', plan -> 'lots'), true); end if;
      elsif c ->> 'kind' = 'audit' then
        key := 'stock_movements|' || (c ->> 'docId');
        doc := coalesce(touched -> key, (select z.data from cloud_docs z where z.company_id = p_company and z.coll = 'stock_movements' and z.id = c ->> 'docId' and not z.deleted));
        if doc is not null then touched := jsonb_set(touched, array[key], doc || jsonb_build_object('lots', plan -> 'lots'), true); end if;
      end if;
    end loop;
    for lrow in select k, v from jsonb_each(touched) t(k, v) loop
      perform cloud_cmd_put(p_company, split_part(lrow.k, '|', 1), substr(lrow.k, length(split_part(lrow.k, '|', 1)) + 2), lrow.v, p_user, p_n);
    end loop;
  end if;

  -- ---- fifoReallocate ----
  st := cloud_fifo_state(p_company, p_item, null, v_today, v_tz);
  res := fifo_reallocate(p_company, p_item, st);
  if not (res ->> 'ok')::boolean then
    conflict := res ->> 'msg';
  elsif (res ->> 'changed')::boolean then
   begin     -- a sub-transaction: if the replay disagrees with what was written, everything written here is taken back (as the local engine restores its snapshot)
    touched := '{}'::jsonb;
    for w in select * from jsonb_array_elements(res -> 'writes') loop
      if w ->> 'coll' = 'bills' then
        key := 'bills|' || (w ->> 'id');
        doc := coalesce(touched -> key, (select z.data from cloud_docs z where z.company_id = p_company and z.coll = 'bills' and z.id = w ->> 'id' and not z.deleted));
        touched := jsonb_set(touched, array[key], jsonb_set(doc, array['items', (w ->> 'line'), 'lots'], w -> 'lots'), true);
      else
        key := (w ->> 'coll') || '|' || (w ->> 'id');
        doc := coalesce(touched -> key, (select z.data from cloud_docs z where z.company_id = p_company and z.coll = w ->> 'coll' and z.id = w ->> 'id' and not z.deleted));
        touched := jsonb_set(touched, array[key], doc || jsonb_build_object('lots', w -> 'lots'), true);
      end if;
    end loop;
    for w in select * from jsonb_array_elements(res -> 'costWrites') loop
      key := 'stock_movements|' || (w ->> 'id');
      doc := coalesce(touched -> key, (select z.data from cloud_docs z where z.company_id = p_company and z.coll = 'stock_movements' and z.id = w ->> 'id' and not z.deleted));
      touched := jsonb_set(touched, array[key], doc || jsonb_build_object('lotCost', (w ->> 'lotCost')::float8), true);
    end loop;
    for lrow in select k, v from jsonb_each(touched) t(k, v) loop
      perform cloud_cmd_put(p_company, split_part(lrow.k, '|', 1), substr(lrow.k, length(split_part(lrow.k, '|', 1)) + 2), lrow.v, p_user, p_n);
    end loop;
    -- the replay must agree with what was written (a self-check: if not, the whole command is rolled back)
    post := cloud_fifo_state(p_company, p_item, null, v_today, v_tz); mism := jsonb_array_length(post -> '_unalloc') > 0;
    for l in select * from jsonb_array_elements(post -> 'lots') loop
      if abs(fifo_num(l -> 'remaining') - fifo_mget(res -> 'rem', l ->> 'id')) > 1e-5 or abs(fifo_num(l -> 'dmgHeld') - fifo_mget(res -> 'dmg', l ->> 'id')) > 1e-5 then mism := true; end if;
    end loop;
    if mism then raise exception 'REALLOC_MISMATCH'; end if;
   exception when others then
    if sqlerrm = 'REALLOC_MISMATCH' then conflict := 'Stock lots could not be recalculated for this item.'; else raise; end if;
   end;
  end if;

  -- ---- refresh the cost frozen on sale lines and dasti-out records, then write the item ----
  st := cloud_fifo_state(p_company, p_item, null, v_today, v_tz);
  for b in select z.data from cloud_docs z where z.company_id = p_company and z.coll = 'bills' and not z.deleted and z.data ->> 'type' = 'sale'
             and (z.data -> 'items') @> jsonb_build_array(jsonb_build_object('itemId', p_item)) order by z.seq loop
    doc := b; bchanged := false; li := -1;
    for it in select * from jsonb_array_elements(coalesce(b -> 'items', '[]'::jsonb)) loop
      li := li + 1;
      if it ->> 'itemId' is distinct from p_item or jsonb_typeof(it -> 'lots') is distinct from 'array' or jsonb_array_length(it -> 'lots') = 0 then continue; end if;
      ukey := (b ->> 'id') || case when fifo_truthy(it -> 'dmg') then '|d' else '' end;
      if (st -> 'unitByKey') is not null and (st -> 'unitByKey') ? ukey then unit := (st -> 'unitByKey' ->> ukey)::float8;
      else unit := fifo_alloc_cost(it -> 'lots', st -> 'lots'); end if;
      if abs(unit - fifo_num(it -> 'cp')) > 1e-9 then doc := jsonb_set(doc, array['items', li::text, 'cp'], to_jsonb(unit)); bchanged := true; end if;
    end loop;
    if bchanged then perform cloud_cmd_put(p_company, 'bills', b ->> 'id', doc, p_user, p_n); end if;
  end loop;
  for lrow in select z.id, z.data from cloud_docs z where z.company_id = p_company and z.coll = 'dasti' and not z.deleted and z.data ->> 'kind' = 'stock' and z.data ->> 'itemId' = p_item and z.data ->> 'direction' = 'out' order by z.seq loop
    d := lrow.data;
    if jsonb_typeof(d -> 'lots') = 'array' and jsonb_array_length(d -> 'lots') > 0 then
      ukey := 'D|' || (d ->> 'id');
      if (st -> 'unitByKey') is not null and (st -> 'unitByKey') ? ukey then unit := (st -> 'unitByKey' ->> ukey)::float8;
      else unit := fifo_alloc_cost(d -> 'lots', st -> 'lots'); end if;
      if abs(unit - fifo_num(d -> 'unitCost')) > 1e-9 then perform cloud_cmd_put(p_company, 'dasti', lrow.id, d || jsonb_build_object('unitCost', unit), p_user, p_n); end if;
    end if;
  end loop;
  select data into inv from cloud_docs where company_id = p_company and coll = 'inventory' and id = p_item and not deleted;
  inv := inv || jsonb_build_object('stock', st -> 'stock');
  if jsonb_array_length(st -> 'lots') > 0 then inv := inv || jsonb_build_object('cp', st -> 'avgCost', 'purchasePrice', st -> 'avgCost'); end if;
  inv := inv || jsonb_build_object('nextCost', st -> 'nextCost', 'avgCost', st -> 'avgCost', 'stockValue', st -> 'value', 'dmgStock', st -> 'dmgStock', 'dmgValue', st -> 'dmgValue');
  perform cloud_cmd_put(p_company, 'inventory', p_item, inv, p_user, p_n);
  return jsonb_build_object('ok', conflict is null, 'conflict', conflict, 'stock', st -> 'stock', 'cost', st -> 'nextCost');
end $$;

-- STOCK HEALTH CHECK (Owner only): recomputes every item with the engine above and reports ANY difference between what is stored (stock, stock value,
-- damaged stock / value, average cost) or written on a sale line (cost) and what the history says. A difference of one paisa / cent (0.01) is caught:
-- money figures are compared with a tolerance of half a cent by default (p_tol), quantities and average cost with 1e-6.
create or replace function stock_health(p_company uuid, p_tol float8 default 0.005, p_limit int default 200) returns jsonb
language plpgsql stable security definer set search_path = public set extra_float_digits = 3 as $$
declare
  v_role text; v_today text := company_today(p_company)::text; v_tz text := coalesce((select settings ->> 'timezone' from companies where id = p_company), 'Asia/Kabul');
  it record; st jsonb; b record; ln jsonb; stored float8; calc float8; probs jsonb := '[]'::jsonb; n int := 0; v_checked int := 0; v_items int := 0; v_total int := 0;
  sc jsonb; bill_cost float8; line_cost float8; has_line boolean; rr record;
begin
  if auth.uid() is null then raise exception 'NOT_ALLOWED: please log in'; end if;
  select role into v_role from memberships where company_id = p_company and user_id = auth.uid() and status = 'active';
  if v_role is distinct from 'owner' then raise exception 'NOT_ALLOWED: only the Owner can run the stock health check' using errcode = '42501'; end if;
  for it in select id, data from cloud_docs where company_id = p_company and coll = 'inventory' and not deleted and id <> '__blob__' order by seq loop
    v_items := v_items + 1;
    st := cloud_fifo_state(p_company, it.id, null, v_today, v_tz);
    -- quantities and average cost
    for rr in select * from (values ('stock', 'stock', 1e-6::float8), ('dmgStock', 'dmgStock', 1e-6::float8), ('avgCost', 'avgCost', 1e-6::float8)) t(f, g, tol) loop
      stored := fifo_num(it.data -> rr.f); calc := fifo_num(st -> rr.g);
      if abs(stored - calc) > rr.tol and not (rr.f = 'avgCost' and fifo_num(st -> 'stock') <= 0 and not it.data ? 'avgCost') then
        v_total := v_total + 1; if n < p_limit then probs := probs || jsonb_build_array(jsonb_build_object('item', it.data ->> 'name', 'itemId', it.id, 'what', rr.f, 'stored', stored, 'history', calc, 'difference', stored - calc)); n := n + 1; end if;
      end if;
    end loop;
    -- money figures
    for rr in select * from (values ('stockValue', 'value'), ('dmgValue', 'dmgValue')) t(f, g) loop
      stored := fifo_num(it.data -> rr.f); calc := fifo_num(st -> rr.g);
      if abs(stored - calc) >= p_tol then
        v_total := v_total + 1; if n < p_limit then probs := probs || jsonb_build_array(jsonb_build_object('item', it.data ->> 'name', 'itemId', it.id, 'what', rr.f, 'stored', stored, 'history', calc, 'difference', stored - calc)); n := n + 1; end if;
      end if;
    end loop;
    -- the cost written on each sale line against what the history says the units cost
    sc := st -> 'saleLineCost';
    for b in select data from cloud_docs where company_id = p_company and coll = 'bills' and not deleted and data ->> 'type' = 'sale'
                and (data -> 'items') @> jsonb_build_array(jsonb_build_object('itemId', it.id)) order by seq loop
      line_cost := 0; has_line := false;
      for ln in select * from jsonb_array_elements(coalesce(b.data -> 'items', '[]'::jsonb)) loop
        if ln ->> 'itemId' = it.id then line_cost := line_cost + fifo_num(ln -> 'cp') * fifo_num(ln -> 'qty'); has_line := true; end if;
      end loop;
      if has_line and (sc ? (b.data ->> 'id')) then
        calc := fifo_num(sc -> (b.data ->> 'id'));
        if abs(line_cost - calc) >= p_tol then
          v_total := v_total + 1; if n < p_limit then probs := probs || jsonb_build_array(jsonb_build_object('item', it.data ->> 'name', 'itemId', it.id, 'what', 'saleLineCost', 'bill', b.data ->> 'no', 'stored', line_cost, 'history', calc, 'difference', line_cost - calc)); n := n + 1; end if;
        end if;
      end if;
    end loop;
    v_checked := v_checked + 1;
  end loop;
  return jsonb_build_object('items_checked', v_checked, 'problems_found', v_total, 'problems_listed', n, 'problems', probs);
end $$;

revoke all on function fifo_plan(jsonb, float8, text, jsonb, boolean) from public, anon, authenticated;
revoke all on function fifo_alloc_cost(jsonb, jsonb), cloud_recompute_item(uuid, text, uuid, bigint, text, text) from public, anon, authenticated;
revoke all on function fifo_re_take(jsonb, jsonb, jsonb, float8), fifo_reallocate(uuid, text, jsonb) from public, anon, authenticated;
revoke all on function fifo_num(jsonb), fifo_nn(jsonb, jsonb), fifo_truthy(jsonb), fifo_r6(float8), fifo_mget(jsonb, text), fifo_mset(jsonb, text, float8), fifo_madd(jsonb, text, float8),
  fifo_iso_local(text, text), fifo_method_at(text, jsonb), fifo_take(jsonb, float8), fifo_add_lot(jsonb, jsonb),
  fifo_cost_replay(uuid, text, jsonb, jsonb, jsonb, jsonb, jsonb, text), cloud_fifo_state(uuid, text, text, text, text) from public, anon, authenticated;
revoke all on function stock_health(uuid, float8, int) from public, anon;
grant execute on function stock_health(uuid, float8, int) to authenticated;
