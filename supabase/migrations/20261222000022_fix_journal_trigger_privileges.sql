-- =====================================================================
-- 0022: HOTFIX  "permission denied for table journal_lines" when a party is saved with an opening balance
--  Cause:  the "every entry balances" check of 0017 is a constraint trigger that fires AT COMMIT. At that moment the session is again the logged-in
--          user's role (authenticated), not the owner of the command that wrote the entry, so the trigger function ran with the browser's rights and
--          was refused when it read journal_lines (the new Supabase tables give that role no direct table rights). A party without an opening
--          balance never touched the journal, so it saved fine; every command that posts to the journal failed.
--          The tests did not see it because they ran with a role that had read rights on every table.
--  Fix:    the two trigger functions of the journal run with the rights of their owner (SECURITY DEFINER, search_path fixed), like every other
--          server function; nothing is opened to the browser. tests/test_no_table_grants.sh now runs the browser commands with NO table rights at all.
-- =====================================================================
alter function journal_check_balanced() security definer set search_path = public;
alter function journal_immutable()      security definer set search_path = public;
