# Night Watch test set

A black-box test set for the Night Watch API (`GET /health`, `POST /decide`). It was built only from the Problem Statement, the Rule Language and the official Night 0 file. Every expected answer comes from a reference engine (`oracle.py`) that was written from the spec and reproduces the official Night 0 answers exactly.

- 30 nights and 1,582 deliveries.
- All 57 keyword-table facts and features are read by at least one rule.
- All 8 error codes are tested.
- There are 8 deliberate-bug variants, and the test set catches every one of them.

Python 3.8+ and the standard library are all you need. There is nothing to install.

## Run it against your service

```
python run_tests.py --url http://localhost:8000
python run_tests.py --url https://your-deployment.example.com
python run_tests.py --url http://localhost:8000 --nights N04,N05,N07 -v      # some nights, every delivery printed
python run_tests.py --url http://localhost:8000 --only validation,idempotency # only deliveries with these tags
```

- **Health check first.** The runner polls `GET /health` for up to 90 s (`--health-wait`) before starting, which allows for cold starts.
- **Session suffix.** Every `session_id` gets a per-run suffix such as `T-N05-r3fa2c`, so you can re-run against the same deployment as often as you like. Use `--no-suffix` to send the ids exactly as they appear in the files.
- **Parallel nights.** Nights run 8 at a time by default (`--parallel`). That is a session-isolation test in its own right: N23a and N23b use the same account and customer ids with different rules and amounts.
- **Exit code.** The runner exits 0 only if every graded delivery passes. The full report goes to `report.json` (`--report`).
- **Run time.** A full run takes about a minute. Most of that is deliberate: a request after a dropped seq has to wait out the 1.5 s gap timeout, and each late copy waits 4.5 s.

## How to read the result

```
PASS N04     18/18   Out-of-order waves where order changes the answer
FAIL N05     19/23   Lost events, gap timeout, late copies (STALE_SEQ)
       #3    late     seq=3 LOGIN               status: expected HTTP 409, got 200 {"decision": "ACK", ...
             note: late copy of a dropped event: its slot was given up
```

**Fix the first failure of each night first.** A night is stateful, so one wrong answer changes balances, hold capacity and feature windows for the rest of the night. Later failures in the same night are often just echoes of the first one. `report.json` stores `first_divergence` for each night, plus the full expected and actual body of every failure.

The runner then prints totals per tag, per wave, and per failing field (`status`, `error`, `decision`, `reason_codes`, `matched_rules`, `actions`, `balance_after`, `facts`), with latency percentiles at the end.

### What is graded

These are the same fields the official Night 0 answers carry:

| Response | What must match |
|---|---|
| Non-200 | The HTTP status and `body.error`. |
| 200 | `decision`, `reason_codes`, `matched_rules` and `actions`, exactly and in order.<br>`balance_after` wherever the expected answer has one.<br>Every expected fact, with strict JSON types: `true` is not `1`, and `null` must be present as `null`. |
| Any | A request that takes longer than 8 s counts as failed. |

These produce warnings only, not failures:

- extra facts beyond the expected ones;
- a money event with no `explanation`.

The explanation's wording is never graded.

## Is the test set itself right?

```
python mock_server.py --port 8099           # reference service built on the oracle
python run_tests.py --url http://127.0.0.1:8099
python mutation_check.py                    # 8 deliberately broken services, all must FAIL
```

The mock compiles rules by looking up their exact English text in `compiler_cases.json`, so it only knows this test set's rules. It is a harness self-test, not a solution. Last run against the mock: 1577/1577 graded, plus 5/5 multi-match deliveries.

Each mutant introduces one bug. The table shows how many graded deliveries each bug breaks:

| Mutant | Bug | Graded deliveries failed |
|---|---|---|
| `noorder` | processes events in arrival order | 545 |
| `boolnum` | echoes boolean facts as 0/1 | 305 |
| `nocap` | ignores the hourly hold capacity | 306 |
| `notie` | breaks priority ties the wrong way | 223 |
| `nodup` | re-processes duplicates | 189 |
| `nofreeze` | never freezes accounts | 139 |
| `nostale` | processes late copies instead of answering STALE_SEQ | 80 |
| `nomismatch` | replays a stored answer for a different payload | 14 |

## The nights

