# Night Watch rule engine

A small API that turns the desk's English rules into exact rules, and decides money-out events. No runtime packages; Node 20 or newer.

## Run

```bash
npm ci
cp .env.example .env      # put your GROQ_API_KEY in .env
npm test                  # no key needed
npm run test:live         # checks the real models on 24 reworded rules, takes about 2 minutes
npm run test:gen          # 100 seeded random rulesets, offline (fake LLM); SEED=<n> picks another set
npm run test:gen:live     # the same 100 rules through the real models, about 10 minutes
npm run build && npm start
```

`.env` is git-ignored. Never commit the key.

## How it works

1. Plain code reads the outcome: decision, reason, freeze, stop.
2. The LLM translates only the condition, all rules of a ruleset in one call. For history it describes what is counted (`h|count|LOGIN|customer|25|failed|no`), and code finds the exact keyword. No match means a missing fact.
3. Code checks the answer: right windows, every number and quoted text used.
4. A rejected, slow or rate-limited answer goes to the next model in the list.
5. Good answers are cached by rule text, in memory and in `.cache/`.

`/evaluate` uses no LLM.

## Settings

See `.env.example`. Groq limits each model separately in its table, so the listed models act as spares. Set `BACKUP_*` to add another OpenAI-compatible provider.

## Assumption to confirm

The documents do not say what happens when several rules match. `combine()` in `src/engine.ts` uses DECLINE > HOLD > APPROVE, and lists the reasons of all matched rules in order, without repeats and without `NONE`. Change only that function if the organizers say otherwise.
