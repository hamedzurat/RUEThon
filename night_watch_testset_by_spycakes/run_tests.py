#!/usr/bin/env python3
"""
Night Watch test runner (standard library only, Python 3.8+).

Replays every night in nights/*.json against a running service and grades each
response against the expected answer.

  python run_tests.py --url http://localhost:8000
  python run_tests.py --url https://my-service.example.com --nights N05,N07 --verbose
  python run_tests.py --url http://localhost:8000 --only concurrency --report out.json

Delivery semantics (same as the organisers' night runner, PS section 9):
  * deliveries of a night are sent one after another, each waiting for its answer;
  * consecutive deliveries sharing a "block" number are sent concurrently, the
    i-th one starting send_offset_ms after the block starts (out-of-order waves
    and rush bursts) -- they must be concurrent, because the service is supposed
    to hold a later seq until the earlier ones arrive;
  * wait_before_ms means sleep that long before sending (late copies, duplicates);
  * raw_body deliveries are sent byte-for-byte (malformed JSON etc.);
  * nights run in parallel with each other (--parallel), so session isolation is
    tested too.

By default every session_id gets a per-run suffix, so you can re-run against the
same deployment without hitting duplicates from the previous run.
"""
import argparse
import collections
import json
import os
import re
import sys
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
NIGHTS_DIR = os.path.join(HERE, "nights")
CLIENT_TIMEOUT_S = 10.0
SLOW_MS = 8000
GRADED_FIELDS = ("status", "error", "decision", "reason_codes", "matched_rules", "actions",
                 "balance_after", "facts")
SESSION_RE = re.compile(r'"(T-[A-Za-z0-9_\-]+)"')


# ------------------------------------------------------------------------------ http
def http(method, url, body=None):
    """Returns (status or None, text, ms)."""
    data = None
    headers = {"Accept": "application/json"}
    if body is not None:
        data = body if isinstance(body, bytes) else body.encode("utf-8")
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    t0 = time.monotonic()
    try:
        with urllib.request.urlopen(req, timeout=CLIENT_TIMEOUT_S) as r:
            text = r.read().decode("utf-8", "replace")
            return r.status, text, (time.monotonic() - t0) * 1000
    except urllib.error.HTTPError as e:
        try:
            text = e.read().decode("utf-8", "replace")
        except Exception:
            text = ""
        return e.code, text, (time.monotonic() - t0) * 1000
    except Exception as e:  # timeout, refused, reset ...
        return None, f"{type(e).__name__}: {e}", (time.monotonic() - t0) * 1000


def wait_health(base, seconds):
    deadline = time.monotonic() + seconds
    last = None
    while time.monotonic() < deadline:
        st, text, ms = http("GET", base + "/health")
        if st == 200:
            print(f"health: 200 in {ms:.0f} ms  {text[:120]}")
            return True
        last = (st, text[:200])
        time.sleep(2)
    print(f"health: no 200 from {base}/health within {seconds}s (last: {last})")
    return False


# ------------------------------------------------------------------------------ grading
def jkind(v):
    if v is None:
        return "null"
    if isinstance(v, bool):
        return "bool"
    if isinstance(v, (int, float)):
        return "number"
    if isinstance(v, str):
        return "string"
    if isinstance(v, list):
        return "array"
    return "object"


def strict_eq(a, b):
    """JSON equality where true != 1, 15 == 15.0, lists ordered."""
    ka, kb = jkind(a), jkind(b)
    if ka != kb:
        return False
    if ka == "array":
        return len(a) == len(b) and all(strict_eq(x, y) for x, y in zip(a, b))
    if ka == "object":
        return a.keys() == b.keys() and all(strict_eq(a[k], b[k]) for k in a)
    return a == b


