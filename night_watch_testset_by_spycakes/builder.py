"""
Scenario DSL. A night is written as a list of events plus a delivery plan (out of order,
bursts, drops, late copies, duplicates, invalid copies, ...). Expected responses come from
the oracle, which processes the night exactly as a correct service would.
"""
from __future__ import annotations

import copy
import datetime as dt
import json
import random

import oracle
from oracle import MONEY_IN, MONEY_OUT, Night, canonical, validate

ABSENT = object()              # "field not present at all"

# ------------------------------------------------------------------- rules & registry
REGISTRY: dict[str, dict] = {}         # English text -> {"when", "then", "stop"}


def L(fact, op, value=None):
    return {"fact": fact, "op": op, "value": value}


def ALL(*c):
    return {"all": list(c)}


def ANY(*c):
    return {"any": list(c)}


def NOT(c):
    return {"not": c}


def rule(rid, priority, text, when, decision, reason, freeze=False, stop=False, enabled=True):
    assert decision in ("APPROVE", "HOLD", "DECLINE"), decision
    assert not (freeze and decision != "DECLINE"), "freeze only on DECLINE (RL 1.2)"
    ast = {"when": when, "then": {"decision": decision, "reason": reason, "freeze": freeze},
           "stop": stop}
    if text in REGISTRY and canonical(REGISTRY[text]) != canonical(ast):
        raise ValueError(f"same text, two meanings: {text}")
    REGISTRY[text] = ast
    return {"id": rid, "priority": priority, "enabled": enabled, "text": text}


def ruleset(version, rules, default=("APPROVE", "NONE")):
    return {"version": version, "default": {"decision": default[0], "reason": default[1]},
            "rules": rules}


def compile_ruleset(rs):
    out = []
    for r in rs["rules"]:
        ast = REGISTRY[r["text"]]
        out.append({"id": r["id"], "priority": r["priority"], "enabled": r["enabled"],
                    "when": ast["when"], "then": ast["then"], "stop": ast["stop"]})
    return {"version": rs["version"], "default": rs["default"], "rules": out}


def cust(cid, segment="SALARIED", age="26-35", acct_age=1460, last_active=1, avg=30000,
         home="Dhaka"):
    return {"id": cid, "segment": segment, "age_band": age, "avg_monthly_out": avg,
            "home_geo": home, "account_age_days": acct_age, "last_active_days": last_active}


