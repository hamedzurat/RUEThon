"""
Night Watch reference engine (oracle).

Written ONLY from: Night_Watch_Problem_Statement.pdf, Night_Watch_Rule_Language.pdf,
Byte-City-Rulebook.pdf and Night_Watch_Night_0.json. Section references (PS = Problem
Statement, RL = Rule Language) are given next to each rule of behaviour.

The oracle works on rulesets that are already compiled (condition trees). The test-set
builder keeps the English text -> compiled rule mapping in a registry, so the oracle
never has to read English.

One point is NOT fixed by the documents: how several matching rules combine.
See `aggregate()` and `MULTI_MATCH_ASSUMPTION` below.
"""
from __future__ import annotations

import datetime as dt
import json
import re
import unicodedata

# --------------------------------------------------------------------------- constants

EVENT_TYPES = {
    "ANALYST_VERDICT", "BENEFICIARY_ADD", "BILL_PAY", "CARD_TXN", "DEVICE_CHANGE", "LOGIN",
    "MFS_CASHOUT", "PASSWORD_RESET", "REMITTANCE_IN", "RULES_UPDATE", "SALARY_CREDIT",
    "SESSION_END", "SESSION_START", "SIM_SWAP", "TRANSFER",
}
MONEY_IN = {"SALARY_CREDIT", "REMITTANCE_IN"}                      # PS 10.1
MONEY_OUT = {"TRANSFER", "MFS_CASHOUT", "CARD_TXN", "BILL_PAY"}    # PS 10.1
SEGMENTS = {"STUDENT", "SALARIED", "BUSINESS", "ELDERLY", "EXPAT_FAMILY", "GENERAL"}
AGE_BANDS = {"18-25", "26-35", "36-45", "46-59", "60+"}
RAILS = {"NPSB", "BEFTN", "RTGS", "INTERNAL"}
ENTRY_MODES = {"ONLINE", "POS"}
VERDICTS = {"FRAUD", "LEGIT"}
DECISION_RANK = {"APPROVE": 0, "HOLD": 1, "DECLINE": 2}

# How several matching rules combine is not spelled out in the documents.
# PS 8.2 only says reason_codes come "from the matched rules ... Order matters" and
# matched_rules are "rule ids in evaluation order". The oracle assumes:
#   decision     = most severe matched decision (DECLINE > HOLD > APPROVE)
#   reason_codes = reasons of matched rules in evaluation order, duplicates removed,
#                  "NONE" removed unless it is the only one
# Every delivery where >1 rule matched is tagged "assumption:multi_match" in the test set.
MULTI_MATCH_ASSUMPTION = "most-severe decision; ordered unique reasons without NONE"

TS_RE = re.compile(r"^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\+06:00$")
DATE_RE = re.compile(r"^(\d{4})-(\d{2})-(\d{2})$")
DHAKA = dt.timezone(dt.timedelta(hours=6))

BUILTIN_FACTS = {
    "account.balance", "txn.hour", "txn.geo_is_home", "txn.amount_pct_of_monthly_avg",
    "counterparty.is_new", "counterparty.first_seen_days", "counterparty.confirmed_fraud",
    "counterparty.mins_since_beneficiary_add",
}

# ----------------------------------------------------------------------------- features
# RL section 2, "Features". Tuple layout:
# (kind, event types, key, window minutes, current counts?, filter, field)
#   kind: count | sum | max | distinct | last | since
OUT4 = MONEY_OUT


def _failed(e):
    return e.get("success") is False


def _succeeded(e):
    return e.get("success") is True


def _big(e):
    return _is_int(e.get("amount")) and e["amount"] >= 10000


def _small(e):
    return _is_int(e.get("amount")) and e["amount"] <= 100


def _cp_new(e):
    cp = e.get("counterparty")
    return not isinstance(cp, dict) or cp.get("first_seen") is None


