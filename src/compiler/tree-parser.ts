import type { Condition } from "./types";

export type LeafParser = (
  leafText: string,
  quotes: readonly string[],
) => Condition | null;

const NON_BOOL_OR_PAIRS: ReadonlyArray<[RegExp, RegExp]> = [
  [/\b(?:missing|null)\s+$/i, /^(?:null|missing)\b/i],
  [/\bcity\s+$/i, /^district\b/i],
  [/\btransfers?\s+$/i, /^(?:MFS cash-?outs?|logins?)\b/i],
  [/\blogins?\s+$/i, /^transfers?\b/i],
  [/\bcard payments?\s+$/i, /^bill payments?\b/i],
  [/\bONLINE\s+$/i, /^POS\b/i],
  [/\bPOS\s+$/i, /^ONLINE\b/i],
  [/\bFRAUD\s+$/i, /^LEGIT\b/i],
  [/\bLEGIT\s+$/i, /^FRAUD\b/i],
  [/\bEnglish\s+$/i, /^a mix\b/i],
  [/\bSMS_OTP\s+$/i, /^CALL_CENTER\b/i],
];

const NON_BOOL_BOUNDARY_OR_RE =
  /^(?:more(?!\s+than\b)|less(?!\s+than\b)|fewer(?!\s+than\b)|older\b|null\b|missing\b)/i;

const FILLER_PREFIXES: readonly RegExp[] = [
  /^on top of both of those\s+/i,
  /^on top of all of that\s+/i,
  /^on top of that\s+/i,
  /^in addition,?\s+/i,
  /^additionally,?\s+/i,
  /^also,?\s+/i,
];

const VALUE_LIST_TRIGGER_RE =
  /\b(?:is one of|is none of|contains any of)(?:\s+these|\s+the following)?(?:,?\s*ignoring case)?\s*:?\s*/gi;

const WORD_COUNT_RE = "(?:two|three|four|five|six|seven|eight|nine|ten|\\d+)";

const COLON_ALL_RE = new RegExp(
  `^(?:all of these(?: conditions)?|all of the following(?: conditions)?|all ${WORD_COUNT_RE} of these(?: conditions)?|when ${WORD_COUNT_RE} things come together|${WORD_COUNT_RE} things come together|${WORD_COUNT_RE} things(?: hold| are true| apply)?|these ${WORD_COUNT_RE} things)\\s*:\\s*([\\s\\S]+)$`,
  "i",
);

const COLON_ANY_RE =
  /^(?:any one of these(?: conditions)?|any of these(?: conditions)?|at least one of these(?: conditions)?|any of the following(?: conditions)?|either of these(?: conditions)?|one of these(?: conditions)?|at least one of the following)\s*:\s*([\s\S]+)$/i;

/** Mask `(...)` parenthetical glosses outside quotes so inner commas/ors do not split clauses. */
function maskParens(text: string): { masked: string; parens: string[] } {
  const parens: string[] = [];
  let out = "";
  let i = 0;

  while (i < text.length) {
    if (text[i] === "(") {
      let depth = 1;
      let j = i + 1;
      while (j < text.length && depth > 0) {
        if (text[j] === "(") depth++;
        else if (text[j] === ")") depth--;
        j++;
      }
      if (depth === 0) {
        const idx = parens.length;
        parens.push(text.slice(i, j));
        out += `__P${idx}__`;
        i = j;
        continue;
      }
    }
    out += text[i];
    i++;
  }
  return { masked: out, parens };
}

function unmaskParens(text: string, parens: readonly string[]): string {
  return text.replace(/__P(\d+)__/g, (_, idxStr) => {
    const idx = Number(idxStr);
    return idx >= 0 && idx < parens.length ? parens[idx] : _;
  });
}

const VALUE_ITEM_START_RE =
  /^(?:the string\s+__Q\d+__|the number\s+-?\d+|__Q\d+__|true|false|null|-?\d+|NPSB|BEFTN|RTGS|INTERNAL|ONLINE|POS|FRAUD|LEGIT|STUDENT|SALARIED|BUSINESS|ELDERLY|EXPAT_FAMILY|GENERAL|18-25|26-35|36-45|46-59|60\+|LOGIN|DEVICE_CHANGE|SIM_SWAP|PASSWORD_RESET|BENEFICIARY_ADD|TRANSFER|MFS_CASHOUT|CARD_TXN|BILL_PAY|SALARY_CREDIT|REMITTANCE_IN|ANALYST_VERDICT)\b/i;