def grade(exp, status, text, ms):
    """Returns (fails: list[(field, detail)], warns: list[str])."""
    fails, warns = [], []
    if status is None:
        return [("status", f"no response ({text})")], warns
    if ms > SLOW_MS:
        fails.append(("status", f"took {ms:.0f} ms (> {SLOW_MS} ms counts as a timeout)"))
    try:
        got = json.loads(text) if text.strip() else None
    except ValueError:
        fails.append(("status", f"HTTP {status} with a body that is not JSON: {text[:120]!r}"))
        return fails, warns
    if status != exp["status"]:
        fails.append(("status", f"expected HTTP {exp['status']}, got {status}"
                                f" {json.dumps(got)[:160] if got is not None else ''}"))
        return fails, warns
    if not isinstance(got, dict):
        fails.append(("status", f"body is not a JSON object: {text[:120]!r}"))
        return fails, warns
    eb = exp["body"]
    if exp["status"] != 200:
        if got.get("error") != eb["error"]:
            fails.append(("error", f"expected error {eb['error']}, got {got.get('error')!r}"))
        return fails, warns

    for f in ("decision", "reason_codes", "matched_rules", "actions"):
        if f not in got:
            fails.append((f, f"missing '{f}' (expected {json.dumps(eb[f])})"))
        elif not strict_eq(got[f], eb[f]):
            fails.append((f, f"expected {json.dumps(eb[f])}, got {json.dumps(got[f])}"))
    if "balance_after" in eb:
        if "balance_after" not in got:
            fails.append(("balance_after", f"missing (expected {eb['balance_after']})"))
        elif not strict_eq(got["balance_after"], eb["balance_after"]):
            fails.append(("balance_after", f"expected {eb['balance_after']}, got {json.dumps(got['balance_after'])}"))
    ef = eb.get("facts")
    gf = got.get("facts")
    if ef:
        if not isinstance(gf, dict):
            fails.append(("facts", f"missing 'facts' object (expected {json.dumps(ef, ensure_ascii=False)[:200]})"))
        else:
            bad = []
            for k, v in ef.items():
                if k not in gf:
                    bad.append(f"{k}: missing (expected {json.dumps(v, ensure_ascii=False)})")
                elif not strict_eq(gf[k], v):
                    bad.append(f"{k}: expected {json.dumps(v, ensure_ascii=False)}, got {json.dumps(gf[k], ensure_ascii=False)}")
            if bad:
                fails.append(("facts", "; ".join(bad)))
            extra = sorted(set(gf) - set(ef))
            if extra:
                warns.append(f"extra facts echoed: {', '.join(extra)}")
    elif isinstance(gf, dict) and gf:
        warns.append(f"facts echoed where none expected: {', '.join(sorted(gf))}")
    if "explanation" in eb and not (isinstance(got.get("explanation"), str) and got["explanation"].strip()):
        warns.append("no explanation on a money event")
    return fails, warns


# ------------------------------------------------------------------------------ running
def suffix_event(ev, sfx):
    if not sfx or not isinstance(ev, dict):
        return ev
    ev = dict(ev)
    if isinstance(ev.get("session_id"), str):
        ev["session_id"] = ev["session_id"] + sfx
    return ev


def suffix_raw(raw, sfx):
    if not sfx:
        return raw
    return SESSION_RE.sub(lambda m: '"' + m.group(1) + sfx + '"', raw)


def body_of(d, sfx):
    if "raw_body" in d:
        return suffix_raw(d["raw_body"], sfx).encode("utf-8")
    return json.dumps(suffix_event(d["event"], sfx), ensure_ascii=False).encode("utf-8")


def groups(deliveries):
    i, n = 0, len(deliveries)
    while i < n:
        b = deliveries[i].get("block")
        if b is None:
            yield [i]
            i += 1
            continue
        j = i
        while j < n and deliveries[j].get("block") == b:
            j += 1
        yield list(range(i, j))
        i = j


def run_night(night, url, sfx, verbose):
    dl = night["deliveries"]
    results = [None] * len(dl)

    def send(i, delay_s=0.0):
        if delay_s > 0:
            time.sleep(delay_s)
        d = dl[i]
        st, text, ms = http("POST", url + "/decide", body_of(d, sfx))
        fails, warns = grade(d, st, text, ms)
        results[i] = {"status": st, "text": text, "ms": ms, "fails": fails, "warns": warns}

    t_night = time.monotonic()
    for g in groups(dl):
        first = dl[g[0]]
        if first.get("wait_before_ms"):
            time.sleep(first["wait_before_ms"] / 1000.0)
        if len(g) == 1 and first.get("block") is None:
            send(g[0])
        else:
            ths = [threading.Thread(target=send, args=(i, dl[i].get("send_offset_ms", 0) / 1000.0))
                   for i in g]
            for t in ths:
                t.start()
            for t in ths:
                t.join()
        if verbose:
            for i in g:
                r = results[i]
                mark = "ok  " if not r["fails"] else "FAIL"
                ev = dl[i].get("event") or {}
                print(f"  [{night['night']}] {mark} #{i:<4} {dl[i]['wave']:<8} seq={ev.get('seq', '-')!s:<4}"
                      f" {ev.get('type', 'raw') if isinstance(ev, dict) else 'raw':<15} {r['ms']:6.0f}ms"
                      + ("" if not r["fails"] else "  " + " | ".join(f"{f}: {x}" for f, x in r["fails"])))
    return results, time.monotonic() - t_night


