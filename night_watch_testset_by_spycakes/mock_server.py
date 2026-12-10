#!/usr/bin/env python3
"""
Reference Night Watch service built on the test set's oracle.

This is NOT a submission: it "compiles" rules by looking their English text up in
compiler_cases.json, so it only understands the rule texts used by this test set.
It exists to prove the harness itself: run it, point run_tests.py at it, and every
graded delivery must pass. If it does not, the harness is wrong, not your service.

  python mock_server.py --port 8099
  python run_tests.py --url http://127.0.0.1:8099
"""
import argparse
import json
import os
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from oracle import MONEY_IN, MONEY_OUT, Night, canonical, validate

HERE = os.path.dirname(os.path.abspath(__file__))
with open(os.path.join(HERE, "compiler_cases.json"), encoding="utf-8") as fh:
    CASES = {c["text"]: c for c in json.load(fh)["cases"]}


MUTANT = None   # set by --mutant: a deliberately broken service, to prove the tests catch it
MUTANTS = {
    "noorder": "processes events in arrival order (no reordering buffer)",
    "nostale": "processes a late copy of a given-up seq instead of answering STALE_SEQ",
    "nodup": "re-processes duplicates instead of replaying the first answer",
    "nocap": "ignores hold_capacity_per_hour",
    "nofreeze": "never freezes accounts",
    "notie": "breaks priority ties by id descending instead of code-point ascending",
    "boolnum": "echoes boolean facts as 0/1",
    "nomismatch": "answers a same-seq/different-payload copy with the stored answer",
}


class CompileError(Exception):
    pass


def compile_ruleset(rs):
    out = []
    for r in rs["rules"]:
        c = CASES.get(r["text"])
        if c is None:
            raise CompileError(r["id"])
        then = dict(c["then"], freeze=False) if MUTANT == "nofreeze" else c["then"]
        out.append({"id": r["id"], "priority": r["priority"], "enabled": r["enabled"],
                    "when": c["when"], "then": then, "stop": c["stop"]})
    if MUTANT == "notie":
        out.sort(key=lambda r: r["id"], reverse=True)
        for i, r in enumerate(out):
            r["priority"] = r["priority"] * 1000 + i
    return {"version": rs["version"], "default": rs["default"], "rules": out}


class Session:
    def __init__(self, config):
        self.cond = threading.Condition()
        self.night = Night(compile_ruleset)
        self.accounts = {a["account_id"] for a in config["accounts"]}
        self.gap = config.get("gap_timeout_ms", 1500) / 1000.0
        self.next = 1
        self.pending = {}      # seq -> (event, canonical, arrival)
        self.done = {}         # seq -> (canonical, status, body)
        self.skipped = set()

    def account_error(self, ev):
        if ev["type"] in MONEY_IN | MONEY_OUT:
            if ev.get("account_id") not in self.accounts:
                return "UNKNOWN_ACCOUNT"
            if ev["type"] == "TRANSFER" and ev.get("rail") == "INTERNAL" and \
                    (ev.get("counterparty") or {}).get("account_id") not in self.accounts:
                return "UNKNOWN_ACCOUNT"
        return None

    def _run(self, ev):
        if MUTANT == "nocap" and ev["type"] == "SESSION_START":
            ev = json.loads(json.dumps(ev))
            ev["config"]["hold_capacity_per_hour"] = 10 ** 9
        st, body, meta = self.night.process(ev)
        if MUTANT == "boolnum" and isinstance(body.get("facts"), dict):
            body = dict(body, facts={k: int(v) if isinstance(v, bool) else v
                                     for k, v in body["facts"].items()})
        return st, body

    def _advance(self):
        moved = False
        while self.next in self.pending:
            ev, canon, _ = self.pending.pop(self.next)
            st, body = self._run(ev)
            self.done[self.next] = (canon, st, body)
            self.next += 1
            moved = True
        if moved:
            self.cond.notify_all()

    def submit(self, ev):
        seq, canon = ev["seq"], canonical(ev)
        with self.cond:
            err = self.account_error(ev)
            if err:
                return 400, {"error": err}
            if MUTANT == "noorder" and seq not in self.done:
                st, body = self._run(ev)
                self.done[seq] = (canon, st, body)
                self.next = max(self.next, seq + 1)
                return st, body
            if seq in self.done:
                c, st, body = self.done[seq]
                if MUTANT == "nodup" and c == canon:
                    return self._run(ev)
                if MUTANT == "nomismatch":
                    return st, body
                return (st, body) if c == canon else (409, {"error": "PAYLOAD_MISMATCH"})
            if MUTANT == "nostale" and seq in self.skipped:
                st, body = self._run(ev)
                self.done[seq] = (canon, st, body)
                return st, body
            if seq in self.skipped or seq < self.next:
                return 409, {"error": "STALE_SEQ"}
            if seq in self.pending:
                if self.pending[seq][1] != canon:
                    return 409, {"error": "PAYLOAD_MISMATCH"}
            else:
                if ev["type"] in ("SESSION_START", "RULES_UPDATE"):
                    rs = ev["config"]["rules"] if ev["type"] == "SESSION_START" else ev["rules"]
                    try:
                        compile_ruleset(rs)
                    except CompileError as e:
                        return 422, {"error": "COMPILATION_FAILED", "rule": str(e)}
                self.pending[seq] = (ev, canon, time.monotonic())
            while True:
                self._advance()
                if seq in self.done:
                    c, st, body = self.done[seq]
                    return (st, body) if c == canon else (409, {"error": "PAYLOAD_MISMATCH"})
                if seq in self.skipped:
                    return 409, {"error": "STALE_SEQ"}
                deadline = min(a for _, _, a in self.pending.values()) + self.gap
                now = time.monotonic()
                if now >= deadline:
                    self.skipped.add(self.next)     # give the missing seq up
                    self.next += 1
                    continue
                self.cond.wait(deadline - now)


SESSIONS = {}
SESSIONS_LOCK = threading.Lock()


def decide(raw):
    try:
        obj = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        return 400, {"error": "MALFORMED_JSON"}
    err = validate(obj)
    if err:
        return 400, {"error": err}
    sid = obj["session_id"]
    with SESSIONS_LOCK:
        sess = SESSIONS.get(sid)
        if sess is None:
            if obj["type"] != "SESSION_START":
                return 400, {"error": "UNKNOWN_SESSION"}
            sess = SESSIONS[sid] = Session(obj["config"])
    return sess.submit(obj)


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def _send(self, status, body):
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path.rstrip("/") == "/health":
            self._send(200, {"status": "ok"})
        else:
            self._send(404, {"error": "NOT_FOUND"})

    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(n)
        if self.path.rstrip("/") != "/decide":
            self._send(404, {"error": "NOT_FOUND"})
            return
        try:
            st, body = decide(raw)
        except Exception as e:  # a bug in the mock, not in the tested service
            st, body = 500, {"error": "INTERNAL", "detail": f"{type(e).__name__}: {e}"}
        self._send(st, body)

    def log_message(self, *a):
        pass


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8099)
    ap.add_argument("--mutant", choices=sorted(MUTANTS), help="run a deliberately broken variant")
    a = ap.parse_args()
    global MUTANT
    MUTANT = a.mutant
    srv = ThreadingHTTPServer((a.host, a.port), Handler)
    srv.daemon_threads = True
    print(f"mock Night Watch on http://{a.host}:{a.port}  ({len(CASES)} known rule texts)"
          + (f"  MUTANT {a.mutant}: {MUTANTS[a.mutant]}" if a.mutant else ""), flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
