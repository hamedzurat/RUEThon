"""Hand-written nights, part B: concurrency, holds, verdicts, rule order, operators, features."""
from builder import ABSENT, ALL, ANY, L, NB, NOT, cust, rule, ruleset

OUT4 = "outgoing payments (transfers, MFS cash-outs, card payments or bill payments)"


def at(base_h, base_m, plus_sec):
    tot = base_h * 3600 + base_m * 60 + plus_sec
    h, rem = divmod(tot, 3600)
    return f"{h % 24:02d}:{rem // 60:02d}:{rem % 60:02d}"


# --------------------------------------------------------------------------------- N07
def n07():
    a, b, c = cust("C-801"), cust("C-802", segment="STUDENT", age="18-25"), cust("C-803")
    rs = ruleset("C-1", [
        rule("R-SUM-01", 10,
             f"Decline it as mule activity when the total amount of this account's {OUT4} in the 30 minutes before this one, counting this one too, is more than 80000 Taka, and don't check any further rules.",
             L("f.out_sum_30m_inc", "gt", 80000), "DECLINE", "MULE_ACTIVITY", stop=True),
        rule("R-VEL-02", 20,
             f"If this account already made 5 or more {OUT4} in the 10 minutes before this one, hold it for the analysts as card testing, and keep checking the rest.",
             L("f.out_count_10m", "gte", 5), "HOLD", "CARD_TESTING"),
    ])
    n = NB("N07", "Rush hour: bursts of ~30 concurrent requests on the same accounts",
           ["30 requests fired within ~200 ms in random order; answers must equal seq-order processing",
            "balance races: payments past the available balance must be declined in seq order",
            "INTERNAL credit in the middle of a burst funds later payments of the receiver",
            "hold capacity (3/h) runs out inside a burst",
            "duplicates fired inside the burst"],
           [("A-801", "C-801", 100000), ("A-802", "C-802", 5000), ("A-803", "C-803", 0)], rs,
           cap=3, tags=["concurrency"])
    first = n.seq + 1
    for i in range(30):
        t = at(22, 10, i * 15)
        if i == 7:
            n.transfer(t, a, "A-801", 15000, "A-803", rail="INTERNAL", first_seen="2026-02-02")
        elif i in (12, 20, 27):
            n.card(t, c, "A-803", 5000, card="CARD-803")
        elif i == 15:
            n.salary(t, b, "A-802", 3000)
        elif i % 3 == 0:
            n.bill(t, b, "A-802", 1000 + i)
        elif i % 2 == 0:
            n.card(t, a, "A-801", 4000 + 10 * i, card="CARD-801")
        else:
            n.transfer(t, a, "A-801", 3000 + i, f"X-8{i % 4}", first_seen="2026-01-01")
    burst1 = list(range(first, n.seq + 1))
    n.login("22:20", a, "D-8", True)
    first = n.seq + 1
    for i in range(25):
        t = at(22, 40, i * 10)
        if i % 5 == 0:
            n.mfs(t, b, "A-802", 500 + i, agent=f"AG-{i}")
        elif i % 4 == 0:
            n.transfer(t, c, "A-803", 1000, "A-801", rail="INTERNAL", first_seen="2026-02-02")
        else:
            n.transfer(t, a, "A-801", 2500 + i, "X-80", first_seen="2026-01-01")
    burst2 = list(range(first, n.seq + 1))
    n.end("23:00")
    n.burst(burst1, seed=7)
    n.burst(burst2, seed=11)
    n.dup_in_block(burst1[3])
    n.dup_in_block(burst2[10])
    return n


# --------------------------------------------------------------------------------- N08
def n08():
    c = cust("C-901")
    rs = ruleset("H-1", [
        rule("R-OK-01", 10,
             "Approve it with no fraud reason when the amount is less than 500 Taka, and don't check any further rules.",
             L("event.amount", "lt", 500), "APPROVE", "NONE", stop=True),
        rule("R-HR-02", 20,
             "Hold it for the analysts as a dormant reactivation if the hour on the Dhaka clock when it happened is 0, and keep checking the rest.",
             L("txn.hour", "eq", 0), "HOLD", "DORMANT_REACTIVATION"),
    ], default=("HOLD", "NONE"))
    n = NB("N08", "Hold capacity per Dhaka-clock hour with a HOLD default",
           ["default decision HOLD goes through the capacity step",
            "3rd hold in an hour -> APPROVE + HOLD_CAPACITY_EXCEEDED, money debited, matched_rules unchanged",
            "resolving a hold never gives capacity back",
            "the hour bucket comes from ts, not received_at (22:59:59 received at 23:00:04)",
            "a verdict on a capacity-approved event has no money effect"],
           [("A-901", "C-901", 1000000)], rs, cap=2, tags=["consequences"])
    s2 = n.transfer("22:05", c, "A-901", 1000, "X-91")
    n.card("22:10", c, "A-901", 2000, card="CARD-901")
    n.bill("22:15", c, "A-901", 100)
    s5 = n.mfs("22:20", c, "A-901", 3000)
    n.verdict("22:21", s2, "LEGIT")
    n.transfer("22:25", c, "A-901", 4000, "X-91", first_seen="2026-12-10")
    n.card("22:59:59", c, "A-901", 5000, card="CARD-901", recv_delay=5)
    n.card("23:00:00", c, "A-901", 6000, card="CARD-901")
    n.verdict("23:00:30", s5, "FRAUD")
    n.transfer("23:10", c, "A-901", 7000, "X-92")
    n.transfer("23:59:58", c, "A-901", 8000, "X-93", recv_delay=6)
    n.transfer("00:00:00", c, "A-901", 9000, "X-94")
    n.transfer("00:10:00", c, "A-901", 10000, "X-95")
    n.transfer("00:20:00", c, "A-901", 499, "X-95")
    n.transfer("00:30:00", c, "A-901", 11000, "X-96")
    n.transfer("01:00:00", c, "A-901", 12000, "X-97")
    n.end("01:30")
    return n


# --------------------------------------------------------------------------------- N09
def n09():
    c = cust("C-951")
    rs = ruleset("Z-1", [
        rule("R-TR-01", 10,
             "Hold it for the analysts as mule activity when the event is a transfer, and keep checking the rest.",
             L("event.type", "eq", "TRANSFER"), "HOLD", "MULE_ACTIVITY"),
    ])
    n = NB("N09", "Hold capacity 0: every HOLD becomes APPROVE",
           ["hold_capacity_per_hour = 0", "verdicts on those events have no money effect"],
           [("A-951", "C-951", 10000)], rs, cap=0, tags=["consequences"])
    s2 = n.transfer("22:01", c, "A-951", 4000, "X-1")
    n.card("22:02", c, "A-951", 1000, card="CARD-951")
    n.verdict("22:03", s2, "FRAUD")
    n.transfer("22:04", c, "A-951", 5000, "X-1", first_seen="2026-12-10")
    n.transfer("22:05", c, "A-951", 1, "X-2")
    n.end("22:10")
    return n


