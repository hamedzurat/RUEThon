"""Hand-written nights, part A: ledger, account takeover, validation, ordering, drops, duplicates."""
from builder import ABSENT, ALL, ANY, L, NB, NOT, cust, rule, ruleset

OUT4 = "outgoing payments (transfers, MFS cash-outs, card payments or bill payments)"


# --------------------------------------------------------------------------------- N01
def n01():
    c1 = cust("C-101", avg=30000)
    c2 = cust("C-102", segment="STUDENT", age="18-25", avg=0)          # avg 0 -> max(1, 0)
    c3 = cust("C-103", segment="BUSINESS", age="46-59", avg=2000000000)
    c4 = cust("C-104", avg=10000, home="Sylhet")
    rs = ruleset("L-1", [
        rule("R-BIG-01", 10,
             "If the amount is more than 4000000000 Taka, hold it for the analysts with no fraud reason, and keep checking the rest.",
             L("event.amount", "gt", 4000000000), "HOLD", "NONE"),
        rule("R-RTGS-01", 20,
             "Decline it as mule activity when it was sent by RTGS and the amount is less than 1000 Taka, and don't check any further rules.",
             ALL(L("event.rail", "eq", "RTGS"), L("event.amount", "lt", 1000)),
             "DECLINE", "MULE_ACTIVITY", stop=True),
        rule("R-PCT-01", 30,
             "If the amount is 500 percent or more of the customer's average monthly outgoing amount and the account's available balance just before this payment is at least 1000000 Taka, hold it for the analysts as a social engineering scam, and keep checking the rest.",
             ALL(L("txn.amount_pct_of_monthly_avg", "gte", 500), L("account.balance", "gte", 1000000)),
             "HOLD", "SOCIAL_ENGINEERING_SCAM"),
    ])
    n = NB("N01", "Ledger basics and big numbers",
           ["available balance, exact-balance spend, INSUFFICIENT_FUNDS",
            "money in always APPROVE with NONE and no facts",
            "INTERNAL transfer credits the receiver immediately",
            "numbers larger than 32 bits",
            "avg_monthly_out = 0 -> divide by max(1, 0)",
            "facts carry only keywords enabled rules read (event.* is never echoed)"],
           [("A-101", "C-101", 100000), ("A-102", "C-102", 0),
            ("A-103", "C-103", 9000000000), ("A-104", "C-104", 2000000)], rs,
           tags=["ledger"])
    n.salary("22:01", c2, "A-102", 20000)
    n.transfer("22:02", c1, "A-101", 30000, "X-11", first_seen="2026-05-01")
    n.card("22:03", c1, "A-101", 70000)                                   # exactly the balance
    n.bill("22:04", c1, "A-101", 1)                                       # 0 < 1 -> insufficient
    n.remit("22:05", c1, "A-101", 5000, country="MY")
    n.transfer("22:06", c1, "A-101", 500, "X-12", rail="RTGS", first_seen="2026-06-01")
    n.transfer("22:07", c1, "A-101", 1000, "X-12", rail="RTGS", first_seen="2026-06-01")
    n.mfs("22:08", c2, "A-102", 20001)
    n.mfs("22:09", c2, "A-102", 20000)
    n.transfer("22:10", c3, "A-103", 5000000000, "X-13", first_seen="2025-01-01")
    n.card("22:11", c3, "A-103", 4000000000, card="CARD-103")             # not > 4000000000
    n.transfer("22:12", c3, "A-103", 1, "X-13", first_seen="2025-01-01")
    n.salary("22:13", c3, "A-103", 7)
    n.transfer("22:14", c1, "A-101", 4000, "A-102", rail="INTERNAL", first_seen="2026-01-01")
    n.bill("22:15", c2, "A-102", 4000, category="GAS")                    # spends credited money
    n.transfer("22:16", c2, "A-102", 1, "A-101", rail="INTERNAL")         # 0 left -> insufficient
    n.transfer("22:20", c4, "A-104", 60000, "X-14")                       # 600 % -> HOLD
    n.transfer("22:21", c4, "A-104", 40000, "X-14")                       # 400 % -> APPROVE
    n.card("22:22", c4, "A-104", 50000, card="CARD-104")                  # exactly 500 %
    n.bill("22:23", c2, "A-102", 1)                                       # avg 0: 1*100//1 = 100 %
    n.remit("22:24", c2, "A-102", 3999999999)                             # > 32 bits
    n.transfer("22:25", c2, "A-102", 3999999999, "X-15")                  # all of it, R-PCT only
    n.end("22:30")
    return n