FEATURES = {
    "f.agents_90m": ("distinct", {"MFS_CASHOUT"}, "account_id", 90, True, None, "agent_id"),
    "f.bills_20m": ("count", {"BILL_PAY"}, "account_id", 20, False, None, None),
    "f.card_30m": ("count", {"CARD_TXN"}, "card_id", 30, False, None, None),
    "f.card_cnt_5m": ("count", {"CARD_TXN"}, "card_id", 5, False, None, None),
    "f.card_count_10m": ("count", {"CARD_TXN"}, "card_id", 10, False, None, None),
    "f.card_max_120m": ("max", {"CARD_TXN"}, "card_id", 120, True, None, "amount"),
    "f.card_max_30m": ("max", {"CARD_TXN"}, "card_id", 30, False, None, "amount"),
    "f.card_txn_15m": ("count", {"CARD_TXN"}, "card_id", 15, False, None, None),
    "f.cash_count_60m": ("count", {"MFS_CASHOUT"}, "customer.id", 60, False, None, None),
    "f.cash_max_45m": ("max", {"MFS_CASHOUT"}, "account_id", 45, False, None, "amount"),
    "f.cashouts_10m": ("count", {"MFS_CASHOUT"}, "account_id", 10, False, None, None),
    "f.cp_senders_30m": ("distinct", {"TRANSFER"}, "counterparty.account_id", 30, True, None, "account_id"),
    "f.cust_amt_60m": ("sum", {"TRANSFER", "LOGIN"}, "customer.id", 60, False, None, "amount"),
    "f.dev_big_60m": ("count", {"TRANSFER", "MFS_CASHOUT"}, "device_id", 60, False, _big, None),
    "f.dev_fail_30m": ("count", {"LOGIN"}, "device_id", 30, False, _failed, None),
    "f.dev_people_60m": ("distinct", {"LOGIN", "TRANSFER"}, "device_id", 60, False, None, "customer.id"),
    "f.devices_60m": ("distinct", {"LOGIN"}, "customer.id", 60, False, None, "device_id"),
    "f.failed_25m": ("count", {"LOGIN"}, "customer.id", 25, False, _failed, None),
    "f.failed_logins_20m": ("count", {"LOGIN"}, "customer.id", 20, False, _failed, None),
    "f.failed_logins_30m": ("count", {"LOGIN"}, "customer.id", 30, False, _failed, None),
    "f.failed_logins_45m": ("count", {"LOGIN"}, "customer.id", 45, False, _failed, None),
    "f.failed_logins_60m": ("count", {"LOGIN"}, "customer.id", 60, False, _failed, None),
    "f.last_memo": ("last", {"TRANSFER"}, "account_id", None, False, None, "memo"),
    "f.last_out_memo": ("last", {"TRANSFER", "MFS_CASHOUT"}, "account_id", None, False, None, "memo"),
    "f.last_reset_method": ("last", {"PASSWORD_RESET"}, "customer.id", None, False, None, "method"),
    "f.mins_since_device_change": ("since", {"DEVICE_CHANGE"}, "customer.id", None, False, None, None),
    "f.mins_since_fail": ("since", {"LOGIN"}, "customer.id", None, False, _failed, None),
    "f.mins_since_login": ("since", {"LOGIN"}, "customer.id", None, False, _succeeded, None),
    "f.mins_since_out": ("since", OUT4, "account_id", None, False, None, None),
    "f.mins_since_reset": ("since", {"PASSWORD_RESET"}, "customer.id", None, False, None, None),
    "f.mins_since_sim_swap": ("since", {"SIM_SWAP"}, "customer.id", None, False, None, None),
    "f.new_device": ("last", {"DEVICE_CHANGE"}, "customer.id", None, False, None, "new_device_id"),
    "f.out_cnt_60m": ("count", OUT4, "account_id", 60, False, None, None),
    "f.out_count_10m": ("count", OUT4, "account_id", 10, False, None, None),
    "f.out_count_15m": ("count", OUT4, "account_id", 15, False, None, None),
    "f.out_count_20m": ("count", OUT4, "account_id", 20, False, None, None),
    "f.out_count_25m": ("count", OUT4, "account_id", 25, False, None, None),
    "f.out_count_30m": ("count", OUT4, "account_id", 30, False, None, None),
    "f.out_new_sum_90m": ("sum", {"TRANSFER"}, "account_id", 90, False, _cp_new, "amount"),
    "f.out_sum_30m_inc": ("sum", OUT4, "account_id", 30, True, None, "amount"),
    "f.out_sum_15m": ("sum", OUT4, "account_id", 15, False, None, "amount"),
    "f.out_sum_30m": ("sum", OUT4, "account_id", 30, False, None, "amount"),
    "f.out_sum_60m": ("sum", OUT4, "account_id", 60, False, None, "amount"),
    "f.out_sum_90m": ("sum", OUT4, "account_id", 90, False, None, "amount"),
    "f.payers_60m": ("distinct", {"TRANSFER"}, "counterparty.account_id", 60, False, None, "account_id"),
    "f.senders_15m": ("distinct", {"TRANSFER"}, "counterparty.account_id", 15, True, None, "account_id"),
    "f.senders_to_cp_60m": ("distinct", {"TRANSFER"}, "counterparty.account_id", 60, True, None, "account_id"),
    "f.small_card_10m": ("count", {"CARD_TXN"}, "card_id", 10, False, _small, None),
    "f.tr_max_60m": ("max", {"TRANSFER"}, "account_id", 60, False, None, "amount"),
}
GRADED_KEYWORDS = BUILTIN_FACTS | set(FEATURES)

