import { Hono } from "hono";
import { describeRoute, resolver } from "hono-openapi";
import * as v from "valibot";
import { canonicalJson } from "../domain/canonical";
import { validateEnvelope } from "../domain/validate";
import type { AppEnv } from "../types";

const DecideResponseSchema = v.object({
  decision: v.picklist(["APPROVE", "HOLD", "DECLINE", "ACK"]),
  reason_codes: v.array(v.string()),
  matched_rules: v.array(v.string()),
  actions: v.array(
    v.object({
      type: v.literal("FREEZE"),
      account_id: v.string(),
    }),
  ),
  balance_after: v.optional(v.number()),
  facts: v.optional(v.record(v.string(), v.unknown())),
  explanation: v.optional(v.string()),
});

const ErrorResponseSchema = v.object({
  error: v.string(),
});

export const decideRoute = new Hono<AppEnv>().post(
  "/",
  describeRoute({
    description: "Evaluate one Night Watch banking event synchronously",
    tags: ["Night Watch"],
    responses: {
      200: {
        description: "Event processed or acknowledged",
        content: {
          "application/json": {
            schema: resolver(DecideResponseSchema),
          },
        },
      },
      400: {
        description: "Validation error",
        content: {
          "application/json": {
            schema: resolver(ErrorResponseSchema),
          },
        },
      },
      409: {
        description: "Payload mismatch or stale sequence",
        content: {
          "application/json": {
            schema: resolver(ErrorResponseSchema),
          },
        },
      },
      422: {
        description: "Ruleset compilation failed",
        content: {
          "application/json": {
            schema: resolver(ErrorResponseSchema),
          },
        },
      },
    },
  }),
  async (c) => {
    let rawText: string;
    let parsed: unknown;
    try {
      rawText = await c.req.text();
      parsed = JSON.parse(rawText);
    } catch {
      return c.json({ error: "MALFORMED_JSON" }, 400);
    }

    const envRes = validateEnvelope(parsed);
    if (!envRes.ok) {
      return c.json({ error: envRes.error }, 400);
    }

    // Network arrival time (`received_at`) varies across redeliveries and must not trigger 409 PAYLOAD_MISMATCH
    const { received_at: _receivedAt, ...fingerprintPayload } =
      parsed as Record<string, unknown>;
    const fingerprint = canonicalJson(fingerprintPayload);
    const id = c.env.NIGHT_SESSION.idFromName(envRes.value.session_id);
    const stub = c.env.NIGHT_SESSION.get(id);
    const result = await stub.decide(rawText, fingerprint);
    return c.newResponse(result.bodyJson, result.status, {
      "Content-Type": "application/json; charset=UTF-8",
    });
  },
);