# --------------------------------------------------------------------------------- N10
def n10():
    c1, c2, c3, c4 = cust("C-1001"), cust("C-1002"), cust("C-1003"), cust("C-1004")
    rs = ruleset("VD-1", [
        rule("R-CF-01", 5,
             "Decline it as mule activity and freeze the account if the payee has been confirmed as a fraudster by the bank's analysts, and don't check any further rules.",
             L("counterparty.confirmed_fraud", "eq", True), "DECLINE", "MULE_ACTIVITY",
             freeze=True, stop=True),
        rule("R-NEW-02", 10,
             "Hold it for the analysts as a social engineering scam when the payee has never been paid by this customer before and the amount is more than 5000 Taka. Keep checking the rest.",
             ALL(L("counterparty.is_new", "eq", True), L("event.amount", "gt", 5000)),
             "HOLD", "SOCIAL_ENGINEERING_SCAM"),
        rule("R-CARD-03", 20,
             "Hold it for the analysts as card testing if the event is a card payment and the amount is 9000 Taka or more, and keep checking the rest.",
             ALL(L("event.type", "eq", "CARD_TXN"), L("event.amount", "gte", 9000)),
             "HOLD", "CARD_TESTING"),
    ])
    n = NB("N10", "Analyst verdicts, releases, captures, confirmed fraudsters, freezes",
           ["FRAUD releases a held amount; LEGIT captures it; LEGIT on INTERNAL credits the receiver",
            "a FRAUD verdict on any TRANSFER (approved, held or declined) confirms its payee",
            "repeated / opposite verdicts change nothing more",
            "verdicts on non-money, capacity-approved, or future events change nothing",
            "money keeps flowing into frozen accounts (credits, releases, INTERNAL credits)",
            "frozen is checked before funds"],
           [("A-1001", "C-1001", 100000), ("A-1002", "C-1002", 50000),
            ("A-1003", "C-1003", 20000), ("A-1004", "C-1004", 30000)], rs, cap=4,
           tags=["consequences"])
    t2 = n.transfer("22:01", c1, "A-1001", 20000, "X-BAD")                       # HOLD 1
    t3 = n.transfer("22:02", c1, "A-1001", 8000, "X-OK")                         # HOLD 2
    t4 = n.transfer("22:03", c1, "A-1001", 10000, "A-1003", rail="INTERNAL")     # HOLD 3
    t5 = n.card("22:04", c4, "A-1004", 9500, card="CARD-1004")                   # HOLD 4
    t6 = n.card("22:05", c4, "A-1004", 9000, card="CARD-1004")                   # capacity
    n.verdict("22:06", t2, "FRAUD")
    n.verdict("22:07", t3, "LEGIT")
    n.verdict("22:08", t4, "LEGIT")
    n.card("22:09", c3, "A-1003", 8000, card="CARD-1003")
    n.transfer("22:10", c2, "A-1002", 100, "X-BAD", first_seen="2026-11-01")     # confirmed -> freeze
    n.verdict("22:11", t2, "FRAUD")
    n.verdict("22:12", t2, "LEGIT")
    s14 = n.login("22:13", c1, "D-1", True)
    n.verdict("22:14", s14, "FRAUD")
    t16 = n.transfer("22:15", c1, "A-1001", 100, "X-NEW2")
    n.verdict("22:16", t16, "FRAUD")
    n.transfer("22:17", c1, "A-1001", 50, "X-NEW2", first_seen="2026-12-10")      # freeze A-1001
    t19 = n.transfer("22:18", c2, "A-1002", 10, "X-FROZ", first_seen="2026-09-09")  # frozen
    n.verdict("22:19", t19, "FRAUD")
    n.transfer("22:20", c4, "A-1004", 10, "X-FROZ", first_seen="2026-09-09")      # freeze A-1004
    n.verdict("22:21", t6, "FRAUD")
    n.verdict("22:22", t5, "FRAUD")
    n.salary("22:23", c4, "A-1004", 1000)
    n.verdict("22:24", 27, "LEGIT")                                               # still in the future
    n.transfer("22:25", c3, "A-1003", 5000, "A-1002", rail="INTERNAL", first_seen="2026-10-10")
    n.login("22:26", c2, "D-2", True)                                             # 27
    n.card("22:27", c2, "A-1002", 999999999, card="CARD-1002")                    # frozen before funds
    t29 = n.transfer("23:00", c3, "A-1003", 6000, "A-1001", rail="INTERNAL")      # HOLD (new hour)
    n.verdict("23:01", t29, "FRAUD")
    n.card("23:02", c1, "A-1001", 1, card="CARD-1001")
    n.transfer("23:03", c3, "A-1003", 100, "A-1001", rail="INTERNAL", first_seen="2026-10-10")
    n.end("23:10")
    return n


# --------------------------------------------------------------------------------- N11
def n11():
    s = cust("C-1201")
    biz = cust("C-1202", segment="BUSINESS", age="36-45")
    rz = rule("R-Z", -5,
              "Approve it with no fraud reason when the customer's segment is business, and don't check any further rules.",
              L("event.customer.segment", "eq", "BUSINESS"), "APPROVE", "NONE", stop=True)
    r10 = rule("R-10", 10,
               "Decline it as card testing when the amount is at least 1000 Taka, and don't check any further rules.",
               L("event.amount", "gte", 1000), "DECLINE", "CARD_TESTING", stop=True)
    r9 = rule("R-9", 10,
              "Hold it for the analysts as mule activity when the amount is at least 1000 Taka, and don't check any further rules.",
              L("event.amount", "gte", 1000), "HOLD", "MULE_ACTIVITY", stop=True)
    rnm = rule("R-STOP-NM", 5,
               "Decline it as an account takeover and don't check any further rules when the amount is more than 1000000 Taka.",
               L("event.amount", "gt", 1000000), "DECLINE", "ACCOUNT_TAKEOVER", stop=True)
    dis_text = f"Decline it as a dormant reactivation and freeze the account when this account already made 2 or more {OUT4} in the 30 minutes before this one, and don't check any further rules."
    rdis_off = rule("R-DIS", 1, dis_text, L("f.out_count_30m", "gte", 2), "DECLINE",
                    "DORMANT_REACTIVATION", freeze=True, stop=True, enabled=False)
    rdis_on = rule("R-DIS", 1, dis_text, L("f.out_count_30m", "gte", 2), "DECLINE",
                   "DORMANT_REACTIVATION", freeze=True, stop=True, enabled=True)
    rB = rule("R-B", 20,
              "Decline it as mule activity when the amount is less than 1000 Taka, and don't check any further rules.",
              L("event.amount", "lt", 1000), "DECLINE", "MULE_ACTIVITY", stop=True)
    ra = rule("R-a", 20,
              "Hold it for the analysts as a social engineering scam when the amount is less than 1000 Taka, and don't check any further rules.",
              L("event.amount", "lt", 1000), "HOLD", "SOCIAL_ENGINEERING_SCAM", stop=True)
    rhr = rule("R-HR", 30,
               "Hold it for the analysts as a dormant reactivation when the hour on the Dhaka clock when it happened is 3, and keep checking the rest.",
               L("txn.hour", "eq", 3), "HOLD", "DORMANT_REACTIVATION")
    r1 = ruleset("P-1", [ra, r9, rB, rhr, rdis_off, r10, rnm, rz])
    r2 = ruleset("P-2", [ra, r9, rB, rhr, rdis_on, r10, rnm, rz])
    m = [
        rule("M-1", 1, "Hold it for the analysts as card testing when the amount is more than 100 Taka, and keep checking the rest.",
             L("event.amount", "gt", 100), "HOLD", "CARD_TESTING"),
        rule("M-2", 2, "Hold it for the analysts as mule activity when the amount is more than 200 Taka, and keep checking the rest.",
             L("event.amount", "gt", 200), "HOLD", "MULE_ACTIVITY"),
        rule("M-3", 3, "Approve it with no fraud reason when the amount is more than 300 Taka, and keep checking the rest.",
             L("event.amount", "gt", 300), "APPROVE", "NONE"),
        rule("M-4", 4, "Decline it as card testing when the amount is more than 5000 Taka, and keep checking the rest.",
             L("event.amount", "gt", 5000), "DECLINE", "CARD_TESTING"),
    ]
    r3 = ruleset("P-3", m)
    r4 = ruleset("P-4", [], default=("DECLINE", "NONE"))
    n = NB("N11", "Rule order: priority, code-point id ties, stop, disabled, negative priority",
           ["lower priority first; negative priority allowed",
            "same priority: ids in code-point order (\"R-10\" < \"R-9\", \"R-B\" < \"R-a\")",
            "a matching stop rule ends evaluation; a non-matching stop rule does nothing",
            "disabled rule skipped and its facts not echoed; enabling it later via RULES_UPDATE",
            "ruleset with zero rules and a DECLINE default (no freeze, reason NONE)",
            "ASSUMPTION block (P-3): several non-stop rules match (tagged assumption:multi_match)"],
           [("A-1201", "C-1201", 100000), ("A-1202", "C-1202", 100000)], r1, cap=50,
           tags=["rule_engine"])
    n.transfer("22:01", s, "A-1201", 5000, "X-1", first_seen="2026-01-01")     # R-10 DECLINE
    n.transfer("22:02", biz, "A-1202", 5000, "X-1", first_seen="2026-01-01")   # R-Z
    n.transfer("22:03", s, "A-1201", 500, "X-1", first_seen="2026-01-01")      # R-B DECLINE
    n.card("22:04", s, "A-1201", 999, card="CARD-1201")                        # R-B
    n.update("22:05", r2)
    n.bill("22:06", s, "A-1201", 10)                                           # R-DIS freeze
    n.bill("22:07", biz, "A-1202", 10)                                         # R-Z first
    n.card("22:08", s, "A-1201", 10, card="CARD-1201")                         # frozen
    n.update("22:10", r3)
    for i, amt in enumerate((50, 150, 250, 350, 6000)):
        n.transfer(f"22:{11 + i}", biz, "A-1202", amt, "X-2", first_seen="2026-01-01")
    n.update("22:20", r4)
    n.transfer("22:21", biz, "A-1202", 1, "X-2", first_seen="2026-01-01")
    n.end("22:30")
    return n


