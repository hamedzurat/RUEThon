import type { CompiledOutcome } from "./types";

export interface SplitRuleResult {
  ok: true;
  conditionText: string;
  outcome: CompiledOutcome;
  stop: boolean;
  quotes: string[];
}

export interface SplitRuleFailure {
  ok: false;
  error: string;
}

/**
 * Replace every double-quoted string `"..."` with `__Q0__`, `__Q1__`, ...
 * while preserving the exact inner text (including case, spacing, and Bangla).
 */
export function maskQuotedStrings(text: string): {
  masked: string;
  quotes: string[];
} {
  const quotes: string[] = [];
  let out = "";
  let i = 0;

  while (i < text.length) {
    if (text[i] === '"' || text[i] === "\u201C") {
      let j = i + 1;
      let buf = "";
      let closed = false;
      while (j < text.length) {
        if (
          text[j] === "\\" &&
          j + 1 < text.length &&
          (text[j + 1] === '"' || text[j + 1] === "\u201D")
        ) {
          buf += text[j + 1];
          j += 2;
          continue;
        }
        if (text[j] === '"' || text[j] === "\u201D") {
          closed = true;
          j++;
          break;
        }
        buf += text[j];
        j++;
      }
      if (closed) {
        const idx = quotes.length;
        quotes.push(buf);
        out += `__Q${idx}__`;
        i = j;
        continue;
      }
    }
    out += text[i];
    i++;
  }

  return { masked: out, quotes };
}

export function restoreQuoteToken(
  token: string,
  quotes: readonly string[],
): string | null {
  const m = /^__Q(\d+)__$/.exec(token.trim());
  if (!m) return null;
  const idx = Number(m[1]);
  return idx >= 0 && idx < quotes.length ? quotes[idx] : null;
}

function parseDecision(
  outcomeText: string,
): CompiledOutcome["decision"] | null {
  const hasApprove = /\bapprove\b/i.test(outcomeText);
  const hasHold = /\bhold\b/i.test(outcomeText);
  const hasDecline = /\bdecline\b/i.test(outcomeText);
  const count = Number(hasApprove) + Number(hasHold) + Number(hasDecline);
  if (count !== 1) return null;
  if (hasApprove) return "APPROVE";
  if (hasHold) return "HOLD";
  return "DECLINE";
}

function parseReason(outcomeText: string): CompiledOutcome["reason"] | null {
  const matches: Array<[RegExp, CompiledOutcome["reason"]]> = [
    [/\baccount takeover\b/i, "ACCOUNT_TAKEOVER"],
    [/\bmule activity\b/i, "MULE_ACTIVITY"],
    [/\bsocial engineering scam\b/i, "SOCIAL_ENGINEERING_SCAM"],
    [/\bcard testing\b/i, "CARD_TESTING"],
    [/\bdormant reactivation\b/i, "DORMANT_REACTIVATION"],
    [/\bno fraud reason\b/i, "NONE"],
  ];

  let found: CompiledOutcome["reason"] | null = null;
  for (const [re, code] of matches) {
    if (re.test(outcomeText)) {
      if (found !== null) return null;
      found = code;
    }
  }
  return found;
}

function parseStopFlag(text: string): boolean | null {
  const hasStop =
    /\b(?:don'?t|do not) check any further rules\b|\bno further rules\b/i.test(
      text,
    );
  const hasContinue =
    /\bkeep checking the rest\b|\bcontinue checking(?: the rest)?\b/i.test(
      text,
    );
  if (hasStop && hasContinue) return null;
  if (hasStop) return true;
  if (hasContinue) return false;
  return null;
}

