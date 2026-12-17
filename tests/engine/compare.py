#!/usr/bin/env python3
"""Compares the SERVER costing state (SQL) with the LOCAL engine (JavaScript) on the scenarios written by gen-scenarios.test.ts.
Zero tolerance: every number must be identical to the last digit. Usage: compare.py scenarios.json [dbname] [max_reports]"""
import json, sys, uuid, math
import psycopg2, psycopg2.extras
path = sys.argv[1]; dbn = sys.argv[2] if len(sys.argv) > 2 else "eng"; maxrep = int(sys.argv[3]) if len(sys.argv) > 3 else 8
S = json.load(open(path))
conn = psycopg2.connect(dbname=dbn); conn.autocommit = True; cur = conn.cursor()
CO = "eeeeeeee-1111-1111-1111-111111111111"
cur.execute("insert into companies(id,name,code,status) values (%s,'Engine Test','ENG','active') on conflict (id) do nothing", (CO,))

def diff(a, b, path=""):
    """returns the first difference found, or None"""
    if isinstance(a, dict) and isinstance(b, dict):
        for k in sorted(set(a) | set(b)):
            if k not in a: return f"{path}/{k}: missing in LOCAL (server has {json.dumps(b[k])[:80]})"
            if k not in b: return f"{path}/{k}: missing in SERVER (local has {json.dumps(a[k])[:80]})"
            d = diff(a[k], b[k], f"{path}/{k}")
            if d: return d
        return None
    if isinstance(a, list) and isinstance(b, list):
        if len(a) != len(b): return f"{path}: length local {len(a)} vs server {len(b)}"
        for i, (x, y) in enumerate(zip(a, b)):
            d = diff(x, y, f"{path}[{i}]")
            if d: return d
        return None
    if isinstance(a, (int, float)) and isinstance(b, (int, float)) and not isinstance(a, bool) and not isinstance(b, bool):
        if float(a) != float(b): return f"{path}: local {a!r} vs server {b!r}  (difference {float(b)-float(a):.3e})"
        return None
    if a != b: return f"{path}: local {a!r} vs server {b!r}"
    return None

bad = 0; total = 0; reports = []; plan_total = 0; plan_bad = 0; rc_total = 0; rc_bad = 0; rc_conf = 0
for sc in S:
    cur.execute("delete from cloud_docs where company_id=%s", (CO,)); cur.execute("delete from cloud_clock where company_id=%s", (CO,))
    rows = []; chg = 0
    for coll, docs in sc["docs"].items():
        for d in docs:
            chg += 1; rows.append((CO, coll, d["id"] if "id" in d else f"{coll}-{chg}", json.dumps(d), 1, chg))
    psycopg2.extras.execute_values(cur, "insert into cloud_docs(company_id,coll,id,data,rev,chg) values %s", rows)
    for pl in sc.get("plans", []):
        plan_total += 1
        cur.execute("select fifo_plan(cloud_fifo_state(%s,%s,null,%s,'UTC'), %s, %s, %s::jsonb, %s)", (CO, sc["itemId"], sc["today"], pl["qty"], pl["cutoff"], json.dumps(pl["oldAlloc"]), pl["dmg"]))
        gotp = cur.fetchone()[0]
        dp = diff(pl["expected"], gotp)
        if dp:
            plan_bad += 1
            if len(reports) < maxrep: reports.append(f"seed {sc['seed']} PLAN qty={pl['qty']} dmg={pl['dmg']} cutoff={pl['cutoff']}: {dp}")
    for q in sc["queries"]:
        total += 1
        cur.execute("select cloud_fifo_state(%s,%s,%s,%s,'UTC')", (CO, sc["itemId"], q["asOn"], sc["today"]))
        got = cur.fetchone()[0]; got.pop("itemId", None); got.pop("_unalloc", None)
        KEEP = {"id","qty","cost","origCost","remaining","dmgHeld","purRet","sold","other","dmgIn","pDmg","sDmg","scrap","expiry"}
        got["lots"] = [{k: v for k, v in l.items() if k in KEEP} for l in got["lots"]]
        d = diff(q["expected"], got)
        if d:
            bad += 1
            if len(reports) < maxrep: reports.append(f"seed {sc['seed']} asOn={q['asOn']}: {d}")
    for rc in sc.get("rcs", []):
        rc_total += 1
        cur.execute("delete from cloud_docs where company_id=%s", (CO,)); cur.execute("delete from cloud_clock where company_id=%s", (CO,))
        rows = []; chg = 0
        for coll, docs in rc["before"].items():
            for d in docs:
                chg += 1; rows.append((CO, coll, d["id"] if "id" in d else f"{coll}-{chg}", json.dumps(d), 1, chg))
        psycopg2.extras.execute_values(cur, "insert into cloud_docs(company_id,coll,id,data,rev,chg) values %s", rows)
        cur.execute("select cloud_recompute_item(%s,%s,null,%s,%s,'UTC')", (CO, sc["itemId"], chg + 1000, sc["today"]))
        resr = cur.fetchone()[0]
        got_conflict = resr.get("conflict")
        dp = None
        if (got_conflict or None) != (rc["conflict"] or None): dp = f"conflict: local {rc['conflict']!r} vs server {got_conflict!r}"
        else:
            if rc["conflict"]: rc_conf += 1
            for coll in ("bills", "dasti", "stock_movements", "inventory"):
                cur.execute("select id, data from cloud_docs where company_id=%s and coll=%s and not deleted", (CO, coll))
                srv = {i: d for i, d in cur.fetchall()}
                loc = {d["id"]: d for d in rc["after"][coll]}
                dp = diff(loc, srv, f"/{coll}")
                if dp: break
        if dp:
            rc_bad += 1
            if len(reports) < maxrep: reports.append(f"seed {sc['seed']} EDIT/CANCEL {rc['muts']}: {dp}")

print(f"compared {total} states from {len(S)} scenarios: {total-bad} identical, {bad} different")
print(f"compared {rc_total} edit / cancel / old-data recalculations (recomputeItemCost): {rc_total-rc_bad} identical, {rc_bad} different  ({rc_conf} of them are impossible-change conflicts that both sides reported the same way)")
print(f"compared {plan_total} lot allocations (fifoPlan): {plan_total-plan_bad} identical, {plan_bad} different")
for r in reports: print("  DIFF", r)
sys.exit(1 if (bad or plan_bad or rc_bad) else 0)