# ------------------------------------------------------------------------------ helpers


def _is_int(v):
    return isinstance(v, int) and not isinstance(v, bool)


def jtype(v):
    """JSON type name. Booleans are not numbers (RL 1.4)."""
    if v is None:
        return "null"
    if isinstance(v, bool):
        return "bool"
    if isinstance(v, (int, float)):
        return "num"
    if isinstance(v, str):
        return "str"
    if isinstance(v, list):
        return "arr"
    return "obj"


def same(a, b):
    return jtype(a) == jtype(b) and a == b


def parse_ts(v):
    """Epoch seconds for 'YYYY-MM-DDTHH:MM:SS+06:00', or None (PS 7.2)."""
    if not isinstance(v, str):
        return None
    m = TS_RE.match(v)
    if not m:
        return None
    try:
        d = dt.datetime(*map(int, m.groups()), tzinfo=DHAKA)
    except ValueError:
        return None
    return int(d.timestamp())


def valid_date(v):
    if not isinstance(v, str) or not DATE_RE.match(v):
        return False
    try:
        dt.date.fromisoformat(v)
        return True
    except ValueError:
        return False


def get_path(obj, path):
    """event.<path> lookup. Absent or null -> None (missing). Arrays are not addressable."""
    cur = obj
    for seg in path.split("."):
        if not isinstance(cur, dict) or seg not in cur:
            return None
        cur = cur[seg]
        if cur is None:
            return None
    return cur


def canonical(obj):
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


# --------------------------------------------------------------------------- validation
# PS 7.3-7.7 and 8.4. Returns an error code or None. Stateful checks (UNKNOWN_SESSION,
# UNKNOWN_ACCOUNT, duplicates, stale) are left to the caller.

CUSTOMER_SPEC = [("id", "str"), ("segment", SEGMENTS), ("age_band", AGE_BANDS),
                 ("account_age_days", "nonneg"), ("last_active_days", "nonneg"),
                 ("avg_monthly_out", "nonneg"), ("home_geo", "str")]
COUNTERPARTY_SPEC = [("account_id", "str"), ("bank", "str"), ("name", "str"),
                     ("first_seen", "date_or_null")]
BENEFICIARY_SPEC = [("account_id", "str"), ("bank", "str"), ("name", "str")]
MERCHANT_SPEC = [("id", "str"), ("category", "str"), ("country", "str")]

