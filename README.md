# RUEThon — Night Watch

A stateful fraud-rule engine for the **Byte City AI Hackathon (RUET CSE Fest 2K27), Mission 01 "Night Watch"**.

The service receives a night's stream of banking events (logins, SIM swaps, transfers, cash-outs, card payments, analyst verdicts and so on) and decides each money movement as `APPROVE`, `HOLD` or `DECLINE`. It compiles the bank's English rules into a condition tree, computes the facts those rules need from the event history, and keeps balances, holds and frozen accounts consistent even when events arrive late, twice or out of order.

It runs on Cloudflare Workers, with one Durable Object per night (`session_id`) acting as a single-threaded sequencer backed by its own SQLite database.

<p align="center">
  <a href="docs/images/pipeline-full-light.svg"><img alt="Full Night Watch pipeline: money event decision steps, request flow, and out-of-order delivery" src="docs/images/pipeline-full.png" width="100%"></a>
  <br>
  <sub>The whole pipeline at a glance. Click any diagram to open the full-size vector version. Each part is broken out below.</sub>
</p>

---

## Contents

- [API](#api)
- [How it works](#how-it-works)
  - [Request flow and decision pipeline](#request-flow-and-decision-pipeline)
  - [Out-of-order delivery](#out-of-order-delivery)
  - [Rules and facts](#rules-and-facts)
- [Tech stack](#tech-stack)
- [Project structure](#project-structure)
- [Setup](#setup)
- [License](#license)
- [AI disclosure](#ai-disclosure)

---

## API

| Method | Path            | Purpose                                                                 |
| ------ | --------------- | ----------------------------------------------------------------------- |
| `GET`  | `/health`       | Liveness check. Returns `{ "status": "ok", "timestamp": "<ISO-8601>" }`. |
| `POST` | `/decide`       | Process one Night Watch event and return the decision synchronously.    |
| `GET`  | `/openapi.json` | OpenAPI document generated from the route schemas.                      |
| `GET`  | `/docs`         | Interactive API reference (Scalar), served as a static asset.           |

A money-out event returns a body like this (example values):

```json
{
  "decision": "DECLINE",
  "reason_codes": ["ACCOUNT_TAKEOVER"],
  "matched_rules": ["R-ATO-02"],
  "actions": [{ "type": "FREEZE", "account_id": "A-1001" }],
  "balance_after": 42000,
  "facts": { "f.mins_since_sim_swap": 12, "counterparty.is_new": true },
  "explanation": "DECLINE by R-ATO-02 (ACCOUNT_TAKEOVER); facts: ..."
}
```

Control events (`SESSION_START`, `RULES_UPDATE`, `LOGIN`, `SIM_SWAP`, `ANALYST_VERDICT`, ...) return `ACK`.

| Status | When                                                                                       |
| ------ | ------------------------------------------------------------------------------------------ |
| `200`  | Event processed, or a duplicate of an already-answered event (the stored answer is replayed). |
| `400`  | `MALFORMED_JSON`, `MISSING_FIELD`, `INVALID_FIELD`, `UNKNOWN_TYPE`, `UNKNOWN_SESSION`, `UNKNOWN_ACCOUNT`. No state change. |
| `409`  | `PAYLOAD_MISMATCH` (same `seq`, different body) or `STALE_SEQ` (a `seq` that was already skipped). |
| `422`  | `COMPILATION_FAILED` when a ruleset in `SESSION_START` or `RULES_UPDATE` cannot be compiled. |

---

## How it works

### Request flow and decision pipeline

<table>
  <tr>
    <th width="50%">Request flow: Worker → NightSession DO → SQLite</th>
    <th width="50%">Decision steps 1–7 for every new money event</th>
  </tr>
  <tr>
    <td valign="top">
      <a href="docs/images/request-flow-light.svg"><img alt="Request flow from the Worker into the NightSession Durable Object and SQLite" src="docs/images/request-flow.png" width="100%"></a>
    </td>
    <td valign="top">
      <a href="docs/images/money-pipeline-light.svg"><img alt="Seven-step money event decision pipeline" src="docs/images/money-pipeline.png" width="100%"></a>
    </td>
  </tr>
</table>

**Request flow** (`src/routes/decide.ts`, `src/durable-objects/`)

1. The Worker parses the body and validates the envelope. Bad JSON or a bad envelope gets a `400` straight away.
2. It builds a canonical-JSON fingerprint of the payload (key order does not matter) and routes the raw text to the `NightSession` Durable Object for that `session_id`. Every night is an isolated actor, so two nights can reuse the same account IDs without touching each other.
3. Inside the DO, the event is checked against the session (unknown session, field validation, unknown account). Failures return `400` and leave the `seq` free.
4. A `seq` that has been answered or is in flight replays the exact stored answer. The same `seq` with a different payload is `409 PAYLOAD_MISMATCH`, and a `seq` below `nextSeq` is `409 STALE_SEQ`.
5. New events are buffered. Rulesets start compiling right away (`compileWithTimeout`, 5.5 s limit). If the event is ahead of `nextSeq`, the HTTP request is held open until the gap fills or `gap_timeout_ms` (default 1500 ms) expires.
6. Events are then processed strictly in order by `processEvent`, which is fully synchronous. Each result is committed in one SQLite `transactionSync` (meta, accounts, holds, history, stored responses) before `nextSeq` advances and the waiting request is answered.

**Money event pipeline** (`src/engine/pipeline.ts`)

1. `SALARY_CREDIT` / `REMITTANCE_IN` are credited, even into a frozen account, and approved without running rules.
2. A frozen account declines with `ACCOUNT_FROZEN`.
3. A balance below the amount declines with `INSUFFICIENT_FUNDS`.
4. Facts and features for the enabled rules are computed from history, then the compiled condition tree is evaluated in priority order (ties broken by code-point rule ID, `stop` respected).
5. A `HOLD` in a Dhaka clock hour that has used up `hold_capacity_per_hour` becomes `APPROVE` with `HOLD_CAPACITY_EXCEEDED`, keeping `matched_rules`.
6. A `DECLINE` from a freezing rule freezes the account permanently and adds a `FREEZE` action.
7. The balance change is applied (approve, open a hold, or credit the receiver of an `INTERNAL` transfer), history is logged, and the response carries `balance_after`, `facts` and an `explanation`.

`ANALYST_VERDICT` events settle open holds: `FRAUD` returns the money to the sender and marks the payee as confirmed fraud; otherwise the hold is captured and credited to the internal receiver.

### Out-of-order delivery

<p align="center">
  <a href="docs/images/out-of-order-light.svg"><img alt="Sequence diagram of the Night 0 out-of-order wave [4, 3] and the dropped-event case" src="docs/images/out-of-order.png" width="100%"></a>
</p>

This is the Night 0 wave `[4, 3]`. With `nextSeq = 3`, event 4 arrives first and waits in `pending[4]`.

- **Event 3 arrives within 1500 ms:** 3 is committed, then 4, and both requests get their answers in order.
- **Event 3 is dropped:** the timer fires, `seq` 3 is skipped and 4 is processed. If 3 turns up later it gets `409 STALE_SEQ` and changes nothing.

### Rules and facts

The condition tree supports `all`, `any`, `not` and leaf comparisons using `eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `in`, `not_in`, `contains_any` and `is_missing`. A missing fact makes a leaf false. Text matching for `contains_any` is Unicode NFC-normalised and case-insensitive, so Bangla and Latin memo text both work.

Facts come from two places (`src/domain/keywords.ts`, `src/engine/features.ts`):

- **8 built-in facts** such as `account.balance`, `txn.hour`, `counterparty.is_new` and `counterparty.confirmed_fraud`.
- **49 windowed features** such as `f.mins_since_sim_swap`, `f.failed_logins_45m`, `f.out_sum_60m` and `f.dev_people_60m`, computed over the session's event history on Dhaka time.

Rule compilation sits behind a `RuleCompiler` interface (`src/compiler/index.ts`). The compiler that ships today is deterministic. It maps the known Night 0 rule texts to their exact trees, passes through pre-compiled rules, and turns unrecognised text into a harmless no-match rule so the service never goes down over a rule it cannot read. Replacing `activeRuleCompiler` is the only change needed to plug in a model-backed compiler, optionally cached in D1 by rule text.

---

## Tech stack

| Layer            | Choice                                                                                             |
| ---------------- | -------------------------------------------------------------------------------------------------- |
| Runtime          | [Cloudflare Workers](https://developers.cloudflare.com/workers/) (`nodejs_compat`)                   |
| Per-night state  | [Durable Objects](https://developers.cloudflare.com/durable-objects/) with embedded SQLite storage   |
| Shared database  | [Cloudflare D1](https://developers.cloudflare.com/d1/) (bound as `DB`, reserved for a compile cache) |
| HTTP framework   | [Hono](https://hono.dev/)                                                                          |
| Validation       | [Valibot](https://valibot.dev/) + `@hono/valibot-validator`                                         |
| API docs         | `hono-openapi` → `/openapi.json`, rendered by [Scalar](https://scalar.com/) at `/docs`              |
| ORM / migrations | [Drizzle ORM](https://orm.drizzle.team/) + drizzle-kit (D1 and Durable Object SQLite configs)       |
| Language         | TypeScript (strict)                                                                                |
| Testing          | [Vitest](https://vitest.dev/) with `@cloudflare/vitest-pool-workers` (tests run inside `workerd`)   |
| Lint / format    | [Biome](https://biomejs.dev/)                                                                      |
| Package manager  | [Bun](https://bun.sh/)                                                                             |
| Tooling          | Wrangler 4                                                                                         |

---

## Project structure

```text
RUEThon/
├── src/
│   ├── index.ts                  # Worker entry; exports the app and the NightSession DO
│   ├── app.ts                    # Hono app, routes and /openapi.json
│   ├── routes/
│   │   ├── health.ts             # GET /health
│   │   └── decide.ts             # POST /decide → envelope check → Durable Object RPC
│   ├── durable-objects/
│   │   ├── night-session.ts      # Per-session sequencer, gap timer, idempotency
│   │   └── storage.ts            # SQLite schema, hydration and transactional commits
│   ├── engine/
│   │   ├── pipeline.ts           # Decision steps 1–7, holds, verdicts, freezes
│   │   ├── evaluate.ts           # Condition-tree evaluator and rule ordering
│   │   ├── features.ts           # 49 windowed feature specs
│   │   └── facts.ts              # Built-in facts and history lookups
│   ├── compiler/                 # RuleCompiler interface, timeout wrapper, deterministic compiler
│   ├── domain/                   # Event types, validation, canonical JSON, fact keywords
│   └── db/                       # Drizzle clients for D1 and Durable Object SQLite
├── test/                         # Vitest suites run inside the Workers runtime
├── public/docs.html              # Scalar API reference, served at /docs
├── docs/images/                  # Pipeline diagrams used in this README
├── wrangler.toml                 # Worker, D1, Durable Object and asset bindings
└── vitest.config.ts
```

---

## Setup

### Prerequisites

- [Bun](https://bun.sh/) 1.x (npm or pnpm also work)
- A Cloudflare account, only needed for deploying
- Wrangler is installed as a dev dependency, so no global install is required

### 1. Install

```bash
git clone <repo-url> RUEThon
cd RUEThon
bun install
```

### 2. Run locally

```bash
bun run dev
```

Wrangler starts the Worker at `http://localhost:8787` with a local Durable Object and a local D1 database. Try it:

```bash
curl http://localhost:8787/health
```

The interactive API reference is at `http://localhost:8787/docs`.

### 3. Test, type-check and format

```bash
bun run test           # Vitest inside workerd
bun run typecheck      # tsc --noEmit
bun run format:check   # Biome
bun run format         # Biome, writes changes
```

`test/night0.test.ts` replays the official Night 0 sample. It reads it from `BYTECITY_AIHackathon_RUET_CSEFEST_2K27/problem_set/Night_Watch_Night_0.json` inside the repo folder. That folder is git-ignored, so copy or symlink the hackathon problem set there before running the full suite.

### 4. Deploy to Cloudflare

```bash
npx wrangler login
npx wrangler d1 create ruethon-db      # first time only
```

Put the `database_id` that `d1 create` prints into the `[[d1_databases]]` block of `wrangler.toml`, then:

```bash
bun run deploy
```

The Durable Object class `NightSession` is created by the `v1` migration in `wrangler.toml` on the first deploy. After that the service is live at `https://ruethon.<your-subdomain>.workers.dev`.

### Other scripts

| Script                       | What it does                                                   |
| ---------------------------- | -------------------------------------------------------------- |
| `bun run cf-typegen`         | Regenerates `worker-configuration.d.ts` from `wrangler.toml`.  |
| `bun run db:generate`        | Generates D1 migrations from `src/db/schema.ts`.               |
| `bun run db:generate:do`     | Generates Durable Object SQLite migrations.                    |
| `bun run db:migrate:local`   | Applies D1 migrations to the local database.                   |
| `bun run db:migrate:remote`  | Applies D1 migrations to the remote database.                  |

---

## License

[GNU AGPL v3.0](LICENSE)

---

## AI disclosure

We used AI tools while building this project, for writing and reviewing code, debugging, writing tests, drawing diagrams and drafting documentation. Every change was read, tested and committed by the team. The deployed service does not call any AI model at runtime: rules are compiled by the deterministic compiler described above.

Models and tools used:

- **[Puku](https://puku.sh/)**
- **Gemini Hydrogen**
- **Gemini Neon**
- **Codex Luna 6**
- **Codex Tera 6.1**
- **Claude Opus 5.5** (Anthropic)
- **Claude Haiku 5.5** (Anthropic)
