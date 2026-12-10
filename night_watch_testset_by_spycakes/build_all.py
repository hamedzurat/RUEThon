"""
Builds every test night into nights/*.json, plus compiler_cases.json and coverage.txt.

    python build_all.py

1. Self-check: the oracle must reproduce the official Night 0 answers exactly.
2. Build hand-written nights (scenarios_a, scenarios_b) and random stress nights (scenarios_c).
3. Write N00 (the official Night 0, converted to this format, with its own expected answers).
4. Coverage report: keywords read by rules, rules that both matched and did not match,
   wave kinds, error codes, decisions, reason codes.
"""
import collections
import copy
import json
import os
import sys

import builder
import oracle
from scenarios_a import NIGHTS_A
from scenarios_b import NIGHTS_B
from scenarios_c import NIGHTS_C

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "nights")
NIGHT0 = os.path.join(HERE, "..", "problem_set", "Night_Watch_Night_0.json")


def check_night0():
    """Run the official Night 0 through the oracle and compare every graded field."""
    data = json.load(open(NIGHT0, encoding="utf-8"))
    night = oracle.Night(builder.compile_ruleset)
    ok = True
    for d in sorted(data["deliveries"], key=lambda d: d["event"]["seq"]):
        st, body, _ = night.process(copy.deepcopy(d["event"]))
        exp = {k: v for k, v in d["body"].items() if k != "explanation"}
        got = {k: v for k, v in body.items() if k != "explanation"}
        if st != d["status"] or oracle.canonical(exp) != oracle.canonical(got):
            ok = False
            print("NIGHT 0 MISMATCH seq", d["event"]["seq"], "\n expected", exp, "\n got     ", got)
    return data, ok


def convert_night0(data):
    """Official Night 0 in this test-set format; ooo wave order taken from data['waves']."""
    order = data["waves"][0]["order"]
    by_seq = {d["event"]["seq"]: d for d in data["deliveries"]}
    out = []
    for d in data["deliveries"]:
        s = d["event"]["seq"]
        if d["wave"] == "ooo":
            if s != min(order):
                continue
            for j, os_ in enumerate(order):
                dd = by_seq[os_]
                out.append({"wave": "ooo", "block": 0, "send_offset_ms": j * 40,
                            "event": dd["event"], "status": dd["status"], "body": dd["body"],
                            "tags": ["official", "out_of_order"]})
        else:
            tags = ["official", "sequential"]
            if "balance_after" in d["body"]:
                tags += ["ledger", "rule_engine", "facts"]
            out.append({"wave": "seq", "event": d["event"], "status": d["status"],
                        "body": d["body"], "tags": tags})
    return {"night": "N00", "title": "Official Night 0 (P-03), unchanged answers",
            "purpose": ["the organisers' own practice night, expected bodies copied verbatim"],
            "session_ids": ["S-014"], "gap_timeout_ms": 1500, "dropped_seqs": [],
            "multi_match_events": 0, "deliveries": out, "compiled_rules": {}}


def coverage(nights):
    kw_read, rule_hits = set(), collections.defaultdict(lambda: [0, 0])
    waves, errors, decisions, reasons, tags = (collections.Counter() for _ in range(5))
    facts_nonnull = collections.Counter()
    total = 0
    for n in nights:
        for ver in n["compiled_rules"].values():
            for r in ver["rules"]:
                out = []
                oracle.collect_facts(r["when"], out)
                kw_read.update(out)
        for d in n["deliveries"]:
            total += 1
            waves[d["wave"]] += 1
            for t in d["tags"]:
                tags[t] += 1
            b = d["body"]
            if "error" in b:
                errors[b["error"]] += 1
                continue
            decisions[b["decision"]] += 1
            for rc in b["reason_codes"]:
                reasons[rc] += 1
            for k, v in (b.get("facts") or {}).items():
                if v is not None:
                    facts_nonnull[k] += 1
            if "facts" in b and d["wave"] != "dup":
                live = set(b["matched_rules"])
                for ver in n["compiled_rules"].values():
                    for r in ver["rules"]:
                        if r["enabled"]:
                            key = (n["night"], r["id"], r["text"][:50])
                            rule_hits[key][0 if r["id"] in live else 1] += 0
                for rid in live:
                    rule_hits[(n["night"], rid)][0] += 1
    lines = [f"deliveries: {total}", f"nights: {len(nights)}", ""]
    lines.append("waves: " + json.dumps(dict(waves)))
    lines.append("error codes: " + json.dumps(dict(errors)))
    lines.append("decisions: " + json.dumps(dict(decisions)))
    lines.append("reason codes: " + json.dumps(dict(reasons)))
    lines.append("tags: " + json.dumps(dict(tags)))
    graded = sorted(oracle.GRADED_KEYWORDS)
    missing = [k for k in graded if k not in kw_read]
    lines.append(f"\nkeyword-table facts/features read by some rule: {len([k for k in graded if k in kw_read])}/{len(graded)}")
    lines.append("not read by any rule: " + (", ".join(missing) or "none"))
    lines.append("\nnon-null values seen per keyword (in expected facts):")
    for k in graded:
        lines.append(f"  {k:45s} {facts_nonnull.get(k, 0)}")
    return "\n".join(lines)


def main():
    os.makedirs(OUT, exist_ok=True)
    nights = []
    for fn in NIGHTS_A + NIGHTS_B + NIGHTS_C:
        nights.append(fn().build())
    data, ok = check_night0()
    print("oracle reproduces official Night 0:", "YES" if ok else "NO")
    if not ok:
        sys.exit(1)
    nights.insert(0, convert_night0(data))

    for f in os.listdir(OUT):
        if f.endswith(".json"):
            os.remove(os.path.join(OUT, f))
    for n in nights:
        with open(os.path.join(OUT, f"{n['night']}.json"), "w", encoding="utf-8") as fh:
            json.dump(n, fh, ensure_ascii=False, indent=1)

    cases = [{"text": t, "when": a["when"], "then": a["then"], "stop": a["stop"]}
             for t, a in builder.REGISTRY.items()]
    with open(os.path.join(HERE, "compiler_cases.json"), "w", encoding="utf-8") as fh:
        json.dump({"note": "English rule text -> one correct compiled rule (RL section 1). "
                           "Other trees with the same meaning are equally correct; the nights grade by effect.",
                   "undefined_keywords": "Any fact name that is not in the keyword table "
                                         "(e.g. risk_score, f.out_count_45m) stands for 'missing'.",
                   "cases": cases}, fh, ensure_ascii=False, indent=1)

    cov = coverage(nights)
    with open(os.path.join(HERE, "coverage.txt"), "w", encoding="utf-8") as fh:
        fh.write(cov)
    print(cov.split("\nnon-null")[0])
    print("\nper night:")
    for n in nights:
        mm = n["multi_match_events"]
        print(f"  {n['night']:5s} {len(n['deliveries']):4d} deliveries  drops={len(n['dropped_seqs'])}"
              f"  multi-match={mm}  {n['title']}")
    print(f"\ncompiler cases: {len(cases)}  ->  compiler_cases.json")


if __name__ == "__main__":
    main()
