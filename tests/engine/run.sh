#!/bin/bash
# Costing engine parity: the REAL local engine (JavaScript) against the server engine (SQL), zero tolerance.
# Needs: PostgreSQL (psql on PATH), python3 + psycopg2, and once:  npm install --no-save vitest@2 jsdom
# Usage:  N=1500 SEED0=1000 tests/engine/run.sh
set -e; cd "$(dirname "$0")/../.."
DB=${DB:-eng}; M=supabase/migrations
psql -q -c "drop database if exists $DB" -c "create database $DB"
psql -q -v ON_ERROR_STOP=1 -d $DB -f tests/99_local_test_stub.sql >/dev/null
for f in $(ls $M/*.sql | sort); do psql -q -v ON_ERROR_STOP=1 -d $DB -f $f; done
TZ=UTC N=${N:-1500} SEED0=${SEED0:-1} OUT=/tmp/engine_scenarios.json npx vitest run tests/engine/gen-scenarios.test.ts --environment jsdom | grep -E "scenarios=|failed"
python3 tests/engine/compare.py /tmp/engine_scenarios.json $DB 10
