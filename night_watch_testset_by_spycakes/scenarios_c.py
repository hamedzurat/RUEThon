"""
Seeded random stress nights. Every rule in the pool has stop = true, so at most one rule can
match an event: the multi-match assumption is never needed here. Each night mixes every event
type, INTERNAL transfers, verdicts on random earlier events, rule updates, out-of-order blocks,
bursts, drops with late copies, duplicates and payload mismatches.
"""
import random

from builder import ALL, ANY, L, NB, NOT, cust, rule, ruleset

OUT4 = "outgoing payments (transfers, MFS cash-outs, card payments or bill payments)"

POOL = [
    ("S-ATO", "Decline it as an account takeover and freeze the account when the customer's SIM was swapped 30 minutes ago or less and the payee has never been paid by this customer before. Don't check any further rules.",
     ALL(L("f.mins_since_sim_swap", "lte", 30), L("counterparty.is_new", "eq", True)), "DECLINE", "ACCOUNT_TAKEOVER", True),
    ("S-CARD", "Hold it for the analysts as card testing when the number of earlier card payments on this same card in the 10 minutes before this one is 2 or more, and don't check any further rules.",
     L("f.card_count_10m", "gte", 2), "HOLD", "CARD_TESTING", False),
    ("S-MULE", "Decline it as mule activity when the number of different accounts that sent transfers to this same payee in the 15 minutes before this one, counting this transfer, is 2 or more, and don't check any further rules.",
     L("f.senders_15m", "gte", 2), "DECLINE", "MULE_ACTIVITY", False),
    ("S-MEMO", "Hold it for the analysts as a social engineering scam when the memo contains any of these, ignoring case: \"urgent\", \"প্রাইজ\", \"otp\", and don't check any further rules.",
     L("event.memo", "contains_any", ["urgent", "প্রাইজ", "otp"]), "HOLD", "SOCIAL_ENGINEERING_SCAM", False),
    ("S-DRAIN", "Decline it as mule activity when the amount is more than 50000 Taka and the account's available balance just before this payment is less than 100000 Taka, and don't check any further rules.",
     ALL(L("event.amount", "gt", 50000), L("account.balance", "lt", 100000)), "DECLINE", "MULE_ACTIVITY", False),
    ("S-FAIL", "Hold it for the analysts as an account takeover when the customer failed to log in 2 or more times in the 30 minutes before this event, and don't check any further rules.",
     L("f.failed_logins_30m", "gte", 2), "HOLD", "ACCOUNT_TAKEOVER", False),
    ("S-SUM", f"Hold it for the analysts as mule activity when the total amount of this account's {OUT4} in the 60 minutes before this one is more than 60000 Taka, and don't check any further rules.",
     L("f.out_sum_60m", "gt", 60000), "HOLD", "MULE_ACTIVITY", False),
    ("S-CONF", "Decline it as a social engineering scam and freeze the account when the payee has been confirmed as a fraudster by the bank's analysts, and don't check any further rules.",
     L("counterparty.confirmed_fraud", "eq", True), "DECLINE", "SOCIAL_ENGINEERING_SCAM", True),
    ("S-VIP", "Approve it with no fraud reason when the customer's segment is one of these: \"BUSINESS\", \"EXPAT_FAMILY\" and the amount is less than 2000 Taka, and don't check any further rules.",
     ALL(L("event.customer.segment", "in", ["BUSINESS", "EXPAT_FAMILY"]), L("event.amount", "lt", 2000)), "APPROVE", "NONE", False),
    ("S-DORM", "Hold it for the analysts as a dormant reactivation when the customer was last active 180 or more days ago and the customer's most recent password reset was 120 minutes ago or less, and don't check any further rules.",
     ALL(L("event.customer.last_active_days", "gte", 180), L("f.mins_since_reset", "lte", 120)), "HOLD", "DORMANT_REACTIVATION", False),
    ("S-AGENT", "Hold it for the analysts as mule activity when the number of different MFS agents that paid out MFS cash-outs from this account in the 90 minutes before this one, counting this one if it is an MFS cash-out, is 2 or more, and don't check any further rules.",
     L("f.agents_90m", "gte", 2), "HOLD", "MULE_ACTIVITY", False),
    ("S-ONLINE", "Decline it as card testing when this is an online card payment and the merchant's country is none of these: \"BD\", \"IN\", and don't check any further rules.",
     ALL(L("event.entry_mode", "eq", "ONLINE"), L("event.merchant.country", "not_in", ["BD", "IN"])), "DECLINE", "CARD_TESTING", False),
    ("S-BEN", "Hold it for the analysts as a social engineering scam when the customer added this payee as a beneficiary 15 minutes ago or less, and don't check any further rules.",
     L("counterparty.mins_since_beneficiary_add", "lte", 15), "HOLD", "SOCIAL_ENGINEERING_SCAM", False),
    ("S-DEV", "Hold it for the analysts as an account takeover when the customer's most recent device change was 10 minutes ago or less, and don't check any further rules.",
     L("f.mins_since_device_change", "lte", 10), "HOLD", "ACCOUNT_TAKEOVER", False),
    ("S-SHARED", "Decline it as mule activity when the number of different customers who logged in or made transfers on this same device in the 60 minutes before this one, not counting this one, is 2 or more, and don't check any further rules.",
     L("f.dev_people_60m", "gte", 2), "DECLINE", "MULE_ACTIVITY", False),
    ("S-NIGHT", "Hold it for the analysts as card testing when the hour on the Dhaka clock when it happened is one of these: 0, 1 and the amount is 300 percent or more of the customer's average monthly outgoing amount, and don't check any further rules.",
     ALL(L("txn.hour", "in", [0, 1]), L("txn.amount_pct_of_monthly_avg", "gte", 300)), "HOLD", "CARD_TESTING", False),
    ("S-HOMEAWAY", "Hold it for the analysts as an account takeover when it was not made from the customer's home city and it is not the case that the payee has been paid by this customer before, and don't check any further rules.",
     ALL(L("txn.geo_is_home", "eq", False), NOT(L("counterparty.is_new", "eq", False))), "HOLD", "ACCOUNT_TAKEOVER", False),
    ("S-LASTMEMO", "Decline it as a social engineering scam when the memo of this account's previous transfer or MFS cash-out is one of these: \"loan\", \"ঋণ\", and don't check any further rules.",
     L("f.last_out_memo", "in", ["loan", "ঋণ"]), "DECLINE", "SOCIAL_ENGINEERING_SCAM", False),
]

