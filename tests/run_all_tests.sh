#!/bin/bash
# Poora database naye sire se banata hai aur teeno test chalata hai.  PGHOST/PGPORT/PGUSER set hon.
set -e; cd "$(dirname "$0")"
M=../supabase/migrations; [ -d "$M" ] || M=.
psql -q -c "drop database if exists aryana" -c "create database aryana"
psql -q -v ON_ERROR_STOP=1 -d aryana -f 99_local_test_stub.sql
for f in $(ls $M/*.sql); do psql -q -v ON_ERROR_STOP=1 -d aryana -f $f; done
rc=0; for t in test_sale test_admin test_security test_features test_cloud_store test_bill_rules test_returns test_payments test_company_options test_numbers test_banks test_accounting test_partners test_partner_projection test_tax test_no_table_grants test_stock_authority test_engine_health test_products test_sales test_sale_returns test_purchases test_purchase_returns test_party_payments test_expenses_banks test_capital_assets test_screen_lookups test_write_guard test_lock_dates test_no_browser_documents test_doc_history test_staff_pay test_stock_adjust test_money_pin test_reports test_onboarding; do echo "== $t"; ./$t.sh 2>&1 | grep -E "^(PASS|FAIL)" || true; ./$t.sh >/dev/null 2>&1 || rc=1; done
echo; [ $rc = 0 ] && echo "SAB TEST PASS" || echo "KUCH TEST FAIL"; exit $rc