const NEXT_CLAUSE_HINT_RE =
  /^(?:the\s+(?:customer|account|amount|rail|card|merchant|payee|counterparty|beneficiary|memo|device|login|event|hour|number|biller|source|salary|remittance|method|verdict|entry|minutes|days)|it(?:'s|\s+is|\s+was)|\bit\b|both\b|either\b|all\b|any\b|there\b|this\b|that\b|whose\b)/i;

/**
 * Mask literal value lists after `is one of` / `is none of` / `contains any of`
 * so list commas / `or` / `and` never trigger boolean condition splitting.
 */
function maskValueLists(text: string): {
  masked: string;
  valueLists: string[];
} {
  const valueLists: string[] = [];
  let out = "";
  let cursor = 0;

  VALUE_LIST_TRIGGER_RE.lastIndex = 0;
  for (;;) {
    const match = VALUE_LIST_TRIGGER_RE.exec(text);
    if (match === null) break;
    const listStart = match.index + match[0].length;
    if (listStart < cursor) continue;

    const rest = text.slice(listStart);
    if (/^an empty list/i.test(rest)) {
      continue;
    }

    let pos = listStart;
    while (pos < text.length) {
      const rem = text.slice(pos).replace(/^\s+/, "");
      const leadingWs = text.slice(pos).length - rem.length;
      if (!VALUE_ITEM_START_RE.test(rem)) break;

      const itemMatch = VALUE_ITEM_START_RE.exec(rem);
      if (!itemMatch) break;
      const afterItem = pos + leadingWs + itemMatch[0].length;

      // Check if an operator follows a value token (meaning it's actually a new subject, not a value)
      const trailingAfterItem = text.slice(afterItem).trimStart();
      if (
        /^(?:is|was|has|equals|does not|less than|more than|at least|at most|no more than)\b/i.test(
          trailingAfterItem,
        )
      ) {
        break;
      }

      pos = afterItem;

      // Consume comma or conjunction to next value item if the next item looks like a value
      const sepMatch = /^(\s*(?:,\s*(?:or|and)?|,?\s+(?:or|and))\s+)/i.exec(
        text.slice(pos),
      );
      if (!sepMatch) break;

      const candidateStart = pos + sepMatch[0].length;
      const candidate = text.slice(candidateStart);
      if (
        NEXT_CLAUSE_HINT_RE.test(candidate) ||
        !VALUE_ITEM_START_RE.test(candidate)
      ) {
        break;
      }
      pos = candidateStart;
    }

    if (pos > listStart) {
      const idx = valueLists.length;
      valueLists.push(text.slice(listStart, pos));
      out += `${text.slice(cursor, listStart)}__V${idx}__`;
      cursor = pos;
      VALUE_LIST_TRIGGER_RE.lastIndex = pos;
    }
  }

  out += text.slice(cursor);
  return { masked: out, valueLists };
}

function unmaskValueLists(text: string, valueLists: readonly string[]): string {
  return text.replace(/__V(\d+)__/g, (_, idxStr) => {
    const idx = Number(idxStr);
    return idx >= 0 && idx < valueLists.length ? valueLists[idx] : _;
  });
}

function stripFillers(text: string): string {
  let cur = text.trim();
  let changed = true;
  while (changed) {
    changed = false;
    for (const re of FILLER_PREFIXES) {
      const next = cur.replace(re, "");
      if (next !== cur) {
        cur = next.trim();
        changed = true;
      }
    }
  }
  return cur;
}

function isNonBooleanOr(text: string, idx: number, sepLen: number): boolean {
  const left = text.slice(Math.max(0, idx - 48), idx);
  const right = text.slice(idx + sepLen).trimStart();
  if (NON_BOOL_BOUNDARY_OR_RE.test(right)) return true;
  return NON_BOOL_OR_PAIRS.some(
    ([leftRe, rightRe]) => leftRe.test(left) && rightRe.test(right),
  );
}

function isNonBooleanAnd(text: string, idx: number, sepLen: number): boolean {
  const left = text.slice(Math.max(0, idx - 48), idx);
  const right = text.slice(idx + sepLen).trimStart();
  if (/\btransfers?\s+$/i.test(left) && /^MFS cash-?outs?\b/i.test(right)) {
    return true;
  }
  if (
    /^(?:the\s+)?current\s+(?:event|one|transfer|payment|cash-?out)\s+also\s+counts\b/i.test(
      right,
    )
  ) {
    return true;
  }
  return false;
}

function isNonBooleanComma(text: string, commaIdx: number): boolean {
  const right = text.slice(commaIdx + 1).trimStart();
  return /^(?:ignoring case\b|whose\b|rounded down\b|both ends\b|which is (?:never|always) true\b|MFS cash-?outs?\b|card payments?\b|bill payments?\b|Banglish\b|English\b)/i.test(
    right,
  );
}

interface TopToken {
  kind: "open_both" | "open_either" | "and" | "or" | "comma";
  index: number;
  length: number;
}

/**
 * Scan boolean group tokens (`both`, `either`, `and`, `or`, `,`) at `depth === 0`,
 * tracking nested `both ... and ...` and `either ... or ...` pairs.
 */
function scanDepthZeroTokens(text: string): TopToken[] {
  const tokens: TopToken[] = [];
  const stack: Array<"both" | "either"> = [];
  let i = 0;

  while (i < text.length) {
    const slice = text.slice(i);

    if (
      (i === 0 || /[\s,;:]/.test(text[i - 1])) &&
      !/^both of (?:those|these)\b/i.test(slice) &&
      /^both\b\s+/i.test(slice)
    ) {
      if (stack.length === 0) {
        tokens.push({ kind: "open_both", index: i, length: 4 });
      }
      stack.push("both");
      i += 4;
      continue;
    }

    if (
      (i === 0 || /[\s,;:]/.test(text[i - 1])) &&
      !/^either of these\b/i.test(slice) &&
      /^either\b\s+/i.test(slice)
    ) {
      if (stack.length === 0) {
        tokens.push({ kind: "open_either", index: i, length: 6 });
      }
      stack.push("either");
      i += 6;
      continue;
    }

    const andMatch = /^(?:,\s*and|\band)\s+/i.exec(slice);
    if (
      andMatch &&
      (i === 0 || /[\s,]/.test(text[i - 1]) || andMatch[0].startsWith(","))
    ) {
      if (!isNonBooleanAnd(text, i, andMatch[0].length)) {
        if (stack.length > 0 && stack[stack.length - 1] === "both") {
          stack.pop();
        } else if (stack.length === 0) {
          tokens.push({
            kind: "and",
            index: i,
            length: andMatch[0].length,
          });
        }
        i += andMatch[0].length;
        continue;
      }
    }

    const orMatch = /^(?:,\s*or|\bor)\s+/i.exec(slice);
    if (
      orMatch &&
      (i === 0 || /[\s,]/.test(text[i - 1]) || orMatch[0].startsWith(","))
    ) {
      if (!isNonBooleanOr(text, i, orMatch[0].length)) {
        if (stack.length > 0 && stack[stack.length - 1] === "either") {
          stack.pop();
        } else if (stack.length === 0) {
          tokens.push({
            kind: "or",
            index: i,
            length: orMatch[0].length,
          });
        }
        i += orMatch[0].length;
        continue;
      }
    }

    if (text[i] === "," && stack.length === 0) {
      if (!isNonBooleanComma(text, i)) {
        tokens.push({ kind: "comma", index: i, length: 1 });
      }
    }

    i++;
  }

  return tokens;
}

/** Find the matching closing connector (`and` for `both`, `or` for `either`) at depth 1. */
function findMatchingBinaryOp(
  textAfterOpener: string,
  opener: "both" | "either",
): number {
  const stack: Array<"both" | "either"> = [opener];
  let i = 0;

  while (i < textAfterOpener.length) {
    const slice = textAfterOpener.slice(i);

    if (
      (i === 0 || /[\s,;:]/.test(textAfterOpener[i - 1])) &&
      !/^both of (?:those|these)\b/i.test(slice) &&
      /^both\b\s+/i.test(slice)
    ) {
      stack.push("both");
      i += 4;
      continue;
    }

    if (
      (i === 0 || /[\s,;:]/.test(textAfterOpener[i - 1])) &&
      !/^either of these\b/i.test(slice) &&
      /^either\b\s+/i.test(slice)
    ) {
      stack.push("either");
      i += 6;
      continue;
    }

    const andMatch = /^(?:,\s*and|\band)\s+/i.exec(slice);
    if (
      andMatch &&
      (i === 0 ||
        /[\s,]/.test(textAfterOpener[i - 1]) ||
        andMatch[0].startsWith(",")) &&
      !isNonBooleanAnd(textAfterOpener, i, andMatch[0].length)
    ) {
      if (stack[stack.length - 1] === "both") {
        stack.pop();
        if (stack.length === 0) return i;
      }
      i += andMatch[0].length;
      continue;
    }

    const orMatch = /^(?:,\s*or|\bor)\s+/i.exec(slice);
    if (
      orMatch &&
      (i === 0 ||
        /[\s,]/.test(textAfterOpener[i - 1]) ||
        orMatch[0].startsWith(",")) &&
      !isNonBooleanOr(textAfterOpener, i, orMatch[0].length)
    ) {
      if (stack[stack.length - 1] === "either") {
        stack.pop();
        if (stack.length === 0) return i;
      }
      i += orMatch[0].length;
      continue;
    }

    i++;
  }

  return -1;
}

function splitColonListItems(body: string, kind: "all" | "any"): string[] {
  // Prefer semicolons if any appear at depth 0
  const semiParts: string[] = [];
  const stack: Array<"both" | "either"> = [];
  let last = 0;
  for (let i = 0; i < body.length; i++) {
    const slice = body.slice(i);
    if (
      (i === 0 || /[\s,;:]/.test(body[i - 1])) &&
      !/^both of (?:those|these)\b/i.test(slice) &&
      /^both\s+/i.test(slice)
    ) {
      stack.push("both");
    } else if (
      (i === 0 || /[\s,;:]/.test(body[i - 1])) &&
      !/^either of these\b/i.test(slice) &&
      /^either\s+/i.test(slice)
    ) {
      stack.push("either");
    } else if (stack.length > 0 && (i === 0 || /[\s,]/.test(body[i - 1]))) {
      const andMatch = /^(?:,\s*and|\band)\s+/i.exec(slice);
      if (
        andMatch &&
        stack[stack.length - 1] === "both" &&
        !isNonBooleanAnd(body, i, andMatch[0].length)
      ) {
        stack.pop();
      }
      const orMatch = /^(?:,\s*or|\bor)\s+/i.exec(slice);
      if (
        orMatch &&
        stack[stack.length - 1] === "either" &&
        !isNonBooleanOr(body, i, orMatch[0].length)
      ) {
        stack.pop();
      }
    }
    if (body[i] === ";" && stack.length === 0) {
      semiParts.push(body.slice(last, i).trim());
      last = i + 1;
    }
  }
  if (semiParts.length > 0) {
    semiParts.push(body.slice(last).trim());
    return semiParts
      .map((item) =>
        item.replace(
          new RegExp(`^(?:${kind === "all" ? "and" : "or"})\\s+`, "i"),
          "",
        ),
      )
      .filter((s) => s.length > 0);
  }

  // Otherwise split on depth-0 commas and matching `, and` / `, or`
  const opKind = kind === "all" ? "and" : "or";
  const tokens = scanDepthZeroTokens(body);
  const splitPoints = tokens.filter(
    (t) => t.kind === "comma" || t.kind === opKind,
  );
  if (splitPoints.length === 0) return [body.trim()];

  const items: string[] = [];
  let cursor = 0;
  for (const tok of splitPoints) {
    const seg = body.slice(cursor, tok.index).trim();
    if (seg) items.push(seg);
    cursor = tok.index + tok.length;
  }
  const tail = body.slice(cursor).trim();
  if (tail) items.push(tail);
  return items;
}

/**
 * Recursively parse a masked condition string into an exact `Condition` AST.
 */
export function parseConditionTree(
  rawConditionText: string,
  quotes: readonly string[],
  parseLeaf: LeafParser,
): Condition | null {
  const parenMasked = maskParens(rawConditionText.trim());
  const valMasked = maskValueLists(parenMasked.masked);

  const parseInternal = (text: string): Condition | null => {
    const cleaned = stripFillers(text)
      .replace(/^[,;]\s*/, "")
      .trim();
    if (!cleaned) return null;

    if (
      /^(?:all of an empty list of conditions|an empty list of all conditions)/i.test(
        cleaned,
      )
    ) {
      return { all: [] };
    }
    if (
      /^(?:any(?: one)? of an empty list of conditions|an empty list of any conditions)/i.test(
        cleaned,
      )
    ) {
      return { any: [] };
    }

    // Check top-level depth-0 `and` / `or` connectors BEFORE stripping leading `it is not the case that`,
    // EXCEPT when a colon list owns the entire remainder (e.g. `it is not the case that all of these: A, B`).
    const notPrefix = /^it is not the case that\s+/i.exec(cleaned);
    if (notPrefix) {
      const afterNot = cleaned.slice(notPrefix[0].length).trim();
      const afterTokens = scanDepthZeroTokens(afterNot);
      const afterHasColonList =
        COLON_ALL_RE.test(afterNot) || COLON_ANY_RE.test(afterNot);
      const afterHasTopConnector =
        !afterHasColonList &&
        afterTokens.some((t) => t.kind === "and" || t.kind === "or");
      if (!afterHasTopConnector) {
        const inner = parseInternal(afterNot);
        return inner ? { not: inner } : null;
      }
    }

    // Explicit colon-introduced lists
    const allColon = COLON_ALL_RE.exec(cleaned);
    if (allColon) {
      const parts = splitColonListItems(allColon[1], "all");
      const children: Condition[] = [];
      for (const p of parts) {
        const child = parseInternal(p);
        if (!child) return null;
        children.push(child);
      }
      return { all: children };
    }

    const anyColon = COLON_ANY_RE.exec(cleaned);
    if (anyColon) {
      const parts = splitColonListItems(anyColon[1], "any");
      const children: Condition[] = [];
      for (const p of parts) {
        const child = parseInternal(p);
        if (!child) return null;
        children.push(child);
      }
      return { any: children };
    }

    // Check top-level depth-0 `and` / `or` connectors outside `both`/`either`
    const tokens = scanDepthZeroTokens(cleaned);
    const andTokens = tokens.filter((t) => t.kind === "and");
    const orTokens = tokens.filter((t) => t.kind === "or");

    // Binary `both ... and ...` spanning the entire clause (no outer `and`/`or`)
    if (
      /^both\b\s+/i.test(cleaned) &&
      !/^both of (?:those|these)\b/i.test(cleaned) &&
      andTokens.length === 0 &&
      orTokens.length === 0
    ) {
      const rest = cleaned.slice(4).trimStart();
      const splitIdx = findMatchingBinaryOp(rest, "both");
      if (splitIdx !== -1) {
        const opMatch = /^(?:,\s*and|\band)\s+/i.exec(rest.slice(splitIdx));
        if (opMatch) {
          const left = parseInternal(rest.slice(0, splitIdx));
          const right = parseInternal(rest.slice(splitIdx + opMatch[0].length));
          return left && right ? { all: [left, right] } : null;
        }
      }
    }

    // Binary `either ... or ...` spanning the entire clause (no outer `and`/`or`)
    if (
      /^either\b\s+/i.test(cleaned) &&
      !/^either of these\b/i.test(cleaned) &&
      andTokens.length === 0 &&
      orTokens.length === 0
    ) {
      const rest = cleaned.slice(6).trimStart();
      const splitIdx = findMatchingBinaryOp(rest, "either");
      if (splitIdx !== -1) {
        const opMatch = /^(?:,\s*or|\bor)\s+/i.exec(rest.slice(splitIdx));
        if (opMatch) {
          const left = parseInternal(rest.slice(0, splitIdx));
          const right = parseInternal(rest.slice(splitIdx + opMatch[0].length));
          return left && right ? { any: [left, right] } : null;
        }
      }
    }

    // Top-level flat `and` chain (includes comma-separated items before final `, and`)
    if (andTokens.length > 0 && orTokens.length === 0) {
      const splitPoints = tokens.filter(
        (t) => t.kind === "and" || t.kind === "comma",
      );
      const parts: string[] = [];
      let cursor = 0;
      for (const tok of splitPoints) {
        const seg = cleaned.slice(cursor, tok.index).trim();
        if (seg) parts.push(seg);
        cursor = tok.index + tok.length;
      }
      const tail = cleaned.slice(cursor).trim();
      if (tail) parts.push(tail);

      if (parts.length > 1) {
        const children: Condition[] = [];
        for (const p of parts) {
          const child = parseInternal(p);
          if (!child) return null;
          children.push(child);
        }
        return { all: children };
      }
    }

    // Top-level flat `or` chain
    if (orTokens.length > 0 && andTokens.length === 0) {
      const splitPoints = tokens.filter(
        (t) => t.kind === "or" || t.kind === "comma",
      );
      const parts: string[] = [];
      let cursor = 0;
      for (const tok of splitPoints) {
        const seg = cleaned.slice(cursor, tok.index).trim();
        if (seg) parts.push(seg);
        cursor = tok.index + tok.length;
      }
      const tail = cleaned.slice(cursor).trim();
      if (tail) parts.push(tail);

      if (parts.length > 1) {
        const children: Condition[] = [];
        for (const p of parts) {
          const child = parseInternal(p);
          if (!child) return null;
          children.push(child);
        }
        return { any: children };
      }
    }

    // Atomic leaf: restore value lists and parentheticals before parsing
    const restored = unmaskParens(
      unmaskValueLists(cleaned, valMasked.valueLists),
      parenMasked.parens,
    );
    return parseLeaf(restored, quotes);
  };

  return parseInternal(valMasked.masked);
}