# --------------------------------------------------------------------------------- N02
def n02():
    a = cust("C-201", home="Rajshahi")
    b = cust("C-202", home="Dhaka", avg=40000)
    r1 = ruleset("ATO-1", [
        rule("R-ATO-02", 10,
             "If the customer's SIM was swapped 60 minutes ago or less, and it's a transfer to a payee they have never paid before, and on top of both of those either the amount is 50000 Taka or more or the account has already sent 1 or more outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 10 minutes before this one, then decline it as an account takeover, freeze the account, and don't check any further rules.",
             ALL(L("f.mins_since_sim_swap", "lte", 60), L("counterparty.is_new", "eq", True),
                 ANY(L("event.amount", "gte", 50000), L("f.out_count_10m", "gte", 1))),
             "DECLINE", "ACCOUNT_TAKEOVER", freeze=True, stop=True),
        rule("R-ATO-05", 30,
             "If the customer's most recent password reset was 30 minutes ago or less, and the method of that most recent password reset is \"CALL_CENTER\", and the payment is not made from the customer's home city, decline it as an account takeover, and keep checking the rest.",
             ALL(L("f.mins_since_reset", "lte", 30), L("f.last_reset_method", "eq", "CALL_CENTER"),
                 L("txn.geo_is_home", "eq", False)),
             "DECLINE", "ACCOUNT_TAKEOVER"),
    ])
    r2 = ruleset("ATO-2", [
        rule("R-ATO-02", 10,
             "Decline it as an account takeover and freeze the account when three things come together: the customer's latest SIM swap was 60 minutes ago or less, it's a transfer to a payee this customer has never paid before, and either the amount is at least 50000 Taka or this account already made at least 1 outgoing payment (a transfer, MFS cash-out, card payment or bill payment) in the 10 minutes before this one. Once that matches, don't check any further rules.",
             ALL(L("f.mins_since_sim_swap", "lte", 60), L("counterparty.is_new", "eq", True),
                 ANY(L("event.amount", "gte", 50000), L("f.out_count_10m", "gte", 1))),
             "DECLINE", "ACCOUNT_TAKEOVER", freeze=True, stop=True),
        rule("R-ATO-03", 20,
             "If the customer has failed to log in 2 or more times in the 45 minutes before this event, and their SIM was swapped 60 minutes ago or less, hold it for the analysts as an account takeover, and keep checking the rest.",
             ALL(L("f.failed_logins_45m", "gte", 2), L("f.mins_since_sim_swap", "lte", 60)),
             "HOLD", "ACCOUNT_TAKEOVER"),
        rule("R-ATO-05", 30,
             "If the customer's most recent password reset was 30 minutes ago or less, and the method of that most recent password reset is \"CALL_CENTER\", and the payment is not made from the customer's home city, decline it as an account takeover, and keep checking the rest.",
             ALL(L("f.mins_since_reset", "lte", 30), L("f.last_reset_method", "eq", "CALL_CENTER"),
                 L("txn.geo_is_home", "eq", False)),
             "DECLINE", "ACCOUNT_TAKEOVER", enabled=False),
        rule("R-ATO-06", 40,
             "Hold it for the analysts as an account takeover when both of these are true: the new device from the customer's most recent device change is \"D-666\", and that device change was 20 minutes ago or less. Keep checking the rest.",
             ALL(L("f.new_device", "eq", "D-666"), L("f.mins_since_device_change", "lte", 20)),
             "HOLD", "ACCOUNT_TAKEOVER"),
    ])
    n = NB("N02", "Account takeover: SIM swap, freeze, reworded update, disabled rule",
           ["Night 0 rules plus a freeze path", "frozen account: every later money-out declined, money in still credited",
            "INSUFFICIENT_FUNDS is checked before rules, so no freeze then",
            "a declined (insufficient) payment still counts in f.out_count_10m",
            "disabled rule: skipped and its facts not echoed", "out-of-order waves inside the night"],
           [("A-201", "C-201", 80000), ("A-202", "C-202", 50000)], r1, start="22:30:00",
           tags=["account_takeover"])
    n.login("22:31", a, "D-ff02", False, geo="Dhaka")
    n.login("22:40", a, "D-ff02", False, geo="Dhaka")
    n.simswap("22:50", a)                                                   # 4
    n.transfer("22:55", a, "A-201", 15000, "X-771", dev="D-ff02", geo="Dhaka", memo="invest bonus")
    n.transfer("22:58", a, "A-201", 2000, "X-772", dev="D-ff02", geo="Dhaka")   # 6: freeze
    n.card("23:00", a, "A-201", 100, card="CARD-201")
    n.salary("23:01", a, "A-201", 30000)
    n.transfer("23:02", a, "A-201", 10, "X-773", first_seen="2024-01-01")
    n.reset("23:05", b, "D-77", "CALL_CENTER")                              # 10
    n.transfer("23:10", b, "A-202", 1000, "X-900", first_seen="2026-01-01", geo="Khulna", dev="D-77")
    n.transfer("23:12", b, "A-202", 1000, "X-900", first_seen="2026-01-01", dev="D-77")
    n.update("23:15", r2)                                                   # 13
    n.transfer("23:20", b, "A-202", 1000, "X-900", first_seen="2026-01-01", geo="Khulna", dev="D-77")
    n.devchange("23:22", b, "D-77", "D-666")                                # 15
    n.login("23:25", b, "D-666", True)                                      # 16
    n.transfer("23:30", b, "A-202", 2000, "X-900", first_seen="2026-01-01", dev="D-666")  # 17 HOLD
    n.devchange("23:41", b, "D-666", "D-667")
    n.transfer("23:45", b, "A-202", 2000, "X-900", first_seen="2026-01-01", dev="D-667")
    n.simswap("23:46", b)                                                   # 20
    n.login("23:47", b, "D-667", False)
    n.login("23:48", b, "D-667", False)
    n.transfer("23:49", b, "A-202", 500, "X-900", first_seen="2026-01-01", dev="D-667")  # known payee: R-ATO-03 hold
    n.transfer("23:50", b, "A-202", 60000, "X-999", dev="D-667")            # 23 insufficient
    n.transfer("23:51", b, "A-202", 3000, "X-999", dev="D-667")             # 24 freeze
    n.transfer("23:52", b, "A-202", 1, "X-900", first_seen="2026-01-01", dev="D-667")
    n.transfer("00:30", a, "A-201", 5, "X-773", first_seen="2024-01-01")
    n.remit("00:31", b, "A-202", 12345, country="SA")
    n.end("00:40")
    n.ooo(3, 2)
    n.ooo(16, 15)
    n.ooo(22, 21, 20)
    return n