MEMOS = [None, "rent", "URGENT pay now", "আপনি প্রাইজ জিতেছেন", "school fee", "loan", "ঋণ",
         "your OTP 5521", "", "invest bonus", "Eid gift", "bazar"]
CITIES = ["Dhaka", "Chattogram", "Rajshahi", "Khulna", "Sylhet", "Barishal"]
SEGS = ["STUDENT", "SALARIED", "BUSINESS", "ELDERLY", "EXPAT_FAMILY", "GENERAL"]
AGES = ["18-25", "26-35", "36-45", "46-59", "60+"]


def _ruleset(rnd, version, default=("APPROVE", "NONE")):
    picks = rnd.sample(POOL, rnd.randint(7, 11))
    rules = []
    for i, (rid, text, when, dec, reason, freeze) in enumerate(picks):
        prio = rnd.choice([5, 10, 10, 20, 30, 40, 50, 60])          # ties on purpose
        enabled = rnd.random() > 0.15
        rules.append(rule(rid, prio, text, when, dec, reason, freeze=freeze, stop=True,
                          enabled=enabled))
    return ruleset(version, rules, default=default)


def stress(nid, seed, n_events=160, default=("APPROVE", "NONE")):
    rnd = random.Random(seed)
    k = rnd.randint(4, 6)
    custs, accts = [], []
    for i in range(k):
        c = cust(f"C-{nid}-{i}", segment=rnd.choice(SEGS), age=rnd.choice(AGES),
                 acct_age=rnd.choice([12, 400, 2000]), last_active=rnd.choice([0, 1, 5, 200, 900]),
                 avg=rnd.choice([0, 5000, 20000, 60000]), home=rnd.choice(CITIES))
        custs.append(c)
        accts.append((f"A-{nid}-{i}", c["id"], rnd.choice([0, 5000, 40000, 150000, 600000])))
    r1 = _ruleset(rnd, f"{nid}-R1", default)
    n = NB(nid, f"Random stress night (seed {seed})",
           ["seeded random mix of every event type with stop-only rules (no multi-match)",
            "bursts, out-of-order blocks, drops + late copies, duplicates and mismatches",
            "two RULES_UPDATEs mid-night"],
           accts, r1, cap=rnd.randint(1, 6), tags=["stress"])
    t = 22 * 3600
    money_out = []
    weights = [("TRANSFER", 30), ("CARD_TXN", 15), ("MFS_CASHOUT", 10), ("BILL_PAY", 7),
               ("LOGIN", 12), ("SALARY_CREDIT", 3), ("REMITTANCE_IN", 3), ("SIM_SWAP", 2),
               ("DEVICE_CHANGE", 2), ("PASSWORD_RESET", 2), ("BENEFICIARY_ADD", 3),
               ("ANALYST_VERDICT", 8)]
    kinds = [w[0] for w in weights]
    wts = [w[1] for w in weights]
    upd_at = {int(n_events * 0.4), int(n_events * 0.75)}
    for j in range(n_events):
        t += rnd.randint(4, 75)
        hh = f"{(t // 3600) % 24:02d}:{(t % 3600) // 60:02d}:{t % 60:02d}"
        if j in upd_at:
            n.update(hh, _ruleset(rnd, f"{nid}-R{len(upd_at) + j}", default))
            continue
        i = rnd.randrange(k)
        c, a = custs[i], accts[i][0]
        kind = rnd.choices(kinds, wts)[0]
        dev = rnd.choice([f"D-{nid}-{i}", f"D-{nid}-{i}b", "D-SHARED"])
        geo = c["home_geo"] if rnd.random() < 0.6 else rnd.choice(CITIES)
        amt = rnd.choice([rnd.randint(1, 120), rnd.randint(500, 5000), rnd.randint(5000, 40000),
                          rnd.randint(40000, 120000)])
        memo = rnd.choice(MEMOS + ["__absent__"] * 3)
        memo_kw = {} if memo == "__absent__" else {"memo": memo}
        if kind == "TRANSFER":
            if rnd.random() < 0.2 and k > 1:
                other = accts[(i + rnd.randint(1, k - 1)) % k][0]
                s = n.transfer(hh, c, a, amt, other, rail="INTERNAL", dev=dev, geo=geo,
                               first_seen=rnd.choice([None, "2026-05-05"]), **memo_kw)
            else:
                s = n.transfer(hh, c, a, amt, f"X-{nid}-{rnd.randint(1, 6)}",
                               first_seen=rnd.choice([None, None, "2026-12-10", "2026-12-09", "2025-01-01"]),
                               rail=rnd.choice(["NPSB", "BEFTN", "RTGS"]), dev=dev, geo=geo, **memo_kw)
            money_out.append(s)
        elif kind == "CARD_TXN":
            money_out.append(n.card(hh, c, a, amt, card=f"CARD-{nid}-{i}-{rnd.randint(1, 2)}",
                                    merchant=(f"M-{rnd.randint(1, 9)}", rnd.choice(["GROCERY", "GAMES", "TRAVEL"]),
                                              rnd.choice(["BD", "BD", "IN", "US", "SG"])),
                                    mode=rnd.choice(["POS", "ONLINE"])))
        elif kind == "MFS_CASHOUT":
            money_out.append(n.mfs(hh, c, a, amt, agent=f"AG-{rnd.randint(1, 4)}", geo=geo, **memo_kw))
        elif kind == "BILL_PAY":
            money_out.append(n.bill(hh, c, a, amt, category=rnd.choice(["ELECTRICITY", "GAS", "WATER"])))
        elif kind == "LOGIN":
            n.login(hh, c, dev, rnd.random() < 0.5, geo=geo)
        elif kind == "SALARY_CREDIT":
            n.salary(hh, c, a, rnd.randint(10000, 90000))
        elif kind == "REMITTANCE_IN":
            n.remit(hh, c, a, rnd.randint(5000, 200000), country=rnd.choice(["AE", "MY", "IT", "SA"]))
        elif kind == "SIM_SWAP":
            n.simswap(hh, c)
        elif kind == "DEVICE_CHANGE":
            n.devchange(hh, c, dev, f"D-{nid}-{i}-new{rnd.randint(1, 3)}")
        elif kind == "PASSWORD_RESET":
            n.reset(hh, c, dev, rnd.choice(["SMS_OTP", "CALL_CENTER", "EMAIL_LINK"]))
        elif kind == "BENEFICIARY_ADD":
            n.benadd(hh, c, f"X-{nid}-{rnd.randint(1, 6)}", name="Saved Payee")
        else:
            ref = rnd.choice(money_out[-12:]) if money_out and rnd.random() < 0.85 \
                else rnd.randint(1, n.seq)
            n.verdict(hh, ref, rnd.choice(["FRAUD", "LEGIT"]))
    t += 60
    n.end(f"{(t // 3600) % 24:02d}:{(t % 3600) // 60:02d}:{t % 60:02d}")

    # ---------------------------------------------------------------- delivery chaos
    last = n.seq
    s = 2
    blocked = set()
    while s < last - 2:
        r = rnd.random()
        if r < 0.10:                                     # burst
            size = rnd.randint(8, 20)
            seqs = list(range(s, min(s + size, last)))
            n.burst(seqs, seed=rnd.randint(0, 10 ** 6))
            blocked.update(seqs)
            s += len(seqs)
        elif r < 0.25:                                   # out-of-order block
            size = rnd.randint(2, 5)
            seqs = list(range(s, min(s + size, last)))
            order = list(reversed(seqs)) if rnd.random() < 0.5 else rnd.sample(seqs, len(seqs))
            n.ooo(*order, stagger=rnd.randint(10, 90))
            blocked.update(seqs)
            s += len(seqs)
        else:
            s += 1
    dropped = []
    for s in range(3, last - 3):
        if rnd.random() < 0.035 and all(abs(s - d) > 2 for d in dropped):
            dropped.append(s)
    for d in dropped:
        n.drop(d)
        if rnd.random() < 0.6:
            n.late(d, after=d + 2)
    for _ in range(rnd.randint(4, 9)):
        s = rnd.randint(2, last - 3)
        if s in dropped:
            continue
        after = s + rnd.randint(0, 3)
        if after in dropped or after > last:
            after = s
        n.dup(s, after=after)
    for _ in range(2):
        s = rnd.choice([x for x in money_out if x not in dropped and x < last - 3])
        n.mismatch(s, lambda e: e.update(amount=e["amount"] + 1), after=s + 2 if s + 2 not in dropped else s,
                   note="duplicate seq with amount + 1")
    return n


def n30():
    return stress("N30", 3001)


def n31():
    return stress("N31", 3102, n_events=200)


def n32():
    return stress("N32", 3203, n_events=180, default=("HOLD", "NONE"))


def n33():
    return stress("N33", 3304, n_events=220)


def n34():
    return stress("N34", 3405, n_events=150)


NIGHTS_C = [n30, n31, n32, n33, n34]
