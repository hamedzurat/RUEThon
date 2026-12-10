#!/usr/bin/env python3
"""
Proves the test set has teeth: starts the reference mock with each deliberate bug
(mock_server.py --mutant X) and checks that run_tests.py fails it.

  python mutation_check.py              # every mutant, in parallel
  python mutation_check.py nodup nocap  # just these
"""
import json
import os
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from mock_server import MUTANTS  # noqa: E402


def one(args):
    i, m = args
    port = 8150 + i
    srv = subprocess.Popen([sys.executable, os.path.join(HERE, "mock_server.py"), "--port", str(port),
                            "--mutant", m], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    rep = os.path.join(tempfile.gettempdir(), f"nw_mutant_{m}.json")
    try:
        subprocess.run([sys.executable, os.path.join(HERE, "run_tests.py"), "--url", f"http://127.0.0.1:{port}",
                        "--report", rep, "--health-wait", "20"],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=900)
        with open(rep, encoding="utf-8") as fh:
            r = json.load(fh)
    finally:
        srv.terminate()
    p, t = r["total"]["graded"]
    nights = [k for k, v in r["nights"].items() if v["graded"][0] < v["graded"][1]]
    return m, p, t, nights, r["total"]["failing_fields"]


def main():
    ms = sys.argv[1:] or sorted(MUTANTS)
    t0 = time.monotonic()
    with ThreadPoolExecutor(max_workers=len(ms)) as ex:
        res = list(ex.map(one, enumerate(ms)))
    print(f"{'mutant':<11} {'graded pass':>13}  caught by")
    caught = 0
    for m, p, t, nights, fields in res:
        caught += p < t
        print(f"{m:<11} {p:6d}/{t:<6d}  {'CAUGHT' if p < t else 'MISSED'}  {len(nights)} nights: "
              f"{', '.join(nights[:12])}{' ...' if len(nights) > 12 else ''}")
        print(f"{'':<11} {MUTANTS[m]}; failing fields {fields}")
    print(f"\n{caught}/{len(res)} mutants caught in {time.monotonic() - t0:.0f}s")
    sys.exit(0 if caught == len(res) else 1)


if __name__ == "__main__":
    main()