function stripTrailingStopSentence(text: string): {
  body: string;
  stopText: string;
} {
  const trailingStopRe =
    /(?:[,;]\s*(?:and|but)|\s+(?:and|but)|\.\s*(?:after that|once that matches|if it matches|when that matches|if this rule matches|when it matches|if so)?,?\s*(?:then\s+)?|\.\s+then\s+|;\s*)\s*((?:don'?t|do not) check any further rules|keep checking the rest|continue checking(?: the rest)?)\s*\.?\s*$/i;
  const m = trailingStopRe.exec(text);
  if (m) {
    return {
      body: text.slice(0, m.index).trim(),
      stopText: m[1],
    };
  }
  return { body: text.replace(/\.+$/, "").trim(), stopText: "" };
}

function cleanConditionLead(cond: string): string {
  return cond
    .trim()
    .replace(/\.+$/, "")
    .replace(/^(?:if|when|whenever)\s*:?\s*/i, "")
    .trim();
}

const REASON_PHRASE_SRC =
  "(?:account takeover|mule activity|social engineering scam|card testing|dormant reactivation|no fraud reason)";
const OUTCOME_VERB_OBJ_SRC =
  "(?:freeze\\s+(?:the|this)\\s+account(?:\\s*,?\\s*and|\\s+and)\\s+)?(?:always\\s+)?(?:approve|hold|decline)\\s+(?:it|(?:the|this)\\s+(?:event|payment|transaction|transfer))";
const OUTCOME_REASON_FIRST_SRC = `(?:as\\s+(?:an?\\s+)?|with\\s+|for\\s+)${REASON_PHRASE_SRC}\\s*,?\\s*(?:freeze\\s+(?:the|this)\\s+account(?:\\s*,?\\s*and|\\s+and)\\s+)?(?:always\\s+)?(?:approve|hold|decline)(?:\\s+(?:it|(?:the|this)\\s+(?:event|payment|transaction|transfer)))?`;
const OUTCOME_LEAD_SRC = `(?:${OUTCOME_REASON_FIRST_SRC}|${OUTCOME_VERB_OBJ_SRC})`;
const STARTS_WITH_OUTCOME_RE = new RegExp(`^${OUTCOME_LEAD_SRC}`, "i");
const OUTCOME_LAST_RE = new RegExp(
  `(?:,\\s*(?:(?:then|so|in that case),?\\s+)?|\\s+then\\s+|\\.\\s*(?:(?:in that case|if so|then|(?:when|if) (?:that|it) (?:matches|happens)),?\\s*)?|;\\s*(?:(?:then|in that case),?\\s*)?)(${OUTCOME_LEAD_SRC}[\\s\\S]*)$`,
  "i",
);

/**
 * Mask quoted literals, isolate outcome + stop flag from the condition clause,
 * supporting both outcome-first and outcome-last (1- or 2-sentence) rules.
 */
export function splitRuleText(
  rawText: string,
): SplitRuleResult | SplitRuleFailure {
  const trimmed = rawText.trim();
  if (!trimmed) return { ok: false, error: "Empty rule text" };

  const { masked, quotes } = maskQuotedStrings(trimmed);
  const normalized = masked.replace(/[\u2018\u2019]/g, "'");
  const { body, stopText } = stripTrailingStopSentence(normalized);

  let outcomePart = "";
  let conditionPart = "";

  // Case 1: Outcome-first ("Decline it as ... when <COND>" / "As account takeover, decline it when <COND>")
  const startsWithOutcome = STARTS_WITH_OUTCOME_RE.test(body);

  if (startsWithOutcome) {
    const twoSentenceCond =
      /\.\s*(?:this applies\s+)?(?:when|if|whenever)\s+([\s\S]+)$/i.exec(body);
    if (twoSentenceCond) {
      outcomePart = body.slice(0, twoSentenceCond.index).trim();
      conditionPart = twoSentenceCond[1].trim();
    } else {
      const inlineCond = /\b(?:when|if|whenever)\s*:?\s*([\s\S]+)$/i.exec(body);
      if (!inlineCond) {
        return {
          ok: false,
          error: "Outcome-first rule missing condition trigger (when/if)",
        };
      }
      outcomePart = body.slice(0, inlineCond.index).trim();
      conditionPart = inlineCond[1].trim();
    }
  } else {
    // Case 2: Outcome-last ("If <COND>, then <OUTCOME>" or "<COND>. In that case <OUTCOME>")
    const m = OUTCOME_LAST_RE.exec(body);
    if (!m) {
      return { ok: false, error: "Could not locate outcome clause" };
    }
    conditionPart = cleanConditionLead(body.slice(0, m.index));
    outcomePart = m[1].trim();
  }

  const fullOutcomeText = `${outcomePart} ${stopText}`.trim();
  const decision = parseDecision(outcomePart);
  if (!decision) {
    return {
      ok: false,
      error: `Missing or ambiguous decision in outcome: ${outcomePart}`,
    };
  }

  const reason = parseReason(outcomePart);
  if (!reason) {
    return {
      ok: false,
      error: `Missing or ambiguous reason in outcome: ${outcomePart}`,
    };
  }

  const stop = parseStopFlag(fullOutcomeText);
  if (stop === null) {
    return {
      ok: false,
      error: `Missing stop/continue flag in outcome: ${fullOutcomeText}`,
    };
  }

  const freeze =
    decision === "DECLINE" &&
    /\bfreeze (?:the|this) account\b/i.test(outcomePart);

  if (!conditionPart) {
    return { ok: false, error: "Empty condition clause" };
  }

  return {
    ok: true,
    conditionText: conditionPart,
    outcome: { decision, reason, freeze },
    stop,
    quotes,
  };
}