# --------------------------------------------------------------------------------- N03
def n03():
    c = cust("C-301")
    c2 = cust("C-302", segment="GENERAL")
    rs = ruleset("V-1", [
        rule("R-VEL-01", 10,
             f"If this account already made 2 or more {OUT4} in the 10 minutes before this one, hold it for the analysts as card testing, and keep checking the rest.",
             L("f.out_count_10m", "gte", 2), "HOLD", "CARD_TESTING"),
    ])
    rs2 = ruleset("V-2", rs["rules"])
    n = NB("N03", "Validation: every 400 code, one problem per event",
           ["MALFORMED_JSON (bad JSON, array, string, null, empty, truncated)",
            "MISSING_FIELD (absent or null, nested blocks, first_seen key)",
            "INVALID_FIELD (types, enums, non-positive / fractional / boolean amounts, timestamps, dates)",
            "UNKNOWN_TYPE, UNKNOWN_SESSION, UNKNOWN_ACCOUNT (incl. INTERNAL payee)",
            "an invalid event changes nothing and does not take its seq's turn",
            "valid edge cases: memo null / absent / empty string, extra unknown fields",
            "invalid event never re-sent valid: its seq is given up, later valid copy -> STALE_SEQ"],
           [("A-301", "C-301", 10000), ("A-302", "C-302", 5000)], rs,
           tags=["validation"])
    s_login = n.login("22:01", c, "D-1", True)                                     # 2
    s_tr = n.transfer("22:02", c, "A-301", 1000, "X-1", memo=None)                 # 3
    s_card = n.card("22:03", c, "A-301", 100, card="CARD-301")                     # 4
    s_bill = n.bill("22:04", c, "A-301", 200)                                      # 5 HOLD
    s_mfs = n.mfs("22:05", c, "A-301", 300, agent="AG-9")                          # 6
    s_sal = n.salary("22:06", c, "A-301", 700)                                     # 7
    s_rem = n.remit("22:07", c, "A-301", 800, country="GB")                        # 8
    s_dc = n.devchange("22:08", c, "D-1", "D-2")                                   # 9
    s_rs = n.reset("22:09", c, "D-2", "SMS_OTP")                                   # 10
    s_ba = n.benadd("22:10", c, "X-2", bank="City Bank", name="Karim")             # 11
    s_ss = n.simswap("22:11", c)                                                   # 12
    s_vd = n.verdict("22:12", s_bill, "LEGIT")                                     # 13
    s_int = n.transfer("22:13", c, "A-301", 500, "A-302", rail="INTERNAL")         # 14
    s_extra = n.transfer("22:14", c, "A-301", 50, "X-1", first_seen="2026-12-10",
                         risk_score=99, channel={"app": "v9"})                     # 15 extra fields
    s_ab = n.login("22:15", c, "D-2", False)                                       # 16 abandoned
    s_17 = n.transfer("22:16", c, "A-301", 60, "X-1", first_seen="2026-12-10")     # 17
    n.update("22:17", rs2)                                                         # 18
    n.transfer("22:20", c, "A-301", 70, "X-1", first_seen="2026-12-10", memo="")   # 19 memo ""
    n.end("22:30")

    raw = n.raw
    raw(s_login, "{not json", "MALFORMED_JSON", "not JSON")
    raw(s_login, "[1, 2, 3]", "MALFORMED_JSON", "JSON array, not an object")
    raw(s_login, "\"hello\"", "MALFORMED_JSON", "JSON string, not an object")
    raw(s_login, "null", "MALFORMED_JSON", "JSON null, not an object")
    raw(s_login, "42", "MALFORMED_JSON", "JSON number, not an object")
    raw(s_login, "", "MALFORMED_JSON", "empty body")
    raw(s_login, '{"session_id": "T-N03", "seq": 2, "type": "LOGIN",', "MALFORMED_JSON", "truncated JSON")

    def inv(s, err, note, fn):
        n.invalid(s, fn, err, note)

    def delete(*path):
        def f(ev):
            o = ev
            for p in path[:-1]:
                o = o[p]
            del o[path[-1]]
        return f

    def setv(value, *path):
        def f(ev):
            o = ev
            for p in path[:-1]:
                o = o[p]
            o[path[-1]] = value
        return f

    inv(s_login, "INVALID_FIELD", "success is the string \"false\"", setv("false", "success"))
    inv(s_login, "MISSING_FIELD", "success is null", setv(None, "success"))
    inv(s_login, "INVALID_FIELD", "success is the number 0", setv(0, "success"))
    for err, note, fn in [
        ("MISSING_FIELD", "amount absent", delete("amount")),
        ("MISSING_FIELD", "amount null", setv(None, "amount")),
        ("INVALID_FIELD", "amount is a string", setv("1000", "amount")),
        ("INVALID_FIELD", "amount is 0", setv(0, "amount")),
        ("INVALID_FIELD", "amount is negative", setv(-1000, "amount")),
        ("INVALID_FIELD", "amount is fractional", setv(10.5, "amount")),
        ("INVALID_FIELD", "amount is a boolean", setv(True, "amount")),
        ("INVALID_FIELD", "unknown rail", setv("SWIFT", "rail")),
        ("INVALID_FIELD", "rail in lower case", setv("npsb", "rail")),
        ("MISSING_FIELD", "rail null", setv(None, "rail")),
        ("MISSING_FIELD", "counterparty absent", delete("counterparty")),
        ("INVALID_FIELD", "counterparty is a string", setv("X-1", "counterparty")),
        ("MISSING_FIELD", "counterparty.first_seen key absent (the key itself is required)",
         delete("counterparty", "first_seen")),
        ("MISSING_FIELD", "counterparty.account_id absent", delete("counterparty", "account_id")),
        ("INVALID_FIELD", "first_seen is not a real date", setv("2026-02-30", "counterparty", "first_seen")),
        ("INVALID_FIELD", "first_seen is free text", setv("yesterday", "counterparty", "first_seen")),
        ("MISSING_FIELD", "customer absent", delete("customer")),
        ("MISSING_FIELD", "customer null", setv(None, "customer")),
        ("INVALID_FIELD", "unknown segment", setv("VIP", "customer", "segment")),
        ("INVALID_FIELD", "unknown age band", setv("70+", "customer", "age_band")),
        ("MISSING_FIELD", "customer.home_geo null", setv(None, "customer", "home_geo")),
        ("INVALID_FIELD", "avg_monthly_out is a string", setv("30000", "customer", "avg_monthly_out")),
        ("MISSING_FIELD", "device_id absent", delete("device_id")),
        ("INVALID_FIELD", "geo is a number", setv(123, "geo")),
        ("INVALID_FIELD", "memo is a number", setv(42, "memo")),
        ("INVALID_FIELD", "ts with a space instead of T", setv("2026-12-10 22:02:00+06:00", "ts")),
        ("INVALID_FIELD", "ts in UTC Z form", setv("2026-12-10T22:02:00Z", "ts")),
        ("INVALID_FIELD", "ts without seconds", setv("2026-12-10T22:02+06:00", "ts")),
        ("INVALID_FIELD", "received_at on day 32", setv("2026-12-32T22:02:00+06:00", "received_at")),
        ("INVALID_FIELD", "ts hour 24", setv("2026-12-10T24:02:00+06:00", "ts")),
        ("MISSING_FIELD", "received_at absent", delete("received_at")),
        ("INVALID_FIELD", "seq is a string", setv("3", "seq")),
        ("INVALID_FIELD", "seq is 0", setv(0, "seq")),
        ("INVALID_FIELD", "seq is fractional", setv(3.5, "seq")),
        ("MISSING_FIELD", "seq absent", delete("seq")),
        ("UNKNOWN_TYPE", "type not in the list", setv("WIRE_TRANSFER", "type")),
        ("UNKNOWN_TYPE", "type in lower case", setv("transfer", "type")),
        ("MISSING_FIELD", "type absent", delete("type")),
        ("MISSING_FIELD", "session_id absent", delete("session_id")),
        ("MISSING_FIELD", "session_id null", setv(None, "session_id")),
        ("UNKNOWN_ACCOUNT", "account not in config.accounts", setv("A-999", "account_id")),
    ]:
        inv(s_tr, err, note, fn)
    inv(s_card, "INVALID_FIELD", "entry_mode ATM", setv("ATM", "entry_mode"))
    inv(s_card, "MISSING_FIELD", "merchant.country absent", delete("merchant", "country"))
    inv(s_card, "MISSING_FIELD", "card_id absent", delete("card_id"))
    inv(s_card, "INVALID_FIELD", "merchant is an array", setv(["M-1"], "merchant"))
    inv(s_bill, "MISSING_FIELD", "biller_category absent", delete("biller_category"))
    inv(s_bill, "UNKNOWN_ACCOUNT", "bill from unknown account", setv("A-302X", "account_id"))
    inv(s_mfs, "MISSING_FIELD", "agent_id absent", delete("agent_id"))
    inv(s_mfs, "INVALID_FIELD", "memo is an object", setv({"t": "x"}, "memo"))
    inv(s_sal, "INVALID_FIELD", "salary amount 0", setv(0, "amount"))
    inv(s_sal, "UNKNOWN_ACCOUNT", "salary to unknown account", setv("A-777", "account_id"))
    inv(s_sal, "MISSING_FIELD", "source absent", delete("source"))
    inv(s_rem, "MISSING_FIELD", "source_country absent", delete("source_country"))
    inv(s_dc, "MISSING_FIELD", "new_device_id absent", delete("new_device_id"))
    inv(s_rs, "MISSING_FIELD", "method null", setv(None, "method"))
    inv(s_ba, "MISSING_FIELD", "beneficiary.account_id absent", delete("beneficiary", "account_id"))
    inv(s_ss, "INVALID_FIELD", "account_age_days negative", setv(-1, "customer", "account_age_days"))
    inv(s_vd, "INVALID_FIELD", "verdict MAYBE", setv("MAYBE", "verdict"))
    inv(s_vd, "MISSING_FIELD", "ref_seq absent", delete("ref_seq"))
    inv(s_vd, "INVALID_FIELD", "ref_seq is a string", setv("5", "ref_seq"))
    inv(s_int, "UNKNOWN_ACCOUNT", "INTERNAL transfer to an account that is not in the night",
        setv("A-404", "counterparty", "account_id"))
    inv(s_extra, "INVALID_FIELD", "amount as a numeric string", setv("50", "amount"))
    # abandoned seq: only an invalid copy, never a valid one -> slot given up -> STALE later
    inv(s_ab, "MISSING_FIELD", "device_id absent; a valid copy is never sent in time",
        delete("device_id"))
    n.drop(s_ab)
    n.late(s_ab, after=s_17)

    ghost = dict(n.events[s_login])
    ghost.update(session_id="T-N03-GHOST", seq=2)
    n.foreign(s_17, ghost, "LOGIN for a session that never started")
    ghost2 = dict(n.events[s_tr])
    ghost2.update(session_id="T-N03-GHOST", seq=3)
    n.foreign(s_17, ghost2, "TRANSFER for a session that never started")
    ghost3 = {"session_id": "T-N03-NEVER", "seq": 7, "type": "SESSION_END",
              "ts": "2026-12-10T22:30:00+06:00", "received_at": "2026-12-10T22:30:00+06:00"}
    n.foreign(s_17, ghost3, "SESSION_END for a session that never started")
    return n


