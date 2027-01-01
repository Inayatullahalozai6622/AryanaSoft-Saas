# Sourced by tests of the OLD browser-side rules: they need to create documents through cloud_commit.
# 0046 is switched off for this one test file and put back when it ends.
psql -q -d aryana -c "create or replace function cloud_no_new_documents(p_coll text, p_id text, p_old jsonb, p_new jsonb, p_kind text) returns void language plpgsql immutable set search_path = public as 'begin end'" >/dev/null
psql -q -d aryana -c "create or replace function cloud_no_stock_writes(p_coll text, p_old jsonb, p_new jsonb, p_kind text) returns void language plpgsql immutable set search_path = public as 'begin end'" >/dev/null
trap 'psql -q -d aryana -f "$(dirname "${BASH_SOURCE[0]}")/../supabase/migrations/20270115000046_no_browser_documents.sql" >/dev/null 2>&1; psql -q -d aryana -f "$(dirname "${BASH_SOURCE[0]}")/../supabase/migrations/20270119000050_stock_adjust.sql" >/dev/null 2>&1' EXIT
