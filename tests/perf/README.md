# Speed test (scratch database only)

Never run this on the live Supabase: the journal can not be deleted (by design), so fake bills would stay forever.

    createdb perf
    psql -d perf -f tests/99_local_test_stub.sql
    for f in supabase/migrations/*.sql; do psql -v ON_ERROR_STOP=1 -d perf -f $f; done
    psql -d perf -f tests/perf/01_generate.sql          # 7 lakh entries, 22.4 lakh lines (about 1 minute)
    psql -d perf -f tests/perf/02_read_tests.sql        # reads
    pgbench -n -f tests/perf/w_big.sql -c 8 -j 1 -T 15 perf   # writes (also w_spread.sql, w_big_slow.sql, w_spread_slow.sql)
    psql -d perf -v N=100000 -f tests/perf/03_old_design_load.sql   # the old design: whole company at login

## Result of 2026-12-18 (sandbox: 1 CPU core, 4 GB RAM, PostgreSQL 16 with shared_buffers 1 GB - a small machine, so read the numbers as a floor, not as Supabase's speed)

Data: 1 big company (500,000 entries, 1.6 M lines) + 100 small ones (2,000 entries each). All entries balanced.
Size: about 1.1 KB per entry (table + indexes), 790 MB for 700,000 entries.

| What | Time |
| --- | --- |
| Trial balance, whole history, 1.6 M lines | about 0.5 s (small company: 4 ms) |
| Newest 50 entries (list page 1) | under 1 ms; page 1000 (offset 50,000): 12 ms |
| One account for one month, first 50 lines | 10 ms |
| One customer: last 100 lines / whole balance | under 1 ms |
| One account balance as of today | 52 ms |
| Profit and loss total for one month | 20 ms |
| Post one 4-line entry, 1 client, 7 lakh entries already in | 0.9 ms (1,150 per second) |
| 8 clients at once, same company / 100 companies | 850 / 900 per second, no duplicate numbers, nothing unbalanced |
| 8 clients, each holding its transaction 50 ms after taking the number: same company | 19 per second (= 1 / 0.05 s: they queue) |
| ... same but spread over 100 companies | 129 per second |
| OLD design, 100,000 bills: what login downloads | 51 MB, 4 s on the server |
| OLD design, 300,000 bills | server killed (out of memory) |

Findings: (1) reading is fast because of the indexes; only the whole-history trial balance grows with the data (needs saved period balances later). (2) Posting is fast; one company's entries queue behind the number counter for as long as a command holds its transaction after taking the number - so every server command must take the document / entry number LAST, right before commit, and stay short. (3) The old design (whole company at login) is not usable at this size.