| Night | Focus |
|---|---|
| N00 | The official Night 0, answers unchanged. |
| N01 | Ledger basics, amounts up to 4,000,000,000, percentages when the monthly average is 0. |
| N02 | Account takeover:<ul><li>SIM swap, freeze, and every later money-out from that account declined;</li><li>money in is still credited to a frozen account;</li><li>INSUFFICIENT_FUNDS comes before rules, so no freeze then;</li><li>a declined payment still counts in `f.out_count_10m`;</li><li>a reworded update compiles to the same rule;</li><li>a disabled rule is skipped and its facts are not echoed.</li></ul> |
| N03 | Validation: every 400 code, with exactly one problem per event (~74 variants: types, enums, booleans as numbers, bad timestamps, missing nested fields, unknown accounts including the INTERNAL payee).<br>A seq whose only copy was invalid is later given up and answers STALE_SEQ.<br>Events for unknown sessions. |
| N04 | Out-of-order waves where the order changes the answer: logins before a transfer, a rules update in the middle of a wave, balances. |
| N05 | Dropped events, the gap timeout, and late copies (409 STALE_SEQ). A dropped RULES_UPDATE never applies. A verdict pointing at a dropped seq. |
| N06 | Idempotency:<ul><li>duplicates sent immediately, later, and inside waves, including SESSION_START, RULES_UPDATE and SESSION_END;</li><li>4 kinds of PAYLOAD_MISMATCH.</li></ul> |
| N07 | Rush bursts of 25–30 concurrent requests on the same accounts with capacity 3. |
| N08, N09 | Hold capacity by Dhaka-clock hour of `ts`, a HOLD default rule, and capacity 0. |
| N10 | Analyst verdicts:<ul><li>FRAUD releases and LEGIT captures a hold; an INTERNAL LEGIT credits the receiver;</li><li>repeated verdicts and verdicts on non-held events;</li><li>a verdict on a future seq;</li><li>a FRAUD verdict on a declined transfer still marks its payee as a fraudster.</li></ul> |
| N11 | Rule order: priority, code-point id ties (`R-10` < `R-9`, `R-B` < `R-a`), negative priority, stop, disabled rules. |
| N12 | Every operator and strict JSON types: empty `in` and `not_in` lists, empty `all` and `any`, a string compared with a number, `true` compared with `"true"`, `contains_any` with NFC normalisation and case folding, `neq` and `not_in` on missing values. |
| N13–N19 | Feature families: card testing, mules, MFS, social engineering, dormant accounts, logins and devices, outgoing sums and counts. All are tested at exact window edges (W minutes is inside the window, W minutes + 1 s is not), with `mins_since_*` rounded down, and for whether the current event is included. |
| N20 | Crossing midnight: Dhaka hour, calendar days, hour buckets. |
| N21 | Undefined keywords: a name outside the keyword table counts as missing and is never echoed. |
| N22 | Rule updates: features see the whole night's history, the default changes, and the same id is given a new meaning. |
| N23a, N23b | Isolation twins with the same ids, run concurrently. |
| N30–N34 | Seeded random stress nights with 156–229 deliveries each: drops, late copies, duplicates, mismatches, out-of-order waves, bursts and rule rotations. |

Two more files help:

- `coverage.txt` lists which rule reads which keyword.
- `compiler_cases.json` holds all 133 rule texts with one correct compiled tree each. They are useful as unit tests for your English-to-rule compiler. Any tree with the same meaning is equally correct; the nights grade the effect, not the tree.

## Assumptions (where the spec is silent)

- **Several non-stop rules match.** The most severe decision wins (DECLINE > HOLD > APPROVE). `reason_codes` are the matched rules' reasons in rule order, deduplicated, with NONE dropped unless it is the only one. These 5 deliveries are tagged `assumption:multi_match` and scored separately. They never count against the graded total.
- **The gap clock.** A missing seq is given up `gap_timeout_ms` after the earliest waiting later seq arrived. The tests only rely on the answer being STALE_SEQ for a copy that arrives 4.5 s after its slot was given up, which is what the spec guarantees.
- **Duplicates are byte-identical** and must get the first answer exactly. A copy that differs in any field is a PAYLOAD_MISMATCH.

## Rebuilding

```
python build_all.py          # regenerates nights/*.json, compiler_cases.json, coverage.txt
python inspect_night.py N05  # compact view of one night's deliveries and expected answers
```

The scenarios are in `scenarios_a.py` (N01–N06), `scenarios_b.py` (N07–N23b) and `scenarios_c.py` (stress nights). The night-building helpers are in `builder.py`, and `oracle.py` is the reference engine. `build_all.py` also checks the oracle against the official Night 0 on every build.