# ------------------------------------------------------------------------ night builder
class NB:
    def __init__(self, nid, title, purpose, accounts, rules, cap=5, gap=1500,
                 date="2026-12-10", start="22:00:00", tags=()):
        self.nid = nid
        self.title = title
        self.purpose = purpose
        self.session = f"T-{nid}"
        self.date = dt.date.fromisoformat(date)
        self.events: dict[int, dict] = {}
        self.ops = []
        self.tags = list(tags)
        self.accounts = {a[0] for a in accounts}
        self.gap = gap
        self.seq = 0
        cfg = {"night_start": self._ts(start),
               "night_end": self._ts("04:00:00"),
               "hold_capacity_per_hour": cap,
               "gap_timeout_ms": gap,
               "accounts": [{"account_id": a, "customer_id": c, "balance": b}
                            for a, c, b in accounts],
               "rules": rules}
        self.add(start, "SESSION_START", config=cfg)

    # -- time: times before 12:00 belong to the next calendar day (the night crosses midnight)
    def _ts(self, hhmmss, plus_sec=0):
        if hhmmss.count(":") == 1:
            hhmmss += ":00"
        h, m, s = map(int, hhmmss.split(":"))
        d = self.date + dt.timedelta(days=1) if h < 12 else self.date
        t = dt.datetime(d.year, d.month, d.day, h, m, s) + dt.timedelta(seconds=plus_sec)
        return t.strftime("%Y-%m-%dT%H:%M:%S+06:00")

    def add(self, at, typ, recv_delay=None, **fields):
        self.seq += 1
        s = self.seq
        delay = recv_delay if recv_delay is not None else (s * 3) % 5
        ev = {"session_id": self.session, "seq": s, "received_at": self._ts(at, delay),
              "ts": self._ts(at), "type": typ}
        for k, v in fields.items():
            if v is not ABSENT:
                ev[k] = v
        if self.events:
            prev = self.events[s - 1]
            assert oracle.parse_ts(ev["ts"]) > oracle.parse_ts(prev["ts"]), \
                f"{self.nid}: ts must strictly increase with seq (seq {s})"
        self.events[s] = ev
        return s

    # -- event helpers (field order follows PS 7.3)
    def login(self, at, c, dev, ok, geo=None, **kw):
        return self.add(at, "LOGIN", customer=c, device_id=dev, geo=geo or c["home_geo"],
                        success=ok, **kw)

    def simswap(self, at, c, **kw):
        return self.add(at, "SIM_SWAP", customer=c, **kw)

    def devchange(self, at, c, old, new, **kw):
        return self.add(at, "DEVICE_CHANGE", customer=c, old_device_id=old, new_device_id=new, **kw)

    def reset(self, at, c, dev, method, **kw):
        return self.add(at, "PASSWORD_RESET", customer=c, device_id=dev, method=method, **kw)

    def benadd(self, at, c, acct, bank="Eastern Bank", name="Payee", **kw):
        return self.add(at, "BENEFICIARY_ADD", customer=c,
                        beneficiary={"account_id": acct, "bank": bank, "name": name}, **kw)

    def transfer(self, at, c, acct, amount, payee, first_seen=None, rail="NPSB", dev="D-1",
                 geo=None, memo=ABSENT, bank="Eastern Bank", name="Payee", **kw):
        if rail == "INTERNAL":
            bank = "Byte City Bank"
        return self.add(at, "TRANSFER", customer=c, account_id=acct, amount=amount, rail=rail,
                        device_id=dev, geo=geo or c["home_geo"],
                        counterparty={"account_id": payee, "bank": bank, "name": name,
                                      "first_seen": first_seen},
                        memo=memo, **kw)

    def mfs(self, at, c, acct, amount, agent="AG-1", geo=None, memo=ABSENT, **kw):
        return self.add(at, "MFS_CASHOUT", customer=c, account_id=acct, amount=amount,
                        agent_id=agent, geo=geo or c["home_geo"], memo=memo, **kw)

    def card(self, at, c, acct, amount, card="CARD-1", merchant=("M-1", "GROCERY", "BD"),
             mode="POS", **kw):
        return self.add(at, "CARD_TXN", customer=c, account_id=acct, amount=amount, card_id=card,
                        merchant={"id": merchant[0], "category": merchant[1],
                                  "country": merchant[2]},
                        entry_mode=mode, **kw)

    def bill(self, at, c, acct, amount, category="ELECTRICITY", **kw):
        return self.add(at, "BILL_PAY", customer=c, account_id=acct, amount=amount,
                        biller_category=category, **kw)

    def salary(self, at, c, acct, amount, source="Byte City Garments Ltd", **kw):
        return self.add(at, "SALARY_CREDIT", customer=c, account_id=acct, amount=amount,
                        source=source, **kw)

    def remit(self, at, c, acct, amount, country="AE", **kw):
        return self.add(at, "REMITTANCE_IN", customer=c, account_id=acct, amount=amount,
                        source_country=country, **kw)

    def verdict(self, at, ref, v, **kw):
        return self.add(at, "ANALYST_VERDICT", ref_seq=ref, verdict=v, **kw)

    def update(self, at, rs, **kw):
        return self.add(at, "RULES_UPDATE", rules=rs, **kw)

    def end(self, at, **kw):
        return self.add(at, "SESSION_END", **kw)

    # -- delivery plan operations (applied in finalize, in the order written)
    def ooo(self, *order, stagger=40):
        self.ops.append(("block", list(order), "ooo", stagger))

    def burst(self, seqs, seed=1, stagger=6):
        order = list(seqs)
        random.Random(seed).shuffle(order)
        self.ops.append(("block", order, "burst", stagger))

    def drop(self, s):
        self.ops.append(("drop", s))

    def late(self, s, after, wait=4500):
        self.ops.append(("insert_after", after, {"kind": "late", "seq": s, "wait": wait}))

    def dup(self, s, after=None, wait=0):
        self.ops.append(("insert_after", after or s, {"kind": "dup", "seq": s, "wait": wait}))

    def dup_in_block(self, s):
        self.ops.append(("dup_in_block", s))

    def invalid(self, s, mutate, err, note=""):
        ev = copy.deepcopy(self.events[s])
        mutate(ev)
        self.ops.append(("insert_before", s, {"kind": "invalid", "event": ev, "err": err,
                                              "note": note}))

    def invalid_after(self, after, event, err, note=""):
        self.ops.append(("insert_after", after, {"kind": "invalid", "event": event, "err": err,
                                                 "note": note}))

    def raw(self, before, body, err, note=""):
        self.ops.append(("insert_before", before, {"kind": "raw", "raw": body, "err": err,
                                                   "note": note}))

    def mismatch(self, s, mutate, after, note=""):
        ev = copy.deepcopy(self.events[s])
        mutate(ev)
        self.ops.append(("insert_after", after, {"kind": "mismatch", "event": ev, "seq": s,
                                                 "note": note}))

    def foreign(self, after, event, note=""):
        self.ops.append(("insert_after", after, {"kind": "foreign", "event": event,
                                                 "note": note}))

    # ------------------------------------------------------------------------ finalize
    def build(self):
        items = [{"kind": "seq", "seq": s} for s in sorted(self.events)]
        dropped = set()

        def find(seq, kinds=("seq", "block")):
            for i, it in enumerate(items):
                if it["kind"] == "seq" and it["seq"] == seq and "seq" in kinds:
                    return i
                if it["kind"] == "block" and seq in it["seqs"] and "block" in kinds:
                    return i
            raise KeyError(f"{self.nid}: seq {seq} not found in plan")

        for op in self.ops:
            if op[0] == "block":
                _, order, wave, stagger = op
                pos = min(find(s) for s in order)
                for s in order:
                    items.pop(find(s))
                items.insert(pos, {"kind": "block", "seqs": order, "wave": wave,
                                   "stagger": stagger, "extra": []})
            elif op[0] == "drop":
                s = op[1]
                i = find(s)
                if items[i]["kind"] == "seq":
                    items.pop(i)
                else:
                    items[i]["seqs"].remove(s)
                dropped.add(s)
            elif op[0] == "dup_in_block":
                i = find(op[1], ("block",))
                items[i]["extra"].append(op[1])
            elif op[0] == "insert_after":
                i = find(op[1])
                items.insert(i + 1, op[2])
            elif op[0] == "insert_before":
                i = find(op[1])
                items.insert(i, op[2])

        # ---- run the oracle over the night (seq order, dropped seqs never processed)
        night = Night(compile_ruleset)
        resp, metas = {}, {}
        for s in sorted(self.events):
            if s in dropped:
                continue
            ev = self.events[s]
            assert validate(ev) is None, f"{self.nid} seq {s} invalid: {validate(ev)}"
            assert self._account_error(ev) is None, f"{self.nid} seq {s} unknown account"
            st, body, meta = night.process(copy.deepcopy(ev))
            resp[s], metas[s] = (st, body), meta

        # ---- flatten into deliveries
        out = []
        block_id = 0
        delivered = set()

        def tagset(s, wave):
            st, body = resp[s]
            ev = self.events[s]
            tags = set(self.tags)
            tags.add({"seq": "sequential", "ooo": "out_of_order", "burst": "concurrency",
                      "dup": "idempotency", "late": "out_of_order"}.get(wave, wave))
            if ev["type"] in MONEY_IN | MONEY_OUT:
                tags.add("ledger")
            if metas[s]["engine"]:
                tags.add("rule_engine")
                if body.get("facts"):
                    tags.add("facts")
            if metas[s]["matched"] > 1:
                tags.add("assumption:multi_match")
            if ev["type"] in ("ANALYST_VERDICT",) or body.get("decision") == "HOLD" \
                    or body.get("actions") or "ACCOUNT_FROZEN" in body.get("reason_codes", []) \
                    or "HOLD_CAPACITY_EXCEEDED" in body.get("reason_codes", []):
                tags.add("consequences")
            return sorted(tags)

        def normal(s, wave, extra=None):
            st, body = resp[s]
            d = {"wave": wave, "event": self.events[s], "status": st, "body": body,
                 "tags": tagset(s, wave)}
            if extra:
                d.update(extra)
            return d

        def err_delivery(wave, event, code, status, note="", raw=None, tags=("validation",)):
            d = {"wave": wave}
            if raw is not None:
                d["raw_body"] = raw
            else:
                d["event"] = event
            d.update({"status": status, "body": {"error": code}, "tags": sorted(tags)})
            if note:
                d["note"] = note
            return d

        for it in items:
            k = it["kind"]
            if k == "seq":
                s = it["seq"]
                out.append(normal(s, "seq"))
                delivered.add(s)
            elif k == "block":
                order = list(it["seqs"]) + list(it["extra"])
                for j, s in enumerate(order):
                    wave = it["wave"] if j < len(it["seqs"]) else "dup"
                    out.append(normal(s, wave, {"block": block_id,
                                                "send_offset_ms": j * it["stagger"]}))
                    delivered.add(s)
                block_id += 1
            elif k == "late":
                s = it["seq"]
                assert s in dropped, f"{self.nid}: late copy of seq {s} which was not dropped"
                assert any(x > s for x in delivered), f"{self.nid}: nothing passed seq {s} yet"
                d = err_delivery("late", self.events[s], "STALE_SEQ", 409,
                                 "late copy of a dropped event: its slot was given up",
                                 tags=("out_of_order",))
                d["wait_before_ms"] = it["wait"]
                out.append(d)
            elif k == "dup":
                s = it["seq"]
                assert s in resp, f"{self.nid}: dup of unprocessed seq {s}"
                out.append(normal(s, "dup", {"wait_before_ms": it["wait"]} if it["wait"] else None))
            elif k == "invalid":
                ev = it["event"]
                got = validate(ev) or self._account_error(ev)
                assert got == it["err"], f"{self.nid}: invalid copy gives {got}, wanted {it['err']}"
                out.append(err_delivery("invalid", ev, it["err"], 400, it["note"]))
            elif k == "raw":
                try:
                    got = validate(json.loads(it["raw"]))
                except ValueError:
                    got = "MALFORMED_JSON"
                assert got == it["err"], f"{self.nid}: raw body gives {got}, wanted {it['err']}"
                out.append(err_delivery("invalid", None, it["err"], 400, it["note"], raw=it["raw"]))
            elif k == "mismatch":
                assert it["seq"] in resp, f"{self.nid}: mismatch for unprocessed seq"
                assert canonical(it["event"]) != canonical(self.events[it["seq"]])
                out.append(err_delivery("mismatch", it["event"], "PAYLOAD_MISMATCH", 409,
                                        it["note"] or "same seq, different payload",
                                        tags=("idempotency",)))
            elif k == "foreign":
                assert validate(it["event"]) is None
                out.append(err_delivery("foreign", it["event"], "UNKNOWN_SESSION", 400,
                                        it["note"] or "session never started"))

        multi = sum(1 for m in metas.values() if m["matched"] > 1)
        return {
            "night": self.nid,
            "title": self.title,
            "purpose": self.purpose,
            "session_ids": [self.session],
            "gap_timeout_ms": self.gap,
            "dropped_seqs": sorted(dropped),
            "multi_match_events": multi,
            "deliveries": out,
            "compiled_rules": self._compiled_rules(),
        }

    def _account_error(self, ev):
        if ev.get("type") in MONEY_IN | MONEY_OUT:
            if ev.get("account_id") not in self.accounts:
                return "UNKNOWN_ACCOUNT"
            if ev.get("type") == "TRANSFER" and ev.get("rail") == "INTERNAL" and \
                    ev.get("counterparty", {}).get("account_id") not in self.accounts:
                return "UNKNOWN_ACCOUNT"
        return None

    def _compiled_rules(self):
        out = {}
        for s in sorted(self.events):
            ev = self.events[s]
            rs = ev["config"]["rules"] if ev["type"] == "SESSION_START" else \
                ev["rules"] if ev["type"] == "RULES_UPDATE" else None
            if rs is None:
                continue
            c = compile_ruleset(rs)
            out[f"seq {s} ({rs['version']})"] = {
                "default": c["default"],
                "rules": [{"id": r["id"], "priority": r["priority"], "enabled": r["enabled"],
                           "text": rr["text"], "when": r["when"], "then": r["then"],
                           "stop": r["stop"]}
                          for r, rr in zip(c["rules"], rs["rules"])],
            }
        return out
