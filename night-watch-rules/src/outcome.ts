import type { Decision, Outcome } from "./types.js";

const REASONS: [RegExp, string][] = [
  [/account[\s-]+take-?over/g, "ACCOUNT_TAKEOVER"], [/mule[\s-]+activity/g, "MULE_ACTIVITY"],
  [/social[\s-]+engineering[\s-]+scam/g, "SOCIAL_ENGINEERING_SCAM"], [/card[\s-]+testing/g, "CARD_TESTING"],
  [/dormant[\s-]+reactivation/g, "DORMANT_REACTIVATION"], [/no\s+fraud\s+reason/g, "NONE"],
];

/** Reads the fixed outcome words (Rule Language 1.7). Throws when they are not clear. */
export function parseOutcome(text: string): Outcome {
  const t = text.replace(/"[^"]*"/g, '""').toLowerCase();

  const reasons = REASONS.flatMap(([re, code]) => [...t.matchAll(re)].map(m => ({ code, at: m.index! })));
  if (new Set(reasons.map(r => r.code)).size !== 1) throw new Error("reason not clear");
  const { code: reason, at } = reasons[0];

  const found = [...t.matchAll(/\b(approv(?:e[sd]?|ing)|h(?:old(?:s|ing)?|eld)|declin(?:e[sd]?|ing))\b/g)]
    .map(m => ({ d: (m[1][0] === "a" ? "APPROVE" : m[1][0] === "h" ? "HOLD" : "DECLINE") as Decision, gap: Math.abs(m.index! - at) }))
    .sort((a, b) => a.gap - b.gap);
  if (!found.length) throw new Error("decision not found");

  const stop = /further\s+rules/.test(t), go = /checking\s+the\s+rest/.test(t);
  if (stop === go) throw new Error("stop flag not clear");
  return { decision: found[0].d, reason, freeze: /\bfr(?:eez\w*|ozen)\b/.test(t), stop };
}
