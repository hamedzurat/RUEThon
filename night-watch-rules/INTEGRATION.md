# Connecting the main server

The rule engine is stateless. The main server keeps the nights, balances and history.

| Rule engine does | Main server does |
|---|---|
| English rules to exact rules | `/health`, `/decide`, validation |
| Every feature and built-in fact | Event order, duplicates, gap timeout |
| Matching, priority, stop | Frozen and funds checks, hold capacity |
| Decision, reasons, facts, explanation | Balances, freezes, analyst verdicts |

## Use

Copy `src/client.ts` and `src/types.ts` into the main server.

```ts
const engine = new RuleEngineClient("http://127.0.0.1:4000");

// SESSION_START and RULES_UPDATE: start this when the event ARRIVES, apply it at its seq's turn
const compiled = await engine.compile(event.config?.rules ?? event.rules);
if (compiled) night.rules = compiled;                       // answer the plain ACK
else {                                                      // answer 422 COMPILATION_FAILED
  if (event.type === "SESSION_START")
    night.rules = { version: "", default: event.config.rules.default, rules: [] };
  // RULES_UPDATE: keep the previous night.rules
}

// Money-out event, after the frozen check and the funds check
const r = await engine.evaluate(night.rules, event, night.history, balance);
let { decision, reason_codes } = r;
if (decision === "HOLD" && capacityUsedThisHour >= capacity) {
  decision = "APPROVE";
  reason_codes = ["HOLD_CAPACITY_EXCEEDED"];                // matched_rules stays the same
}
const actions = r.freeze ? [{ type: "FREEZE", account_id: event.account_id }] : [];
// then change the balance, and answer with r.matched_rules, r.facts, balance_after, r.explanation
```

## Easy to get wrong

- **History holds every processed event of the night**, exactly as received: logins, SIM swaps, verdicts, money in, and payments that were **declined**, also by the frozen or funds check. Push each event after it is processed.
- Leave out duplicates, invalid events and events that were given up.
- Process one event of a night at a time. `evaluate` is awaited, so without a queue per night two payments could read the same balance.
- `balance` is the available balance **before** this event.
- Never call `evaluate` for other event types. Money in is always APPROVE.
- `confirmed_fraud` is worked out from the verdicts in the history. Nothing extra to send.
- Run both services on the same machine and keep the engine private. If it must be public, set `ENGINE_TOKEN`.

## API

**POST /compile** `{ "ruleset": { version, default, rules } }`
- 200 `{ "compiled": {...} }`. Store it with the night and send it back unchanged.
- 422 `{ "error": "COMPILATION_FAILED", "failed": [{ "id", "why" }] }`

**POST /evaluate** `{ "compiled", "event", "history", "context": { "balance": 80000 } }`
- 200 `{ decision, reason_codes, matched_rules, freeze, facts, explanation }`
- 400 `{ "error": "NOT_A_MONEY_OUT_EVENT" }` or `{ "error": "BAD_REQUEST", "detail" }`

**GET /health** `{ "status": "ok", "models": 3 }`. `models: 0` means no API key is set.