# --------------------------------------------------------------------------------- N12
def n12():
    """Operators and strict types. Every rule is guarded by one account so at most one matches."""
    rules, accts, custs = [], [], {}

    def acct(num, **kw):
        cid, aid = f"C-13{num:02d}", f"A-13{num:02d}"
        custs[aid] = cust(cid, **kw)
        accts.append((aid, cid, 1000000))
        return aid

    def g(aid, rid, cond_text, cond, reason="CARD_TESTING"):
        text = (f"If the payment comes from account \"{aid}\" and {cond_text}, hold it for the "
                f"analysts as {_reason_words(reason)}, and keep checking the rest.")
        rules.append(rule(rid, 10, text, ALL(L("event.account_id", "eq", aid), cond), "HOLD", reason))

    a01 = acct(1); g(a01, "OP-01", "it was made from \"dhaka\"", L("event.geo", "eq", "dhaka"))
    a02 = acct(2); g(a02, "OP-02", "the memo is equal to the string \"7000\"", L("event.memo", "eq", "7000"), "MULE_ACTIVITY")
    a03 = acct(3); g(a03, "OP-03", "whether the payee is new equals the number 1", L("counterparty.is_new", "eq", 1))
    a04 = acct(4); g(a04, "OP-04", "it was sent by one of these rails: \"NPSB\", \"RTGS\"", L("event.rail", "in", ["NPSB", "RTGS"]), "MULE_ACTIVITY")
    a05 = acct(5); g(a05, "OP-05", "the merchant's country is none of these: \"BD\"", L("event.merchant.country", "not_in", ["BD"]))
    a06 = acct(6); g(a06, "OP-06", "the rail is one of an empty list of values, which is never true", L("event.rail", "in", []))
    a07 = acct(7); g(a07, "OP-07", "the rail is none of an empty list of values, which is always true", L("event.rail", "not_in", []), "MULE_ACTIVITY")
    a08 = acct(8); g(a08, "OP-08", "the memo contains any of these, ignoring case: \"invest\", \"লাভ\", \"café\"", L("event.memo", "contains_any", ["invest", "লাভ", "café"]), "SOCIAL_ENGINEERING_SCAM")
    a09 = acct(9); g(a09, "OP-09", "the memo contains any of these, ignoring case: \"\"", L("event.memo", "contains_any", [""]))
    a10 = acct(10); g(a10, "OP-10", "the memo is missing or null", L("event.memo", "is_missing"), "SOCIAL_ENGINEERING_SCAM")
    a11 = acct(11); g(a11, "OP-11", "the memo is not equal to \"gift\"", L("event.memo", "neq", "gift"))
    a12 = acct(12); g(a12, "OP-12", "it is not the case that the memo is equal to \"gift\"", NOT(L("event.memo", "eq", "gift")), "MULE_ACTIVITY")
    a13 = acct(13); g(a13, "OP-13", "the amount is more than 4999 Taka and the amount is less than 5001 Taka", ALL(L("event.amount", "gt", 4999), L("event.amount", "lt", 5001)))
    a14 = acct(14); g(a14, "OP-14", "the amount is at least 5000 Taka and the amount is no more than 5000 Taka", ALL(L("event.amount", "gte", 5000), L("event.amount", "lte", 5000)), "MULE_ACTIVITY")
    a15 = acct(15); g(a15, "OP-15", "all of an empty list of conditions are met, which is always true", ALL())
    a16 = acct(16); g(a16, "OP-16", "any one of an empty list of conditions is met, which is never true", ANY())
    a17 = acct(17); g(a17, "OP-17", "the hour on the Dhaka clock when it happened is none of these: \"22\"", L("txn.hour", "not_in", ["22"]), "DORMANT_REACTIVATION")
    a18 = acct(18); g(a18, "OP-18", "the amount equals the string \"7000\"", L("event.amount", "eq", "7000"))
    a19 = acct(19, home="Sylhet"); g(a19, "OP-19", "it was not made from the customer's home city", L("txn.geo_is_home", "eq", False), "ACCOUNT_TAKEOVER")
    a20 = acct(20); g(a20, "OP-20", "whether the payee is new is equal to the string \"true\"", L("counterparty.is_new", "eq", "true"))
    a21 = acct(21, segment="ELDERLY", age="60+"); g(a21, "OP-21", "the customer is aged 60 or more and the customer is an elderly customer", ALL(L("event.customer.age_band", "eq", "60+"), L("event.customer.segment", "eq", "ELDERLY")), "SOCIAL_ENGINEERING_SCAM")
    a22 = acct(22); g(a22, "OP-22", "the amount is not equal to the string \"100\"", L("event.amount", "neq", "100"))
    a23 = acct(23); g(a23, "OP-23", "the customer first paid this payee more than 0 days ago", L("counterparty.first_seen_days", "gt", 0), "MULE_ACTIVITY")
    a24 = acct(24); g(a24, "OP-24", "either both the amount is at least 100 Taka and it is not the case that it was sent by RTGS, or the memo contains any of these, ignoring case: \"zakat\"", ANY(ALL(L("event.amount", "gte", 100), NOT(L("event.rail", "eq", "RTGS"))), L("event.memo", "contains_any", ["zakat"])))
    a25 = acct(25); g(a25, "OP-25", "it was made from the customer's home city", L("txn.geo_is_home", "eq", True), "ACCOUNT_TAKEOVER")
    a26 = acct(26); g(a26, "OP-26", "the customer's average monthly outgoing amount is one of these: 0, 30000", L("event.customer.avg_monthly_out", "in", [0, 30000]))
    a27 = acct(27); g(a27, "OP-27", "the merchant's category is one of these: \"GROCERY\", \"Grocery\" and it was an online card payment", ALL(L("event.merchant.category", "in", ["GROCERY", "Grocery"]), L("event.entry_mode", "eq", "ONLINE")), "CARD_TESTING")
    a28 = acct(28); g(a28, "OP-28", "the payee's name contains any of these, ignoring case: \"TRADERS\"", L("event.counterparty.name", "contains_any", ["TRADERS"]), "MULE_ACTIVITY")

    rs = ruleset("OP-1", rules)
    n = NB("N12", "Operators and strict JSON types",
           ["eq/neq exact, case-sensitive strings; neq/not_in are FALSE on missing facts",
            "not(...) turns a false-on-missing leaf into true",
            "booleans are not numbers; numbers are not strings (in, not_in, eq, neq)",
            "empty in -> false, empty not_in -> true, empty all -> true, empty any -> false",
            "contains_any: NFC + lower-case both sides, Bangla, decomposed accents, \"\" matches any present string",
            "is_missing: absent or null is missing, \"\" is present",
            "inclusive and exclusive numeric boundaries; nested any/all/not"],
           accts, rs, cap=1000, tags=["rule_engine"])
    C = custs
    n.transfer("22:01", C[a01], a01, 100, "X-1", geo="Dhaka")
    n.transfer("22:01:10", C[a01], a01, 100, "X-1", geo="dhaka")
    n.transfer("22:01:20", C[a01], a01, 100, "X-1", geo="Dhaka ")
    n.transfer("22:02", C[a02], a02, 100, "X-1", memo="7000")
    n.transfer("22:02:10", C[a02], a02, 7000, "X-1", memo="seven thousand")
    n.transfer("22:03", C[a03], a03, 100, "X-1")
    n.transfer("22:04", C[a04], a04, 100, "X-1", rail="NPSB")
    n.transfer("22:04:10", C[a04], a04, 100, "X-1", rail="BEFTN")
    n.mfs("22:04:20", C[a04], a04, 100)
    n.card("22:05", C[a05], a05, 100, merchant=("M-5", "TRAVEL", "BD"))
    n.card("22:05:10", C[a05], a05, 100, merchant=("M-6", "TRAVEL", "IN"))
    n.transfer("22:05:20", C[a05], a05, 100, "X-1")
    n.transfer("22:06", C[a06], a06, 100, "X-1")
    n.transfer("22:07", C[a07], a07, 100, "X-1", rail="RTGS")
    n.card("22:07:10", C[a07], a07, 100)
    n.transfer("22:08", C[a08], a08, 100, "X-1", memo="INVESTMENT plan")
    n.transfer("22:08:10", C[a08], a08, 100, "X-1", memo="বিনিয়োগে লাভ হবে")
    n.transfer("22:08:20", C[a08], a08, 100, "X-1", memo="café bill")
    n.transfer("22:08:30", C[a08], a08, 100, "X-1", memo="Cafe bill")
    n.transfer("22:08:40", C[a08], a08, 100, "X-1")
    n.mfs("22:08:50", C[a08], a08, 100, memo="ইনভেস্ট লাভ")
    n.transfer("22:09", C[a09], a09, 100, "X-1", memo="")
    n.transfer("22:09:10", C[a09], a09, 100, "X-1", memo=None)
    n.transfer("22:09:20", C[a09], a09, 100, "X-1")
    n.transfer("22:10", C[a10], a10, 100, "X-1")
    n.transfer("22:10:10", C[a10], a10, 100, "X-1", memo=None)
    n.transfer("22:10:20", C[a10], a10, 100, "X-1", memo="")
    n.transfer("22:11", C[a11], a11, 100, "X-1", memo="gift")
    n.transfer("22:11:10", C[a11], a11, 100, "X-1", memo="Gift")
    n.transfer("22:11:20", C[a11], a11, 100, "X-1")
    n.transfer("22:12", C[a12], a12, 100, "X-1")
    n.transfer("22:12:10", C[a12], a12, 100, "X-1", memo="gift")
    for i, amt in enumerate((4999, 5000, 5001)):
        n.transfer(f"22:13:{i * 10:02d}", C[a13], a13, amt, "X-1")
    for i, amt in enumerate((4999, 5000, 5001)):
        n.transfer(f"22:14:{i * 10:02d}", C[a14], a14, amt, "X-1")
    n.bill("22:15", C[a15], a15, 100)
    n.bill("22:16", C[a16], a16, 100)
    n.transfer("22:17", C[a17], a17, 100, "X-1")
    n.transfer("22:18", C[a18], a18, 7000, "X-1")
    n.transfer("22:19", C[a19], a19, 100, "X-1", geo="Dhaka")
    n.transfer("22:19:10", C[a19], a19, 100, "X-1", geo="Sylhet")
    n.card("22:19:20", C[a19], a19, 100)
    n.transfer("22:20", C[a20], a20, 100, "X-1")
    n.transfer("22:21", C[a21], a21, 100, "X-1")
    n.transfer("22:22", C[a22], a22, 100, "X-1")
    n.transfer("22:23", C[a23], a23, 100, "X-1", first_seen="2026-12-09")
    n.transfer("22:23:10", C[a23], a23, 100, "X-1", first_seen="2026-12-10")
    n.transfer("22:23:20", C[a23], a23, 100, "X-1")
    n.transfer("22:24", C[a24], a24, 100, "X-1", rail="RTGS")
    n.transfer("22:24:10", C[a24], a24, 100, "X-1", rail="NPSB")
    n.transfer("22:24:20", C[a24], a24, 50, "X-1", rail="RTGS", memo="ZAKAT fund")
    n.transfer("22:24:30", C[a24], a24, 50, "X-1", rail="RTGS")
    n.transfer("22:25", C[a25], a25, 100, "X-1")
    n.bill("22:25:10", C[a25], a25, 100)
    n.transfer("22:26", C[a26], a26, 100, "X-1")
    n.card("22:27", C[a27], a27, 100, merchant=("M-7", "GROCERY", "BD"), mode="ONLINE")
    n.card("22:27:10", C[a27], a27, 100, merchant=("M-7", "grocery", "BD"), mode="ONLINE")
    n.card("22:27:20", C[a27], a27, 100, merchant=("M-7", "Grocery", "BD"), mode="POS")
    n.transfer("22:28", C[a28], a28, 100, "X-1", name="Rakib Traders")
    n.transfer("22:28:10", C[a28], a28, 100, "X-1", name="Rakib Trade")
    n.end("22:40")
    return n