# --------------------------------------------------------------------------------- N04
def n04():
    c = cust("C-501", home="Chattogram")
    d = cust("C-502")
    r1 = ruleset("O-1", [
        rule("R-FL-01", 10,
             "Hold it for the analysts as an account takeover if the customer failed to log in 3 or more times in the 30 minutes before this event, and keep checking the rest.",
             L("f.failed_logins_30m", "gte", 3), "HOLD", "ACCOUNT_TAKEOVER"),
        rule("R-SEQ-02", 20,
             "If the memo of this account's previous transfer contains any of these, ignoring case: \"urgent\", decline it as a social engineering scam, and don't check any further rules.",
             L("f.last_memo", "contains_any", ["urgent"]), "DECLINE", "SOCIAL_ENGINEERING_SCAM",
             stop=True),
    ])
    r2 = ruleset("O-2", r1["rules"] + [
        rule("R-BAL-03", 5,
             "Decline it as mule activity when the account's available balance just before this payment is less than 5000 Taka, and don't check any further rules.",
             L("account.balance", "lt", 5000), "DECLINE", "MULE_ACTIVITY", stop=True),
    ])
    r3 = ruleset("O-3", r1["rules"])
    n = NB("N04", "Out-of-order waves where order changes the answer",
           ["whole blocks arrive reversed (stagger <= 100 ms)",
            "a feature (failed logins, last memo) depends on events that arrive later",
            "a RULES_UPDATE arrives after the event that follows it: that event uses the NEW rules",
            "an event arrives before the RULES_UPDATE that precedes it",
            "balance order: the earlier seq spends first even if it arrives second",
            "SESSION_END inside a reversed block; a duplicate inside a wave"],
           [("A-501", "C-501", 20000), ("A-502", "C-502", 10000)], r1,
           tags=["out_of_order"])
    n.login("22:01", c, "D-5", False)
    n.login("22:02", c, "D-5", False)
    n.login("22:03", c, "D-5", False)
    s5 = n.transfer("22:04", c, "A-501", 5000, "X-5", memo="rent")                 # HOLD
    s6 = n.transfer("22:40", c, "A-501", 2000, "X-5", first_seen="2026-12-10", memo="URGENT help")
    s7 = n.transfer("22:41", c, "A-501", 4000, "X-6", memo="ok")                   # DECLINE (last memo)
    s8 = n.update("22:42", r2)
    s9 = n.card("22:43", c, "A-501", 1000, card="CARD-501")
    s10 = n.transfer("22:44", c, "A-501", 9000, "X-6", first_seen="2026-12-10")
    s11 = n.transfer("22:45", c, "A-501", 100, "X-6", first_seen="2026-12-10")     # balance < 5000
    s12 = n.update("22:46", r3)
    s13 = n.transfer("22:47", c, "A-501", 100, "X-6", first_seen="2026-12-10")
    s14 = n.salary("22:50", d, "A-502", 5000)
    s15 = n.mfs("22:51", d, "A-502", 15000)
    s16 = n.mfs("22:52", d, "A-502", 1)
    s17 = n.end("22:55")
    n.ooo(s5, 4, 3, 2, stagger=90)
    n.ooo(s7, s6)
    n.ooo(s9, s8)
    n.ooo(s11, s10)
    n.ooo(s13, s12)
    n.ooo(s17, s16, s15, s14, stagger=60)
    n.dup_in_block(s15)
    return n