def describe(d):
    ev = d.get("event")
    if isinstance(ev, dict):
        return f"seq={ev.get('seq')} {ev.get('type')}"
    return "raw body"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--url", required=True, help="service base URL, e.g. http://localhost:8000")
    ap.add_argument("--nights", default="", help="comma list of nights (default: all), e.g. N00,N05,N23a")
    ap.add_argument("--only", default="", help="grade only deliveries carrying one of these tags (comma list)")
    ap.add_argument("--parallel", type=int, default=8, help="nights run at the same time (default 8)")
    ap.add_argument("--no-suffix", action="store_true", help="send session_ids exactly as in the files")
    ap.add_argument("--suffix", default=None, help="use this session suffix instead of a random one")
    ap.add_argument("--report", default="report.json", help="where to write the JSON report")
    ap.add_argument("--health-wait", type=int, default=90, help="seconds to wait for GET /health (cold start)")
    ap.add_argument("--verbose", "-v", action="store_true", help="print every delivery")
    ap.add_argument("--show", type=int, default=3, help="failures printed per night (default 3)")
    args = ap.parse_args()
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")

    url = args.url.rstrip("/")
    sfx = "" if args.no_suffix else (args.suffix if args.suffix is not None
                                     else "-r" + format(int(time.time() * 1000) % 36 ** 6, "x"))
    want = [x.strip() for x in args.nights.split(",") if x.strip()]
    only = {x.strip() for x in args.only.split(",") if x.strip()}

    files = sorted(f for f in os.listdir(NIGHTS_DIR) if f.endswith(".json"))
    nights = []
    for f in files:
        with open(os.path.join(NIGHTS_DIR, f), encoding="utf-8") as fh:
            n = json.load(fh)
        if want and n["night"] not in want:
            continue
        nights.append(n)
    if not nights:
        sys.exit("no nights selected")
    print(f"{len(nights)} nights, {sum(len(n['deliveries']) for n in nights)} deliveries, "
          f"session suffix {sfx!r}, parallel {args.parallel}")

    if not wait_health(url, args.health_wait):
        sys.exit(2)

    t0 = time.monotonic()
    out = {}
    with ThreadPoolExecutor(max_workers=max(1, args.parallel)) as ex:
        futs = {n["night"]: ex.submit(run_night, n, url, sfx, args.verbose) for n in nights}
        for n in nights:
            res, secs = futs[n["night"]].result()
            out[n["night"]] = (n, res, secs)
            bad = sum(1 for r in res if r["fails"])
            print(f"  finished {n['night']:<5} {len(res) - bad:4d}/{len(res):<4d} in {secs:5.1f}s")
    wall = time.monotonic() - t0

    # ---------------------------------------------------------------------- aggregate
    tot = collections.Counter()
    by_tag = collections.defaultdict(collections.Counter)
    by_wave = collections.defaultdict(collections.Counter)
    by_field = collections.Counter()
    warn_kinds = collections.Counter()
    lat = []
    report = {"url": url, "suffix": sfx, "wall_seconds": round(wall, 1), "nights": {}}
    lines = []
    for nid, (n, res, secs) in out.items():
        nt = collections.Counter()
        failures = []
        first_div = None
        for i, (d, r) in enumerate(zip(n["deliveries"], res)):
            tags = set(d.get("tags", []))
            if only and not (tags & only):
                continue
            assumption = "assumption:multi_match" in tags
            bucket = "assumption" if assumption else "graded"
            ok = not r["fails"]
            lat.append(r["ms"])
            nt[bucket + "_total"] += 1
            nt[bucket + "_pass"] += ok
            tot[bucket + "_total"] += 1
            tot[bucket + "_pass"] += ok
            for t in tags:
                by_tag[t]["total"] += 1
                by_tag[t]["pass"] += ok
            by_wave[d["wave"]]["total"] += 1
            by_wave[d["wave"]]["pass"] += ok
            for w in r["warns"]:
                warn_kinds[w.split(":")[0]] += 1
            if not ok:
                for f, _ in r["fails"]:
                    if not assumption:
                        by_field[f] += 1
                item = {"index": i, "wave": d["wave"], "what": describe(d), "note": d.get("note"),
                        "tags": sorted(tags), "fails": [{"field": f, "detail": x} for f, x in r["fails"]],
                        "expected": {"status": d["status"], "body": d["body"]},
                        "got": {"status": r["status"], "body": r["text"][:2000]}, "ms": round(r["ms"])}
                failures.append(item)
                if first_div is None and not assumption:
                    first_div = item
        report["nights"][nid] = {
            "title": n["title"], "seconds": round(secs, 1),
            "graded": [nt["graded_pass"], nt["graded_total"]],
            "assumption_multi_match": [nt["assumption_pass"], nt["assumption_total"]],
            "first_divergence": first_div, "failures": failures,
            "warnings": [{"index": i, "what": describe(d), "warns": r["warns"]}
                         for i, (d, r) in enumerate(zip(n["deliveries"], res)) if r["warns"]],
        }
        if nt["graded_total"] or nt["assumption_total"]:
            mark = "PASS" if nt["graded_pass"] == nt["graded_total"] else "FAIL"
            extra = (f"  (+multi-match assumption {nt['assumption_pass']}/{nt['assumption_total']})"
                     if nt["assumption_total"] else "")
            lines.append(f"{mark} {nid:<5} {nt['graded_pass']:4d}/{nt['graded_total']:<4d} {n['title'][:62]}{extra}")
            shown = [f for f in failures if "assumption:multi_match" not in f["tags"]][:args.show]
            for f in shown:
                lines.append(f"       #{f['index']:<4} {f['wave']:<8} {f['what']:<26}"
                             + " | ".join(f"{x['field']}: {x['detail']}" for x in f["fails"])[:300])
                if f.get("note"):
                    lines.append(f"             note: {f['note']}")

    print("\n================ per night (graded = everything except the multi-match assumption)")
    print("\n".join(lines))
    print("\n================ per tag")
    for t in sorted(by_tag):
        c = by_tag[t]
        print(f"  {t:<24} {c['pass']:5d}/{c['total']:<5d} {100 * c['pass'] / max(1, c['total']):6.1f}%")
    print("\n================ per wave")
    for w in sorted(by_wave):
        c = by_wave[w]
        print(f"  {w:<24} {c['pass']:5d}/{c['total']:<5d} {100 * c['pass'] / max(1, c['total']):6.1f}%")
    if by_field:
        print("\n================ failing fields (graded deliveries)")
        for f in GRADED_FIELDS:
            if by_field[f]:
                print(f"  {f:<16} {by_field[f]}")
    if warn_kinds:
        print("\n================ warnings (not failures)")
        for w, c in warn_kinds.most_common():
            print(f"  {c:5d}  {w}")
    lat.sort()
    if lat:
        def pct(p):
            return lat[min(len(lat) - 1, int(p * len(lat)))]
        print(f"\nlatency ms: p50 {pct(.5):.0f}  p95 {pct(.95):.0f}  max {lat[-1]:.0f}"
              f"   (requests waiting for a dropped seq sit ~gap_timeout by design)")
    g_p, g_t = tot["graded_pass"], tot["graded_total"]
    a_p, a_t = tot["assumption_pass"], tot["assumption_total"]
    print(f"\nTOTAL graded {g_p}/{g_t} = {100 * g_p / max(1, g_t):.2f}%"
          + (f"   multi-match assumption {a_p}/{a_t}" if a_t else "")
          + f"   wall {wall:.1f}s")
    report["total"] = {"graded": [g_p, g_t], "assumption_multi_match": [a_p, a_t],
                       "by_tag": {t: [c["pass"], c["total"]] for t, c in by_tag.items()},
                       "by_wave": {w: [c["pass"], c["total"]] for w, c in by_wave.items()},
                       "failing_fields": dict(by_field)}
    with open(args.report, "w", encoding="utf-8") as fh:
        json.dump(report, fh, ensure_ascii=False, indent=1)
    print(f"report: {os.path.abspath(args.report)}")
    sys.exit(0 if g_p == g_t else 1)


if __name__ == "__main__":
    main()