def _reason_words(code):
    return {"ACCOUNT_TAKEOVER": "an account takeover", "MULE_ACTIVITY": "mule activity",
            "SOCIAL_ENGINEERING_SCAM": "a social engineering scam", "CARD_TESTING": "card testing",
            "DORMANT_REACTIVATION": "a dormant reactivation"}[code]


# --------------------------------------------------------------------------------- N13
def n13():
    a, b = cust("C-1401"), cust("C-1402")
    rs = ruleset("CT-1", [
        rule("R-CT-1", 10,
             "Decline it as card testing and freeze the account when this is an online card payment and the number of earlier card payments of 100 Taka or less on this same card in the 10 minutes before this one is 3 or more. Don't check any further rules.",
             ALL(L("event.entry_mode", "eq", "ONLINE"), L("f.small_card_10m", "gte", 3)),
             "DECLINE", "CARD_TESTING", freeze=True, stop=True),
        rule("R-CT-2", 20,
             "Hold it for the analysts as card testing if the number of earlier card payments on this same card in the 5 minutes before this one is at least 2 and the largest earlier card payment amount on this same card in the 30 minutes before this one, not counting this one, is less than 50 Taka. Don't check any further rules.",
             ALL(L("f.card_cnt_5m", "gte", 2), L("f.card_max_30m", "lt", 50)),
             "HOLD", "CARD_TESTING", stop=True),
        rule("R-CT-3", 30,
             "If the largest card payment amount on this same card in the 120 minutes before this one, counting this payment too, is 50000 Taka or more and the merchant's country is none of these: \"BD\", decline it as card testing, and don't check any further rules.",
             ALL(L("f.card_max_120m", "gte", 50000), L("event.merchant.country", "not_in", ["BD"])),
             "DECLINE", "CARD_TESTING", stop=True),
        rule("R-CT-4", 40,
             "Hold it for the analysts as card testing when the number of earlier card payments on this same card in the 15 minutes before this one is more than 4, and don't check any further rules.",
             L("f.card_txn_15m", "gt", 4), "HOLD", "CARD_TESTING", stop=True),
        rule("R-CT-5", 50,
             "Approve it with no fraud reason when the number of earlier card payments on this same card in the 30 minutes before this one is 0 and the number of earlier card payments on this same card in the 10 minutes before this one is 0, and don't check any further rules.",
             ALL(L("f.card_30m", "eq", 0), L("f.card_count_10m", "eq", 0)), "APPROVE", "NONE", stop=True),
    ])
    n = NB("N13", "Card testing: every card feature, window edges, current-event inclusion",
           ["small_card_10m, card_cnt_5m, card_count_10m, card_txn_15m, card_30m (current never counts)",
            "card_max_30m excludes the current payment, card_max_120m includes it",
            "window edges: exactly W minutes before counts, W minutes + 1 s does not",
            "declined and frozen-declined card payments still count in history",
            "on a TRANSFER every card feature is missing (null)"],
           [("A-1401", "C-1401", 200000), ("A-1402", "C-1402", 500000)], rs, cap=100,
           tags=["rule_engine", "facts"])
    n.card("22:01", a, "A-1401", 10, card="CARD-A")
    n.card("22:02", a, "A-1401", 20, card="CARD-A", mode="ONLINE")
    n.card("22:03", a, "A-1401", 30, card="CARD-A", mode="ONLINE")
    n.card("22:04", a, "A-1401", 40, card="CARD-A", mode="ONLINE")           # freeze
    n.card("22:05", a, "A-1401", 5, card="CARD-A2", mode="ONLINE")           # frozen
    n.card("22:10", b, "A-1402", 60000, card="CARD-C", merchant=("M-SG", "ELECTRONICS", "SG"))
    n.card("22:11", b, "A-1402", 100, card="CARD-C")
    n.card("22:12", b, "A-1402", 200, card="CARD-C", merchant=("M-IN", "TRAVEL", "IN"))
    n.card("22:13", b, "A-1402", 300, card="CARD-C")
    n.card("22:14", b, "A-1402", 400, card="CARD-C")
    n.card("22:15", b, "A-1402", 500, card="CARD-C")
    n.card("22:20:00", b, "A-1402", 70000, card="CARD-D")
    n.card("22:25:00", b, "A-1402", 1, card="CARD-D")
    n.card("22:30:01", b, "A-1402", 1, card="CARD-D")
    n.card("22:35:01", b, "A-1402", 1, card="CARD-D", mode="ONLINE")
    n.card("22:40:00", b, "A-1402", 1, card="CARD-D", mode="ONLINE")
    n.card("22:40:01", b, "A-1402", 2, card="CARD-D", mode="ONLINE")
    n.transfer("22:45", b, "A-1402", 1000, "X-14")
    n.card("00:20:00", b, "A-1402", 10, card="CARD-D", merchant=("M-US", "GAMES", "US"))
    n.card("00:20:01", b, "A-1402", 10, card="CARD-D", merchant=("M-US", "GAMES", "US"))
    n.card("00:31:00", b, "A-1402", 10, card="CARD-D", merchant=("M-US", "GAMES", "US"))
    n.end("01:00")
    return n