# --------------------------------------------------------------------------------- N05
def n05():
    c = cust("C-601")
    r1 = ruleset("D-1", [
        rule("R-FL-45", 10,
             "Hold it for the analysts as an account takeover when the customer has failed to log in 2 or more times in the 45 minutes before this event, and keep checking the rest.",
             L("f.failed_logins_45m", "gte", 2), "HOLD", "ACCOUNT_TAKEOVER"),
    ])
    r2 = ruleset("D-2", [
        rule("R-ANY-01", 5,
             "Decline it as card testing when the amount is at least 1 Taka, and don't check any further rules.",
             L("event.amount", "gte", 1), "DECLINE", "CARD_TESTING", stop=True),
    ])
    n = NB("N05", "Lost events, gap timeout, late copies (STALE_SEQ)",
           ["a dropped event is never in the history (features) or the ledger",
            "late copy of a dropped event arrives >= 4 s after its slot was given up -> 409 STALE_SEQ",
            "dropped RULES_UPDATE: the old rules stay live",
            "dropped ANALYST_VERDICT: the hold stays open",
            "verdict about a dropped event: no money effect",
            "a gap inside an out-of-order block"],
           [("A-601", "C-601", 50000)], r1, tags=["out_of_order"])
    n.login("22:01", c, "D-6", False)                                    # 2
    s3 = n.login("22:02", c, "D-6", False)                               # 3 dropped
    s4 = n.transfer("22:05", c, "A-601", 1000, "X-61")                   # 4
    s5 = n.salary("22:10", c, "A-601", 10000)                            # 5 dropped
    s6 = n.transfer("22:11", c, "A-601", 49000, "X-61", first_seen="2026-12-10")
    s7 = n.update("22:12", r2)                                           # 7 dropped
    n.remit("22:13", c, "A-601", 3000)                                   # 8
    s9 = n.card("22:14", c, "A-601", 2000, card="CARD-601")              # 9
    n.login("22:15", c, "D-6", False)                                    # 10
    s11 = n.transfer("22:16", c, "A-601", 500, "X-62")                   # 11 HOLD
    s12 = n.verdict("22:17", s11, "FRAUD")                               # 12 dropped
    s13 = n.transfer("22:20", c, "A-601", 900, "X-62", first_seen="2026-12-10")
    n.verdict("22:21", s3, "FRAUD")                                      # 14 about a dropped event
    n.verdict("22:22", s11, "LEGIT")                                     # 15
    n.transfer("22:23", c, "A-601", 400, "X-62", first_seen="2026-12-10")  # 16
    s17 = n.card("22:24", c, "A-601", 50, card="CARD-601")               # 17 invalid only
    s18 = n.card("22:25", c, "A-601", 60, card="CARD-601")               # 18
    s19 = n.remit("22:30", c, "A-601", 7000)                             # 19
    s20 = n.login("22:31", c, "D-6", False)                              # 20 dropped inside block
    s21 = n.transfer("22:32", c, "A-601", 300, "X-62", first_seen="2026-12-10")
    s22 = n.end("22:40")
    for s in (s3, s5, s7, s12, s20):
        n.drop(s)
    n.late(s3, after=s4)
    n.late(s5, after=s6)
    n.late(s7, after=s9)
    n.late(s12, after=s13)
    n.invalid(s17, lambda e: e.update(amount="50"), "INVALID_FIELD", "amount as a string; never re-sent valid")
    n.drop(s17)
    n.late(s17, after=s18)
    n.ooo(s21, s19)                     # 20 is missing in the middle of this block
    n.late(s20, after=s22)
    return n


