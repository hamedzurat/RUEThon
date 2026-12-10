"""Print a night's deliveries and expected answers compactly:  python inspect_night.py N05 [N07 ...]"""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))


def short(ev):
    t = ev.get("type", "?")
    bits = [t]
    for k in ("account_id", "amount", "rail", "card_id", "agent_id", "geo", "device_id",
              "success", "method", "ref_seq", "verdict", "new_device_id"):
        if k in ev:
            bits.append(f"{k}={ev[k]}")
    if "counterparty" in ev and isinstance(ev["counterparty"], dict):
        cp = ev["counterparty"]
        bits.append(f"cp={cp.get('account_id')}/{cp.get('first_seen')}")
    if "memo" in ev:
        bits.append(f"memo={ev['memo']!r}")
    if t in ("RULES_UPDATE",):
        bits.append(ev["rules"]["version"])
    return " ".join(str(b) for b in bits)


def main():
    for nid in sys.argv[1:]:
        n = json.load(open(os.path.join(HERE, "nights", f"{nid}.json"), encoding="utf-8"))
        print(f"===== {n['night']}  {n['title']}  dropped={n['dropped_seqs']}")
        for d in n["deliveries"]:
            ev = d.get("event") or {}
            b = d["body"]
            head = f"{d['wave'][:5]:5s} b{d.get('block', '-')!s:2s} seq={ev.get('seq', '?')!s:3s} {d['ts'] if 'ts' in d else ev.get('ts', '')[11:19]} "
            if "error" in b:
                print(head + f"-> {d['status']} {b['error']}  {d.get('note', '')}")
                continue
            res = f"-> {b['decision']} {','.join(b['reason_codes'])} {b['matched_rules']}"
            if b.get("actions"):
                res += " FREEZE"
            if "balance_after" in b:
                res += f" bal={b['balance_after']}"
            print(head + short(ev)[:95])
            if b["decision"] != "ACK" or True:
                facts = b.get("facts")
                print("        " + res + (f"  facts={json.dumps(facts, ensure_ascii=False)}" if facts else ""))


if __name__ == "__main__":
    main()