# --------------------------------------------------------------------------------- N14
def n14():
    cs = {i: cust(f"C-15{i:02d}") for i in range(1, 8)}
    accts = [(f"A-15{i:02d}", f"C-15{i:02d}", 100000) for i in range(1, 8)]
    rs = ruleset("MU-1", [
        rule("R-MU-1", 10,
             "Decline it as mule activity and freeze the account when the number of different accounts that sent transfers to this same payee in the 15 minutes before this one, counting this transfer, is 3 or more, and don't check any further rules.",
             L("f.senders_15m", "gte", 3), "DECLINE", "MULE_ACTIVITY", freeze=True, stop=True),
        rule("R-MU-2", 20,
             "Hold it for the analysts as mule activity if either the number of different accounts that sent transfers to this same payee in the 60 minutes before this one, not counting this transfer, is at least 4, or the number of different accounts that sent transfers to this same payee in the 30 minutes before this one, counting this transfer, is at least 3. Don't check any further rules.",
             ANY(L("f.payers_60m", "gte", 4), L("f.cp_senders_30m", "gte", 3)),
             "HOLD", "MULE_ACTIVITY", stop=True),
        rule("R-MU-3", 30,
             "Hold it for the analysts as mule activity when the number of different customers who logged in or made transfers on this same device in the 60 minutes before this one, not counting this one, is 2 or more, and don't check any further rules.",
             L("f.dev_people_60m", "gte", 2), "HOLD", "MULE_ACTIVITY", stop=True),
        rule("R-MU-4", 40,
             "Decline it as mule activity if the total amount of this account's earlier transfers to payees it had never paid before, in the 90 minutes before this one, is more than 30000 Taka, and don't check any further rules.",
             L("f.out_new_sum_90m", "gt", 30000), "DECLINE", "MULE_ACTIVITY", stop=True),
        rule("R-MU-5", 50,
             "Approve it with no fraud reason when the number of different accounts that sent transfers to this same payee in the 60 minutes before this one, counting this transfer, is 1 and the payee's bank is \"Agrani Bank\", and don't check any further rules.",
             ALL(L("f.senders_to_cp_60m", "eq", 1), L("event.counterparty.bank", "eq", "Agrani Bank")),
             "APPROVE", "NONE", stop=True),
    ])
    n = NB("N14", "Mule activity: distinct senders per payee, shared devices, new-payee sums",
           ["senders_15m / cp_senders_30m / senders_to_cp_60m include the current transfer",
            "payers_60m does not", "distinct counts: the same account twice counts once",
            "dev_people_60m counts customers across logins and transfers on one device",
            "out_new_sum_90m sums only transfers whose payee was new (first_seen null)"],
           accts, rs, cap=100, tags=["rule_engine", "facts"])
    # payee X-MULE: senders spread out so that 30m >= 3 but 15m < 3
    n.transfer("22:00:30", cs[1], "A-1501", 1000, "X-MULE", dev="D-1501", bank="Agrani Bank")
    n.transfer("22:10", cs[2], "A-1502", 1000, "X-MULE", dev="D-1502", bank="Agrani Bank")
    n.transfer("22:11", cs[2], "A-1502", 1000, "X-MULE", first_seen="2026-12-10", dev="D-1502")
    n.transfer("22:20", cs[3], "A-1503", 1000, "X-MULE", dev="D-1503")           # cp_senders_30m=3
    n.transfer("22:24", cs[4], "A-1504", 1000, "X-MULE", dev="D-1504")           # senders_15m = 3
    n.transfer("22:40", cs[5], "A-1505", 1000, "X-MULE", dev="D-1505")           # payers_60m = 4
    n.transfer("22:40:30", cs[5], "A-1505", 1000, "X-MULE2", dev="D-1505", bank="Agrani Bank")
    # shared device D-SH used by several customers
    n.login("22:41", cs[6], "D-SH", True)
    n.login("22:42", cs[7], "D-SH", True)
    n.transfer("22:43", cs[6], "A-1506", 500, "X-P", first_seen="2026-01-01", dev="D-SH")
    n.transfer("22:44", cs[1], "A-1501", 500, "X-P", first_seen="2026-01-01", dev="D-SH")
    # new-payee sum on A-1507
    for i, (amt, fs) in enumerate([(12000, None), (9000, "2026-01-01"), (15000, None),
                                   (4000, None), (100, "2026-01-01")]):
        n.transfer(f"23:{i * 5:02d}", cs[7], "A-1507", amt, f"X-N{i}", first_seen=fs, dev="D-1507")
    n.transfer("00:31", cs[7], "A-1507", 100, "X-N9", first_seen="2026-01-01", dev="D-1507")
    n.end("00:40")
    return n


# --------------------------------------------------------------------------------- N15
def n15():
    a = cust("C-1601", home="Bogura")
    b = cust("C-1602", home="Dhaka")
    rs = ruleset("MF-1", [
        rule("R-MF-1", 10,
             "Hold it for the analysts as mule activity when the number of different MFS agents that paid out MFS cash-outs from this account in the 90 minutes before this one, counting this one if it is an MFS cash-out, is 3 or more, and don't check any further rules.",
             L("f.agents_90m", "gte", 3), "HOLD", "MULE_ACTIVITY", stop=True),
        rule("R-MF-2", 20,
             "Decline it as a social engineering scam if this account already made 2 or more MFS cash-outs in the 10 minutes before this one and the largest earlier MFS cash-out amount from this account in the 45 minutes before this one is at least 20000 Taka, and don't check any further rules.",
             ALL(L("f.cashouts_10m", "gte", 2), L("f.cash_max_45m", "gte", 20000)),
             "DECLINE", "SOCIAL_ENGINEERING_SCAM", stop=True),
        rule("R-MF-3", 30,
             "Hold it for the analysts as a social engineering scam when the customer already made 4 or more MFS cash-outs in the 60 minutes before this one, and don't check any further rules.",
             L("f.cash_count_60m", "gte", 4), "HOLD", "SOCIAL_ENGINEERING_SCAM", stop=True),
        rule("R-MF-4", 40,
             "Decline it as a social engineering scam if the memo of this account's previous transfer or MFS cash-out contains any of these, ignoring case: \"otp\", \"pin\", and don't check any further rules.",
             L("f.last_out_memo", "contains_any", ["otp", "pin"]), "DECLINE", "SOCIAL_ENGINEERING_SCAM", stop=True),
        rule("R-MF-5", 50,
             "Hold it for the analysts as a dormant reactivation when it is an MFS cash-out, it was not made from the customer's home city, and the number of earlier transfers or MFS cash-outs of 10000 Taka or more made from this same device in the 60 minutes before this one is missing or null. Don't check any further rules.",
             ALL(L("event.type", "eq", "MFS_CASHOUT"), L("txn.geo_is_home", "eq", False),
                 L("f.dev_big_60m", "is_missing")), "HOLD", "DORMANT_REACTIVATION", stop=True),
    ])
    n = NB("N15", "MFS cash-outs: agents, counts, maxima, last memos, missing device",
           ["agents_90m distinct agents incl. current", "cashouts_10m / cash_max_45m / cash_count_60m",
            "last_out_memo looks at the latest transfer OR cash-out (even if it has no memo)",
            "an MFS cash-out has no device_id: f.dev_big_60m is missing for it"],
           [("A-1601", "C-1601", 300000), ("A-1602", "C-1602", 300000)], rs, cap=100,
           tags=["rule_engine", "facts"])
    n.mfs("22:00:30", a, "A-1601", 25000, agent="AG-1", geo="Bogura")
    n.mfs("22:05", a, "A-1601", 1000, agent="AG-2", geo="Bogura")
    n.mfs("22:08", a, "A-1601", 1000, agent="AG-2", geo="Bogura")      # agents 2 -> R-MF-2 (2 in 10m? 22:00:30 excluded)
    n.mfs("22:09", a, "A-1601", 1000, agent="AG-3", geo="Bogura")      # agents 3
    n.mfs("23:45", a, "A-1601", 1000, agent="AG-1", geo="Bogura")      # 90 min later: agents reset
    n.transfer("23:50", a, "A-1601", 500, "X-1", first_seen="2026-01-01", memo="your OTP is 1234", geo="Bogura")
    n.mfs("23:51", a, "A-1601", 500, agent="AG-1", geo="Bogura")       # last_out_memo has OTP
    n.mfs("23:52", a, "A-1601", 500, agent="AG-1", geo="Bogura")       # last_out_memo: previous mfs has none
    n.mfs("23:53", b, "A-1602", 2000, agent="AG-9", geo="Khulna")      # not home, dev missing -> HOLD
    n.mfs("23:54", b, "A-1602", 2000, agent="AG-9", geo="Dhaka")
    n.mfs("23:55", b, "A-1602", 2000, agent="AG-9", geo="Dhaka")
    n.mfs("23:56", b, "A-1602", 2000, agent="AG-9", geo="Dhaka")
    n.mfs("23:57", b, "A-1602", 2000, agent="AG-9", geo="Dhaka")       # cash_count_60m = 4
    n.transfer("23:58", b, "A-1602", 2000, "X-2", first_seen="2026-01-01", geo="Khulna")
    n.end("00:10")
    return n