# --------------------------------------------------------------------------------- N06
def n06():
    c = cust("C-701")
    r1 = ruleset("I-1", [
        rule("R-BIG-701", 10,
             "Hold it for the analysts as a social engineering scam when the amount is more than 10000 Taka, and keep checking the rest.",
             L("event.amount", "gt", 10000), "HOLD", "SOCIAL_ENGINEERING_SCAM"),
    ])
    r2 = ruleset("I-2", [
        rule("R-ANY-702", 10,
             "Decline it as card testing when the amount is more than 100 Taka, and don't check any further rules.",
             L("event.amount", "gt", 100), "DECLINE", "CARD_TESTING", stop=True),
    ])
    r3 = ruleset("I-3", [
        rule("R-EXACT-703", 10,
             f"Decline it as card testing if the number of {OUT4} this account already made in the 10 minutes before this one is exactly 4, and keep checking the rest.",
             L("f.out_count_10m", "eq", 4), "DECLINE", "CARD_TESTING"),
    ])
    n = NB("N06", "Idempotency: duplicates and payload mismatches",
           ["a duplicate gets the FIRST response even after rules, balances or holds changed",
            "duplicates never count in features and never move money twice",
            "duplicates sent at the same moment as the original",
            "same seq with a different payload -> 409 PAYLOAD_MISMATCH (also for SESSION_START)",
            "duplicate SESSION_START / RULES_UPDATE / SESSION_END -> same ACK"],
           [("A-701", "C-701", 30000)], r1, tags=["idempotency"])
    s2 = n.transfer("22:01", c, "A-701", 5000, "X-71", first_seen="2026-03-03")
    s3 = n.transfer("22:02", c, "A-701", 12000, "X-71", first_seen="2026-03-03")      # HOLD
    s4 = n.card("22:03", c, "A-701", 20000, card="CARD-701")                         # insufficient
    s5 = n.update("22:04", r2)
    s6 = n.verdict("22:05", s3, "FRAUD")
    s7 = n.transfer("22:06", c, "A-701", 50, "X-72")
    s8 = n.update("22:07", r3)
    s9 = n.bill("22:08", c, "A-701", 10)                                             # count == 4
    s10 = n.transfer("22:09", c, "A-701", 100, "X-72", first_seen="2026-12-10")
    s11 = n.end("22:10")
    n.dup(s2)
    n.ooo(s4, s3)
    n.dup_in_block(s3)
    n.dup(s2, after=s5)
    n.dup(s4, after=s5)
    n.dup(s3, after=s6)
    n.mismatch(s7, lambda e: e.update(amount=5000), after=s7, note="same seq, different amount")
    n.mismatch(s2, lambda e: e.update(memo="gift"), after=s7, note="same seq, a memo was added")
    n.mismatch(s3, lambda e: e["counterparty"].update(name="Someone Else"), after=s7,
               note="same seq, different payee name")
    n.mismatch(1, lambda e: e["config"]["accounts"][0].update(balance=1), after=s7,
               note="SESSION_START again with a different opening balance")
    n.dup(1, after=s7)
    n.dup(s5, after=s7)
    n.dup(s7, after=s8)
    n.ooo(s10)
    n.dup_in_block(s10)
    n.dup_in_block(s10)
    n.dup(s11)
    n.dup(s9, after=s11)
    return n


NIGHTS_A = [n01, n02, n03, n04, n05, n06]