TYPE_SPECS = {
    "ANALYST_VERDICT": [("ref_seq", "pos"), ("verdict", VERDICTS)],
    "BENEFICIARY_ADD": [("customer", CUSTOMER_SPEC), ("beneficiary", BENEFICIARY_SPEC)],
    "BILL_PAY": [("customer", CUSTOMER_SPEC), ("account_id", "str"), ("amount", "pos"),
                 ("biller_category", "str")],
    "CARD_TXN": [("customer", CUSTOMER_SPEC), ("account_id", "str"), ("amount", "pos"),
                 ("card_id", "str"), ("merchant", MERCHANT_SPEC), ("entry_mode", ENTRY_MODES)],
    "DEVICE_CHANGE": [("customer", CUSTOMER_SPEC), ("old_device_id", "str"),
                      ("new_device_id", "str")],
    "LOGIN": [("customer", CUSTOMER_SPEC), ("device_id", "str"), ("geo", "str"),
              ("success", "bool")],
    "MFS_CASHOUT": [("customer", CUSTOMER_SPEC), ("account_id", "str"), ("amount", "pos"),
                    ("agent_id", "str"), ("geo", "str"), ("memo", "memo")],
    "PASSWORD_RESET": [("customer", CUSTOMER_SPEC), ("device_id", "str"), ("method", "str")],
    "REMITTANCE_IN": [("customer", CUSTOMER_SPEC), ("account_id", "str"), ("amount", "pos"),
                      ("source_country", "str")],
    "RULES_UPDATE": [("rules", "ruleset")],
    "SALARY_CREDIT": [("customer", CUSTOMER_SPEC), ("account_id", "str"), ("amount", "pos"),
                      ("source", "str")],
    "SESSION_END": [],
    "SESSION_START": [("config", "config")],
    "SIM_SWAP": [("customer", CUSTOMER_SPEC)],
    "TRANSFER": [("customer", CUSTOMER_SPEC), ("account_id", "str"), ("amount", "pos"),
                 ("rail", RAILS), ("device_id", "str"), ("geo", "str"),
                 ("counterparty", COUNTERPARTY_SPEC), ("memo", "memo")],
}


def _check_fields(obj, spec):
    for name, kind in spec:
        if kind == "memo":                      # optional: absent or null is fine
            if obj.get("memo") is not None and not isinstance(obj["memo"], str):
                return "INVALID_FIELD"
            continue
        if kind == "date_or_null":              # key required, null allowed (PS 7.6)
            if name not in obj:
                return "MISSING_FIELD"
            if obj[name] is not None and not valid_date(obj[name]):
                return "INVALID_FIELD"
            continue
        if name not in obj or obj[name] is None:
            return "MISSING_FIELD"
        v = obj[name]
        if isinstance(kind, list):              # nested block
            if not isinstance(v, dict):
                return "INVALID_FIELD"
            err = _check_fields(v, kind)
            if err:
                return err
        elif isinstance(kind, set):             # enum
            if not isinstance(v, str) or v not in kind:
                return "INVALID_FIELD"
        elif kind == "str":
            if not isinstance(v, str):
                return "INVALID_FIELD"
        elif kind == "pos":
            if not _is_int(v) or v <= 0:
                return "INVALID_FIELD"
        elif kind == "nonneg":
            if not _is_int(v) or v < 0:
                return "INVALID_FIELD"
        elif kind == "bool":
            if not isinstance(v, bool):
                return "INVALID_FIELD"
        elif kind in ("ruleset", "config"):
            if not isinstance(v, dict):
                return "INVALID_FIELD"
    return None


def validate(obj):
    """Stateless validation of a parsed body. Returns an error code or None."""
    if not isinstance(obj, dict):
        return "MALFORMED_JSON"
    for k in ("session_id", "seq", "type", "ts", "received_at"):
        if k not in obj or obj[k] is None:
            return "MISSING_FIELD"
    if not isinstance(obj["type"], str):
        return "INVALID_FIELD"
    if obj["type"] not in EVENT_TYPES:
        return "UNKNOWN_TYPE"
    if not isinstance(obj["session_id"], str):
        return "INVALID_FIELD"
    if not _is_int(obj["seq"]) or obj["seq"] < 1:
        return "INVALID_FIELD"
    if parse_ts(obj["ts"]) is None or parse_ts(obj["received_at"]) is None:
        return "INVALID_FIELD"
    return _check_fields(obj, TYPE_SPECS[obj["type"]])