# --------------------------------------------------------------------------------- N16
def n16():
    el = cust("C-1701", segment="ELDERLY", age="60+", avg=10000, home="Pabna")
    yo = cust("C-1702", segment="EXPAT_FAMILY", age="36-45", avg=50000, home="Sylhet")
    e2 = cust("C-1703", segment="ELDERLY", age="60+", avg=10000, home="Bogura")
    rs = ruleset("SE-1", [
        rule("R-SE-1", 10,
             "Decline it as a social engineering scam and freeze the account when the customer is an elderly customer, the memo contains any of these, ignoring case: \"প্রাইজ\", \"lottery\", \"bkash agent\", and the payee has never been paid by this customer before. Don't check any further rules.",
             ALL(L("event.customer.segment", "eq", "ELDERLY"),
                 L("event.memo", "contains_any", ["প্রাইজ", "lottery", "bkash agent"]),
                 L("counterparty.is_new", "eq", True)),
             "DECLINE", "SOCIAL_ENGINEERING_SCAM", freeze=True, stop=True),
        rule("R-SE-2", 20,
             "Hold it for the analysts as a social engineering scam when the customer is aged 60 or more and the amount is 300 percent or more of the customer's average monthly outgoing amount, and don't check any further rules.",
             ALL(L("event.customer.age_band", "eq", "60+"), L("txn.amount_pct_of_monthly_avg", "gte", 300)),
             "HOLD", "SOCIAL_ENGINEERING_SCAM", stop=True),
        rule("R-SE-3", 30,
             "Hold it for the analysts as a social engineering scam if the customer added this payee as a beneficiary 10 minutes ago or less and the amount is at least 20000 Taka, and don't check any further rules.",
             ALL(L("counterparty.mins_since_beneficiary_add", "lte", 10), L("event.amount", "gte", 20000)),
             "HOLD", "SOCIAL_ENGINEERING_SCAM", stop=True),
        rule("R-SE-4", 40,
             "Decline it as a social engineering scam when the hour on the Dhaka clock when it happened is one of these: 0, 1, 2, 3 and the customer first paid this payee 1 day ago or less, and don't check any further rules.",
             ALL(L("txn.hour", "in", [0, 1, 2, 3]), L("counterparty.first_seen_days", "lte", 1)),
             "DECLINE", "SOCIAL_ENGINEERING_SCAM", stop=True),
        rule("R-SE-5", 50,
             "Hold it for the analysts as a social engineering scam when the total amount of this customer's earlier transfers and logins in the 60 minutes before this one is at least 50000 Taka and the memo of this account's previous transfer is \"loan\", and don't check any further rules.",
             ALL(L("f.cust_amt_60m", "gte", 50000), L("f.last_memo", "eq", "loan")),
             "HOLD", "SOCIAL_ENGINEERING_SCAM", stop=True),
    ])
    n = NB("N16", "Social engineering: memos, elderly customers, beneficiary adds, first-seen days",
           ["contains_any with Bangla and multi-word phrases", "age band 60+ and segment ELDERLY",
            "amount_pct_of_monthly_avg floors", "mins_since_beneficiary_add uses the latest add of that payee",
            "first_seen_days on the Dhaka calendar across midnight", "cust_amt_60m sums transfers (logins have no amount)"],
           [("A-1701", "C-1701", 500000), ("A-1702", "C-1702", 500000), ("A-1703", "C-1703", 100000)], rs, cap=100,
           tags=["rule_engine", "facts"])
    n.transfer("22:01", el, "A-1701", 1000, "X-S1", memo="আপনি প্রাইজ জিতেছেন", geo="Pabna")
    n.transfer("22:02", yo, "A-1702", 1000, "X-S1", memo="Lottery win", geo="Sylhet")
    n.transfer("22:03", yo, "A-1702", 149999, "X-S2", first_seen="2026-01-01", geo="Sylhet")  # 299 %
    n.benadd("22:04", yo, "X-S3", name="New Friend")
    n.transfer("22:14", yo, "A-1702", 20000, "X-S3", geo="Sylhet")      # 10 min since add
    n.benadd("22:15", yo, "X-S3", name="New Friend")                     # added again
    n.transfer("22:26", yo, "A-1702", 20000, "X-S3", geo="Sylhet")      # 11 min since latest add
    n.login("22:27", yo, "D-17", True)
    n.transfer("22:28", yo, "A-1702", 5000, "X-S4", first_seen="2026-06-01", memo="loan", geo="Sylhet")
    n.transfer("22:29", yo, "A-1702", 100, "X-S4", first_seen="2026-06-01", geo="Sylhet")
    n.transfer("23:59", yo, "A-1702", 100, "X-S5", first_seen="2026-12-09", geo="Sylhet")
    n.transfer("00:01", yo, "A-1702", 100, "X-S5", first_seen="2026-12-09", geo="Sylhet")   # 2 days
    n.transfer("00:02", yo, "A-1702", 100, "X-S6", first_seen="2026-12-10", geo="Sylhet")   # 1 day
    n.card("00:03", el, "A-1701", 30000, card="CARD-1701")              # frozen first: ACCOUNT_FROZEN
    n.card("00:04", e2, "A-1703", 29999, card="CARD-1703")              # 299 % (floored): approve
    n.card("00:05", e2, "A-1703", 30000, card="CARD-1703")              # exactly 300 %: R-SE-2 hold
    n.end("00:30")
    return n


# --------------------------------------------------------------------------------- N17
def n17():
    old = cust("C-1801", segment="GENERAL", age="46-59", acct_age=4000, last_active=400)
    new = cust("C-1802", segment="STUDENT", age="18-25", acct_age=10, last_active=0)
    rs = ruleset("DR-1", [
        rule("R-DR-1", 10,
             "Decline it as a dormant reactivation and freeze the account when the customer was last active 365 or more days ago, the customer's most recent password reset was 60 minutes ago or less, and the method of that most recent password reset is not equal to \"SMS_OTP\". Don't check any further rules.",
             ALL(L("event.customer.last_active_days", "gte", 365), L("f.mins_since_reset", "lte", 60),
                 L("f.last_reset_method", "neq", "SMS_OTP")),
             "DECLINE", "DORMANT_REACTIVATION", freeze=True, stop=True),
        rule("R-DR-2", 20,
             "Hold it for the analysts as a dormant reactivation when the customer tried to log in from 2 or more different devices in the 60 minutes before this one and the minutes since the customer's most recent successful login is missing or null, and don't check any further rules.",
             ALL(L("f.devices_60m", "gte", 2), L("f.mins_since_login", "is_missing")),
             "HOLD", "DORMANT_REACTIVATION", stop=True),
        rule("R-DR-3", 30,
             "Hold it for the analysts as an account takeover when the customer's most recent device change was less than 15 minutes ago and the new device from that change is not equal to \"D-HOME\", and don't check any further rules.",
             ALL(L("f.mins_since_device_change", "lt", 15), L("f.new_device", "neq", "D-HOME")),
             "HOLD", "ACCOUNT_TAKEOVER", stop=True),
        rule("R-DR-4", 40,
             "Hold it for the analysts as an account takeover when the account was opened less than 30 days ago and the customer's most recent failed login was 5 minutes ago or less, and don't check any further rules.",
             ALL(L("event.customer.account_age_days", "lt", 30), L("f.mins_since_fail", "lte", 5)),
             "HOLD", "ACCOUNT_TAKEOVER", stop=True),
    ])
    n = NB("N17", "Dormant reactivation and device/session history features",
           ["last_reset_method / mins_since_reset; neq is false when the method is missing",
            "devices_60m counts distinct devices of logins (success or not)",
            "mins_since_login only looks at successful logins; is_missing when none",
            "new_device / mins_since_device_change use the latest change",
            "mins_since_fail only looks at failed logins"],
           [("A-1801", "C-1801", 90000), ("A-1802", "C-1802", 90000)], rs, cap=100,
           tags=["rule_engine", "facts"])
    n.transfer("22:01", old, "A-1801", 100, "X-1", first_seen="2026-01-01")    # no reset yet
    n.login("22:02", old, "D-A", False)
    n.login("22:03", old, "D-B", False)
    n.transfer("22:04", old, "A-1801", 100, "X-1", first_seen="2026-01-01")    # devices 2, no success
    n.reset("22:05", old, "D-B", "SMS_OTP")
    n.transfer("22:06", old, "A-1801", 100, "X-1", first_seen="2026-01-01")    # SMS_OTP -> not R-DR-1
    n.reset("22:07", old, "D-B", "CALL_CENTER")
    n.transfer("22:08", old, "A-1801", 100, "X-1", first_seen="2026-01-01")    # freeze
    n.devchange("22:10", new, "D-HOME", "D-NEW")
    n.transfer("22:11", new, "A-1802", 100, "X-2", first_seen="2026-01-01")    # 1 min since change
    n.devchange("22:12", new, "D-NEW", "D-HOME")
    n.transfer("22:13", new, "A-1802", 100, "X-2", first_seen="2026-01-01")    # new device D-HOME
    n.login("22:14", new, "D-HOME", False)
    n.login("22:15", new, "D-HOME", True)
    n.transfer("22:19", new, "A-1802", 100, "X-2", first_seen="2026-01-01")    # fail 5 min ago
    n.transfer("22:20", new, "A-1802", 100, "X-2", first_seen="2026-01-01")    # fail 6 min ago
    n.transfer("22:40", new, "A-1802", 100, "X-2", first_seen="2026-01-01")
    n.end("22:50")
    return n


