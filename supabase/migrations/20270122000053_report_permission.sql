-- 0053: the "Profit & Loss" permission opens the journal reports too (the old browser screen is gone). Needs 0001-0052. Safe to run twice.
do $patch$
declare v text := pg_get_functiondef('acc_report(uuid,date,date)'::regprocedure); a text := 'perm_level(p_company, ''financial'', ''view'') <> ''yes''';
begin
  if position('profit_loss' in v) > 0 then return; end if;
  if position(a in v) = 0 then raise exception 'acc_report check not found'; end if;
  execute replace(v, a, '(perm_level(p_company, ''financial'', ''view'') <> ''yes'' and perm_level(p_company, ''profit_loss'', ''view'') <> ''yes'')');
end $patch$;