# ---------------------------------------------------------------------------- evaluator


def eval_leaf(val, op, value):
    """RL 1.4. Missing/null/type mismatch -> False for every operator except is_missing."""
    missing = val is None
    if op == "is_missing":
        return missing
    if missing:
        return False
    if op == "eq":
        return same(val, value)
    if op == "neq":
        return jtype(val) == jtype(value) and val != value
    if op in ("gt", "gte", "lt", "lte"):
        if jtype(val) != "num" or jtype(value) != "num":
            return False
        return {"gt": val > value, "gte": val >= value,
                "lt": val < value, "lte": val <= value}[op]
    if op in ("in", "not_in"):
        if not isinstance(value, list):
            return False
        hit = any(same(val, el) for el in value)
        return hit if op == "in" else not hit
    if op == "contains_any":
        if not isinstance(val, str) or not isinstance(value, list):
            return False
        hay = unicodedata.normalize("NFC", val).lower()
        return any(isinstance(el, str) and unicodedata.normalize("NFC", el).lower() in hay
                   for el in value)
    raise ValueError(f"unknown operator {op}")


def eval_cond(cond, get):
    if "all" in cond:
        return all(eval_cond(c, get) for c in cond["all"])
    if "any" in cond:
        return any(eval_cond(c, get) for c in cond["any"])
    if "not" in cond:
        return not eval_cond(cond["not"], get)
    return eval_leaf(get(cond["fact"]), cond["op"], cond.get("value"))


def collect_facts(cond, out):
    if "all" in cond:
        for c in cond["all"]:
            collect_facts(c, out)
    elif "any" in cond:
        for c in cond["any"]:
            collect_facts(c, out)
    elif "not" in cond:
        collect_facts(cond["not"], out)
    elif cond["fact"] in GRADED_KEYWORDS and cond["fact"] not in out:
        out.append(cond["fact"])


def codepoint_key(s):
    return [ord(ch) for ch in s]


def ordered_rules(compiled):
    """Enabled rules only; lower priority first; ties by id in code-point order (RL 1.2)."""
    return sorted((r for r in compiled["rules"] if r["enabled"]),
                  key=lambda r: (r["priority"], codepoint_key(r["id"])))


def aggregate(matched, default):
    if not matched:
        return default["decision"], [default["reason"]], False
    decision = max((r["then"]["decision"] for r in matched), key=DECISION_RANK.get)
    reasons = []
    for r in matched:
        if r["then"]["reason"] not in reasons:
            reasons.append(r["then"]["reason"])
    non_none = [x for x in reasons if x != "NONE"]
    reasons = non_none or ["NONE"]
    freeze = decision == "DECLINE" and any(
        r["then"]["decision"] == "DECLINE" and r["then"].get("freeze") for r in matched)
    return decision, reasons, freeze


# ------------------------------------------------------------------------------- night

ACK = {"decision": "ACK", "reason_codes": ["NONE"], "matched_rules": [], "actions": []}