# --------------------------------------------------------------------------------- N18
def n18():
    a, b = cust("C-1901"), cust("C-1902")
    rs = ruleset("DV-1", [
        rule("R-DV-1", 10,
             "Decline it as an account takeover when the number of earlier failed logins on this same device in the 30 minutes before this one is 3 or more, and don't check any further rules.",
             L("f.dev_fail_30m", "gte", 3), "DECLINE", "ACCOUNT_TAKEOVER", stop=True),
        rule("R-DV-2", 20,
             "Hold it for the analysts as an account takeover if the customer failed to log in 2 or more times in the 25 minutes before this event and failed to log in fewer than 2 times in the 20 minutes before this event, and don't check any further rules.",
             ALL(L("f.failed_25m", "gte", 2), L("f.failed_logins_20m", "lt", 2)),
             "HOLD", "ACCOUNT_TAKEOVER", stop=True),
        rule("R-DV-3", 30,
             "Hold it for the analysts as an account takeover when the customer failed to log in at least 4 times in the 60 minutes before this event and it is not the case that the customer failed to log in 1 or more times in the 30 minutes before this event. Don't check any further rules.",
             ALL(L("f.failed_logins_60m", "gte", 4), NOT(L("f.failed_logins_30m", "gte", 1))),
             "HOLD", "ACCOUNT_TAKEOVER", stop=True),
        rule("R-DV-4", 40,
             "Decline it as mule activity when the number of earlier transfers or MFS cash-outs of 10000 Taka or more made from this same device in the 60 minutes before this one is at least 2, and don't check any further rules.",
             L("f.dev_big_60m", "gte", 2), "DECLINE", "MULE_ACTIVITY", stop=True),
        rule("R-DV-5", 50,
             "Hold it for the analysts as mule activity when the total amount of this customer's earlier transfers and logins in the 60 minutes before this one is 30000 Taka or more, and don't check any further rules.",
             L("f.cust_amt_60m", "gte", 30000), "HOLD", "MULE_ACTIVITY", stop=True),
    ])
    n = NB("N18", "Logins and devices: failure windows 20/25/30/45/60, device features",
           ["dev_fail_30m is per device across customers", "failed_25m vs failed_logins_20m isolates a 20-25 min band",
            "not(...) over a window", "dev_big_60m: only transfers/cash-outs >= 10000 on the same device",
            "cust_amt_60m skips logins (no amount)"],
           [("A-1901", "C-1901", 500000), ("A-1902", "C-1902", 500000)], rs, cap=100,
           tags=["rule_engine", "facts"])
    n.login("22:00:30", a, "D-X", False)
    n.login("22:01", b, "D-X", False)
    n.login("22:02", a, "D-X", False)
    n.transfer("22:03", b, "A-1902", 100, "X-1", first_seen="2026-01-01", dev="D-X")   # dev_fail 3
    n.transfer("22:24", a, "A-1901", 100, "X-1", first_seen="2026-01-01", dev="D-Y")   # 22-24 min band
    n.transfer("22:26", a, "A-1901", 100, "X-1", first_seen="2026-01-01", dev="D-Y")   # 25m excludes 22:00:30
    for t in ("22:30", "22:31", "22:32", "22:33"):
        n.login(t, b, "D-Z", False)
    n.transfer("23:02", b, "A-1902", 100, "X-1", first_seen="2026-01-01", dev="D-Z")   # 60m >= 4, 30m 1
    n.transfer("23:04", b, "A-1902", 100, "X-1", first_seen="2026-01-01", dev="D-Z")   # 30m 0 -> R-DV-3
    n.transfer("23:10", a, "A-1901", 10000, "X-2", first_seen="2026-01-01", dev="D-BIG")
    n.transfer("23:11", a, "A-1901", 9999, "X-2", first_seen="2026-01-01", dev="D-BIG")
    n.transfer("23:12", a, "A-1901", 15000, "X-2", first_seen="2026-01-01", dev="D-BIG")
    n.transfer("23:13", a, "A-1901", 100, "X-2", first_seen="2026-01-01", dev="D-BIG")   # dev_big 2
    n.mfs("23:14", a, "A-1901", 100)
    n.transfer("23:15", a, "A-1901", 100, "X-2", first_seen="2026-01-01", dev="D-OTHER")  # cust_amt
    n.end("23:30")
    return n


# --------------------------------------------------------------------------------- N19
def n19():
    a, b, c = cust("C-2001"), cust("C-2002"), cust("C-2003")
    d, e = cust("C-2004"), cust("C-2005")
    rs = ruleset("OS-1", [
        rule("R-OS-1", 10,
             f"Decline it as mule activity when the total amount of this account's {OUT4} in the 15 minutes before this one is 30000 Taka or more, and don't check any further rules.",
             L("f.out_sum_15m", "gte", 30000), "DECLINE", "MULE_ACTIVITY", stop=True),
        rule("R-OS-2", 20,
             f"Hold it for the analysts as mule activity when the total amount of this account's {OUT4} in the 30 minutes before this one is at least 40000 Taka and the total amount of this account's {OUT4} in the 60 minutes before this one is less than 60000 Taka, and don't check any further rules.",
             ALL(L("f.out_sum_30m", "gte", 40000), L("f.out_sum_60m", "lt", 60000)),
             "HOLD", "MULE_ACTIVITY", stop=True),
        rule("R-OS-3", 30,
             f"Hold it for the analysts as a social engineering scam when the total amount of this account's {OUT4} in the 90 minutes before this one is more than 100000 Taka, and don't check any further rules.",
             L("f.out_sum_90m", "gt", 100000), "HOLD", "SOCIAL_ENGINEERING_SCAM", stop=True),
        rule("R-OS-4", 40,
             f"Hold it for the analysts as card testing when any one of these is true: this account already made 6 or more {OUT4} in the 15 minutes before this one, 7 or more in the 20 minutes before this one, or 8 or more in the 25 minutes before this one. Don't check any further rules.",
             ANY(L("f.out_count_15m", "gte", 6), L("f.out_count_20m", "gte", 7), L("f.out_count_25m", "gte", 8)),
             "HOLD", "CARD_TESTING", stop=True),
        rule("R-OS-5", 50,
             f"Decline it as a dormant reactivation when this account made 0 {OUT4} in the 30 minutes before this one but 1 or more in the 60 minutes before this one, and don't check any further rules.",
             ALL(L("f.out_count_30m", "eq", 0), L("f.out_cnt_60m", "gte", 1)),
             "DECLINE", "DORMANT_REACTIVATION", stop=True),
        rule("R-OS-6", 60,
             f"Hold it for the analysts as mule activity when the largest earlier transfer amount from this account in the 60 minutes before this one is 20000 Taka or more and this account's previous {OUT4[:-1]} was 2 minutes ago or less, and don't check any further rules.",
             ALL(L("f.tr_max_60m", "gte", 20000), L("f.mins_since_out", "lte", 2)),
             "HOLD", "MULE_ACTIVITY", stop=True),
        rule("R-OS-7", 70,
             "Hold it for the analysts as card testing when the number of earlier bill payments from this account in the 20 minutes before this one is 3 or more, and don't check any further rules.",
             L("f.bills_20m", "gte", 3), "HOLD", "CARD_TESTING", stop=True),
    ])
    n = NB("N19", "Outgoing sums and counts over every defined window, exact window edges",
           ["out_sum_15/30/60/90m, out_count_15/20/25/30m, out_cnt_60m, tr_max_60m, mins_since_out, bills_20m",
            "an event exactly W minutes earlier is inside the window; W minutes + 1 s is not",
            "mins_since_* rounds down whole minutes"],
           [("A-2001", "C-2001", 1000000), ("A-2002", "C-2002", 1000000), ("A-2003", "C-2003", 1000000),
            ("A-2004", "C-2004", 1000000), ("A-2005", "C-2005", 1000000)],
           rs, cap=100, tags=["rule_engine", "facts"])
    n.transfer("22:00:30", a, "A-2001", 20000, "X-1", first_seen="2026-01-01")
    n.card("22:10", a, "A-2001", 9000, card="CARD-2001")
    n.transfer("22:15:30", a, "A-2001", 1000, "X-1", first_seen="2026-01-01")   # exactly 15 min after 22:00:30
    n.transfer("22:15:31", a, "A-2001", 1000, "X-1", first_seen="2026-01-01")   # 15 min + 1 s
    n.transfer("22:17:30", a, "A-2001", 1000, "X-1", first_seen="2026-01-01")   # mins_since_out = 1 (119 s)
    n.transfer("22:30:00", a, "A-2001", 30000, "X-1", first_seen="2026-01-01")
    n.transfer("22:31:00", a, "A-2001", 100, "X-1", first_seen="2026-01-01")
    for i in range(7):
        n.bill(f"22:{40 + i}", b, "A-2002", 10 + i, category="WATER")
    n.transfer("22:47:30", b, "A-2002", 10, "X-2", first_seen="2026-01-01")
    n.transfer("23:00:00", c, "A-2003", 100, "X-3", first_seen="2026-01-01")
    n.transfer("23:45:00", c, "A-2003", 100, "X-3", first_seen="2026-01-01")      # 45 min gap
    n.transfer("23:46:00", c, "A-2003", 60000, "X-3", first_seen="2026-01-01")
    n.transfer("23:50:00", c, "A-2003", 50000, "X-3", first_seen="2026-01-01")
    n.transfer("23:55:00", c, "A-2003", 100, "X-3", first_seen="2026-01-01")
    n.transfer("23:56:00", d, "A-2004", 25000, "X-4", first_seen="2026-01-01")
    n.transfer("23:57:00", e, "A-2005", 60000, "X-5", first_seen="2026-01-01")
    n.transfer("00:12:00", d, "A-2004", 20000, "X-4", first_seen="2026-01-01")   # 16 min later: sum15 = 0
    n.transfer("00:13:00", d, "A-2004", 100, "X-4", first_seen="2026-01-01")     # sum15 20000, sum30 45000, sum60 45000: R-OS-2
    n.transfer("00:17:00", e, "A-2005", 50000, "X-5", first_seen="2026-01-01")   # sum60 = 60000, not < 60000: approve
    n.transfer("00:37:00", e, "A-2005", 100, "X-5", first_seen="2026-01-01")     # sum90 110000 > 100000: R-OS-3
    n.end("00:50")
    return n


# --------------------------------------------------------------------------------- N20
def n20():
    a, b = cust("C-2101"), cust("C-2102")
    rs = ruleset("MN-1", [
        rule("R-MN-1", 10,
             "Hold it for the analysts as a dormant reactivation when the hour on the Dhaka clock when it happened is 0, and don't check any further rules.",
             L("txn.hour", "eq", 0), "HOLD", "DORMANT_REACTIVATION", stop=True),
        rule("R-MN-2", 20,
             "Decline it as a social engineering scam when the customer first paid this payee 0 days ago, and don't check any further rules.",
             L("counterparty.first_seen_days", "eq", 0), "DECLINE", "SOCIAL_ENGINEERING_SCAM", stop=True),
        rule("R-MN-3", 30,
             "Hold it for the analysts as an account takeover when the customer's SIM was swapped 30 minutes ago or less, and don't check any further rules.",
             L("f.mins_since_sim_swap", "lte", 30), "HOLD", "ACCOUNT_TAKEOVER", stop=True),
    ])
    n = NB("N20", "Crossing midnight: Dhaka hour, calendar days, hour buckets, windows",
           ["txn.hour goes 23 -> 0", "first_seen_days counts Dhaka calendar days (23:59 vs 00:01)",
            "hold capacity buckets reset at the hour", "minutes since across midnight"],
           [("A-2101", "C-2101", 100000), ("A-2102", "C-2102", 100000)], rs, cap=1,
           tags=["rule_engine", "facts"])
    n.transfer("23:58", a, "A-2101", 100, "X-1", first_seen="2026-12-10")
    n.transfer("23:59:59", a, "A-2101", 100, "X-1", first_seen="2026-12-09")
    n.transfer("00:00:00", a, "A-2101", 100, "X-1", first_seen="2026-12-10")
    n.transfer("00:00:30", a, "A-2101", 100, "X-1", first_seen="2026-12-10")      # capacity used
    n.transfer("01:00:00", a, "A-2101", 100, "X-1", first_seen="2026-12-11")
    n.simswap("01:05:00", b)
    n.transfer("01:35:00", b, "A-2102", 100, "X-2", first_seen="2026-12-01")       # 30 min -> HOLD
    n.transfer("01:35:59", b, "A-2102", 100, "X-2", first_seen="2026-12-01")       # 30 min 59 s -> 30
    n.transfer("01:36:00", b, "A-2102", 100, "X-2", first_seen="2026-12-01")       # 31 -> no
    n.end("02:00")
    return n


# --------------------------------------------------------------------------------- N21
def n21():
    cs = {i: cust(f"C-22{i:02d}") for i in range(1, 5)}
    rs = ruleset("UD-1", [
        rule("U-1", 10,
             "If the payment comes from account \"A-2201\" and the customer's risk score is 80 or more, decline it as an account takeover, and don't check any further rules.",
             ALL(L("event.account_id", "eq", "A-2201"), L("risk_score", "gte", 80)),
             "DECLINE", "ACCOUNT_TAKEOVER", stop=True),
        rule("U-2", 20,
             "If the payment comes from account \"A-2202\" and it is not the case that the customer's risk score is 80 or more, hold it for the analysts as mule activity, and keep checking the rest.",
             ALL(L("event.account_id", "eq", "A-2202"), NOT(L("risk_score", "gte", 80))),
             "HOLD", "MULE_ACTIVITY"),
        rule("U-3", 30,
             f"If the payment comes from account \"A-2203\" and this account already made 1 or more {OUT4} in the 45 minutes before this one, decline it as card testing, and keep checking the rest.",
             ALL(L("event.account_id", "eq", "A-2203"), L("f.out_count_45m", "gte", 1)),
             "DECLINE", "CARD_TESTING"),
        rule("U-4", 40,
             "If the payment comes from account \"A-2204\" and the number of times the customer failed to log in in the 15 minutes before this event is missing or null, hold it for the analysts as an account takeover, and keep checking the rest.",
             ALL(L("event.account_id", "eq", "A-2204"), L("f.failed_logins_15m", "is_missing")),
             "HOLD", "ACCOUNT_TAKEOVER"),
        rule("U-5", 50,
             "If the payment comes from account \"A-2204\" and the customer failed to log in 1 or more times in the 20 minutes before this event, decline it as an account takeover, and keep checking the rest.",
             ALL(L("event.account_id", "eq", "A-2204"), L("f.failed_logins_20m", "gte", 1)),
             "DECLINE", "ACCOUNT_TAKEOVER"),
    ])
    n = NB("N21", "Rules that mention things the keyword table does not define",
           ["undefined fact (risk score) is missing: comparisons false, not(...) true",
            "undefined window (outgoing count over 45 minutes, failed logins over 15 minutes) is missing",
            "undefined names are never computed and never graded in facts"],
           [(f"A-22{i:02d}", f"C-22{i:02d}", 50000) for i in range(1, 5)], rs, cap=100,
           tags=["rule_engine", "facts"])
    n.transfer("22:01", cs[1], "A-2201", 100, "X-1")
    n.transfer("22:02", cs[2], "A-2202", 100, "X-1")
    n.transfer("22:03", cs[3], "A-2203", 100, "X-1")
    n.transfer("22:04", cs[3], "A-2203", 100, "X-1")
    n.login("22:05", cs[4], "D-4", False)
    n.transfer("22:06", cs[4], "A-2204", 100, "X-1")     # U-4 (missing) and U-5 both match
    n.end("22:10")
    return n


# --------------------------------------------------------------------------------- N22
def n22():
    c = cust("C-2301", home="Rangpur")
    r1 = ruleset("RU-1", [])
    r2 = ruleset("RU-2", [
        rule("R-RU-1", 10,
             f"Hold it for the analysts as card testing if this account already made 3 or more {OUT4} in the 30 minutes before this one, and keep checking the rest.",
             L("f.out_count_30m", "gte", 3), "HOLD", "CARD_TESTING"),
        rule("R-RU-2", 20,
             "Decline it as an account takeover when the customer failed to log in 2 or more times in the 60 minutes before this event, and don't check any further rules.",
             L("f.failed_logins_60m", "gte", 2), "DECLINE", "ACCOUNT_TAKEOVER", stop=True),
    ])
    r3 = ruleset("RU-3", [], default=("HOLD", "NONE"))
    r4 = ruleset("RU-4", [
        rule("R-RU-1", 10,
             "Approve it with no fraud reason when the customer's home city is \"Rangpur\", and don't check any further rules.",
             L("event.customer.home_geo", "eq", "Rangpur"), "APPROVE", "NONE", stop=True),
    ], default=("DECLINE", "NONE"))
    n = NB("N22", "Rule updates: features see the whole night, defaults change, same id new meaning",
           ["night starts with zero rules (facts {})",
            "a rule added later counts events from before it existed",
            "RULES_UPDATE with no rules and a HOLD default",
            "same rule id, completely different text and meaning after an update",
            "duplicate RULES_UPDATE replays the ACK"],
           [("A-2301", "C-2301", 100000)], r1, cap=100, tags=["rule_engine"])
    n.login("22:01", c, "D-1", False)
    n.card("22:02", c, "A-2301", 100, card="CARD-23")
    n.card("22:03", c, "A-2301", 100, card="CARD-23")
    n.bill("22:04", c, "A-2301", 100)
    n.login("22:05", c, "D-1", False)
    s7 = n.update("22:06", r2)
    n.transfer("22:07", c, "A-2301", 100, "X-1")       # multi: R-RU-1 & R-RU-2 (assumption tagged)
    n.update("22:30", r3)
    n.transfer("22:31", c, "A-2301", 100, "X-1")
    n.update("22:32", r4)
    n.transfer("22:33", c, "A-2301", 100, "X-1")
    n.end("22:40")
    n.dup(s7, after=s7 + 1)
    return n


# --------------------------------------------------------------------------------- N23 a/b
def _iso(nid, bal, cap, rule_amount):
    c = cust("C-1")
    rs = ruleset(f"ISO-{nid}", [
        rule(f"R-ISO-{rule_amount}", 10,
             f"Hold it for the analysts as mule activity when the amount is at least {rule_amount} Taka, and don't check any further rules.",
             L("event.amount", "gte", rule_amount), "HOLD", "MULE_ACTIVITY", stop=True),
        rule("R-ISO-CNT", 5,
             f"Decline it as card testing when this account already made 3 or more {OUT4} in the 10 minutes before this one, and don't check any further rules.",
             L("f.out_count_10m", "gte", 3), "DECLINE", "CARD_TESTING", stop=True),
    ])
    n = NB(nid, f"Isolation twin {nid}: same account and customer ids as its twin",
           ["two nights run at the same time with identical account ids, customer ids, payees, cards and seqs",
            "balances, holds, capacity, features and rules must never leak between them"],
           [("A-1", "C-1", bal)], rs, cap=cap, tags=["isolation"])
    for i in range(12):
        n.transfer(f"22:{i:02d}:30", c, "A-1", 1000 * (i + 1), "X-1", first_seen="2026-01-01",
                   dev="D-1")
    n.end("22:30")
    n.burst(list(range(2, 14)), seed=sum(map(ord, nid)))
    return n


def n23a():
    return _iso("N23a", 30000, 2, 5000)


def n23b():
    return _iso("N23b", 80000, 0, 9000)


NIGHTS_B = [n07, n08, n09, n10, n11, n12, n13, n14, n15, n16, n17, n18, n19, n20, n21, n22,
            n23a, n23b]