class Night:
    """State of one night (one session_id). Feed it valid, new events in seq order."""

    def __init__(self, compile_ruleset):
        self.compile = compile_ruleset
        self.started = False
        self.config = None
        self.accounts = {}          # account_id -> {"customer_id", "balance", "frozen"}
        self.ruleset = None
        self.cap_used = {}          # "YYYY-MM-DDTHH" (Dhaka clock of ts) -> holds
        self.money = {}             # seq -> record of processed money-out events
        self.fraud_payees = set()
        self.history = []           # (epoch, event) for every processed event

    # ---------------------------------------------------------------- facts / features
    def feature(self, name, ev, t):
        kind, types, key, window, inc, filt, field = FEATURES[name]
        k = get_path(ev, key)
        if k is None:                      # RL 1.6 item 3: current has no key value
            return None

        def keyed(e):
            pk = get_path(e, key)
            return pk is not None and same(pk, k)

        if kind in ("last", "since"):
            for te, e in reversed(self.history):
                if e["type"] in types and (filt is None or filt(e)) and keyed(e):
                    if kind == "since":
                        return (t - te) // 60
                    return get_path(e, field)
            return None
        lo = t - window * 60
        pool = [e for te, e in self.history
                if e["type"] in types and lo <= te <= t and (filt is None or filt(e)) and keyed(e)]
        if inc and ev["type"] in types and (filt is None or filt(ev)):
            pool.append(ev)
        if kind == "count":
            return len(pool)
        if kind == "sum":
            return sum(e["amount"] for e in pool if _is_int(e.get("amount")))
        if kind == "max":
            vals = [e["amount"] for e in pool if _is_int(e.get("amount"))]
            return max(vals) if vals else None
        if kind == "distinct":
            vals = {(jtype(v), json.dumps(v)) for v in (get_path(e, field) for e in pool)
                    if v is not None}
            return len(vals)
        raise ValueError(kind)

    def builtin(self, name, ev, t):
        typ = ev["type"]
        out = typ in MONEY_OUT
        if name == "account.balance":
            return self.accounts[ev["account_id"]]["balance"] if out else None
        if name == "txn.hour":
            return int(ev["ts"][11:13]) if out else None
        if name == "txn.geo_is_home":
            if out and "geo" in ev and ev["geo"] is not None:
                return ev["geo"] == ev["customer"]["home_geo"]
            return None
        if name == "txn.amount_pct_of_monthly_avg":
            if not out:
                return None
            return ev["amount"] * 100 // max(1, ev["customer"]["avg_monthly_out"])
        if typ != "TRANSFER":
            return None
        cp = ev["counterparty"]
        if name == "counterparty.is_new":
            return cp["first_seen"] is None
        if name == "counterparty.first_seen_days":
            if cp["first_seen"] is None:
                return None
            return (dt.date.fromisoformat(ev["ts"][:10]) - dt.date.fromisoformat(cp["first_seen"])).days
        if name == "counterparty.confirmed_fraud":
            return cp["account_id"] in self.fraud_payees
        if name == "counterparty.mins_since_beneficiary_add":
            for te, e in reversed(self.history):
                if (e["type"] == "BENEFICIARY_ADD" and e["customer"]["id"] == ev["customer"]["id"]
                        and e["beneficiary"]["account_id"] == cp["account_id"]):
                    return (t - te) // 60
            return None
        raise ValueError(name)

    def fact(self, name, ev, t):
        if name in BUILTIN_FACTS:
            return self.builtin(name, ev, t)
        if name in FEATURES:
            return self.feature(name, ev, t)
        return None                         # undefined keyword -> missing (RL 1.6 item 5)

    # ---------------------------------------------------------------------- pipeline
    def process(self, ev):
        """Returns (status, body, meta). meta['matched'] = number of matched rules."""
        t = parse_ts(ev["ts"])
        typ = ev["type"]
        meta = {"matched": 0, "engine": False}
        try:
            if typ == "SESSION_START":
                cfg = ev["config"]
                self.started = True
                self.config = cfg
                for a in cfg["accounts"]:
                    self.accounts[a["account_id"]] = {"customer_id": a["customer_id"],
                                                      "balance": a["balance"], "frozen": False}
                self.ruleset = self.compile(cfg["rules"])
                return 200, dict(ACK), meta
            if typ == "RULES_UPDATE":
                self.ruleset = self.compile(ev["rules"])
                return 200, dict(ACK), meta
            if typ == "ANALYST_VERDICT":
                self._verdict(ev)
                return 200, dict(ACK), meta
            if typ in MONEY_IN:
                acc = self.accounts[ev["account_id"]]
                acc["balance"] += ev["amount"]               # PS 10.2 step 1, even if frozen
                return 200, {"decision": "APPROVE", "reason_codes": ["NONE"], "matched_rules": [],
                             "actions": [], "balance_after": acc["balance"],
                             "explanation": f"APPROVE: incoming {typ} of {ev['amount']} credited."}, meta
            if typ in MONEY_OUT:
                return self._money_out(ev, t, meta)
            return 200, dict(ACK), meta
        finally:
            self.history.append((t, ev))

    def _verdict(self, ev):
        rec = self.money.get(ev["ref_seq"])           # PS 10.4
        if rec is None:
            return
        if rec["decision"] == "HOLD" and rec["open"]:
            rec["open"] = False
            if ev["verdict"] == "FRAUD":
                self.accounts[rec["account_id"]]["balance"] += rec["amount"]    # released
            elif rec["receiver"] is not None:
                self.accounts[rec["receiver"]]["balance"] += rec["amount"]      # captured
        if ev["verdict"] == "FRAUD" and rec["type"] == "TRANSFER":
            self.fraud_payees.add(rec["payee"])

    def _money_out(self, ev, t, meta):
        acc = self.accounts[ev["account_id"]]
        internal = ev["type"] == "TRANSFER" and ev["rail"] == "INTERNAL"
        rec = {"type": ev["type"], "account_id": ev["account_id"], "amount": ev["amount"],
               "receiver": ev["counterparty"]["account_id"] if internal else None,
               "payee": ev["counterparty"]["account_id"] if ev["type"] == "TRANSFER" else None,
               "decision": "DECLINE", "open": False}
        self.money[ev["seq"]] = rec
        if acc["frozen"]:                                               # step 2
            return 200, {"decision": "DECLINE", "reason_codes": ["ACCOUNT_FROZEN"],
                         "matched_rules": [], "actions": [], "balance_after": acc["balance"],
                         "explanation": "DECLINE: account is frozen."}, meta
        if acc["balance"] < ev["amount"]:                               # step 3
            return 200, {"decision": "DECLINE", "reason_codes": ["INSUFFICIENT_FUNDS"],
                         "matched_rules": [], "actions": [], "balance_after": acc["balance"],
                         "explanation": "DECLINE: available balance is lower than the amount."}, meta
        # step 4: rule engine
        meta["engine"] = True
        rules = ordered_rules(self.ruleset)
        names = []
        for r in rules:
            collect_facts(r["when"], names)
        facts = {n: self.fact(n, ev, t) for n in names}

        def get(name):
            if name.startswith("event."):
                return get_path(ev, name[6:])
            if name in facts:
                return facts[name]
            return self.fact(name, ev, t)

        matched = []
        for r in rules:
            if eval_cond(r["when"], get):
                matched.append(r)
                if r["stop"]:
                    break
        meta["matched"] = len(matched)
        decision, reasons, freeze = aggregate(matched, self.ruleset["default"])
        matched_ids = [r["id"] for r in matched]
        # step 5: hold capacity, by the Dhaka clock hour of ts
        if decision == "HOLD":
            bucket = ev["ts"][:13]
            if self.cap_used.get(bucket, 0) >= self.config["hold_capacity_per_hour"]:
                decision, reasons = "APPROVE", ["HOLD_CAPACITY_EXCEEDED"]
            else:
                self.cap_used[bucket] = self.cap_used.get(bucket, 0) + 1
        # step 6: freeze
        actions = []
        if decision == "DECLINE" and freeze:
            acc["frozen"] = True
            actions = [{"type": "FREEZE", "account_id": ev["account_id"]}]
        # step 7: apply
        if decision == "APPROVE":
            acc["balance"] -= ev["amount"]
            if internal:
                self.accounts[ev["counterparty"]["account_id"]]["balance"] += ev["amount"]
        elif decision == "HOLD":
            acc["balance"] -= ev["amount"]
            rec["open"] = True
        rec["decision"] = decision
        fact_txt = ", ".join(f"{k}={json.dumps(v)}" for k, v in facts.items())
        src = ", ".join(matched_ids) if matched_ids else "default"
        body = {"decision": decision, "reason_codes": reasons, "matched_rules": matched_ids,
                "actions": actions, "balance_after": acc["balance"], "facts": facts,
                "explanation": f"{decision} by {src} ({', '.join(reasons)}); facts: {fact_txt}."}
        return 200, body, meta
