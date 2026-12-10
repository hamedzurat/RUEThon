import type { Condition } from "./types";

export type LeafParser = (
  leafText: string,
  quotes: readonly string[],
) => Condition | null;

const NON_BOOL_WORD_PAIRS: ReadonlyArray<[RegExp, RegExp]> = [
  [/\b(?:missing|null)\s+$/i, /^(?:null|missing)\b/i],
  [/\bcity\s+$/i, /^district\b/i],
  [/\btransfers?\s+$/i, /^(?:MFS cash-?outs?|logins?)\b/i],
  [/\bMFS cash-?outs?\s+$/i, /^transfers?\b/i],
  [/\blogins?\s+$/i, /^transfers?\b/i],
  [/\bcard payments?\s+$/i, /^bill payments?\b/i],
  [/\bbill payments?\s+$/i, /^card payments?\b/i],
  [
    /\blogged\s+in\s+$/i,
    /^(?:transferred|sent\s+(?:a\s+)?transfers?|made\s+(?:a\s+)?transfers?)\b/i,
  ],
  [
    /\b(?:transferred|sent\s+(?:a\s+)?transfers?|made\s+(?:a\s+)?transfers?)\s+$/i,
    /^logged\s+in\b/i,
  ],
  [/\bSIM swaps?\s+$/i, /^password resets?\b/i],
  [/\bpassword resets?\s+$/i, /^SIM swaps?\b/i],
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
  /^on top of both of those,?\s+/i,
  /^on top of all of that,?\s+/i,
  /^on top of that,?\s+/i,
  /^in addition,?\s+/i,
  /^additionally,?\s+/i,
  /^also,?\s+/i,
];

const VALUE_LIST_TRIGGER_RE =
  /\b(?:is one of|is none of|contains any of|(?:was paid by|is paid by|came from|comes from|was made in|happened in|occurred in|sells|(?:was\s+)?reset\s+(?:by|via|using|with))\s+(?:one of|none of))(?:\s+(?:these|the following))?(?:\s+(?:values|items))?(?:,?\s*ignoring case)?\s*:?\s*/gi;

const WORD_COUNT_RE = "(?:two|three|four|five|six|seven|eight|nine|ten|\\d+)";

const COLON_ALL_RE = new RegExp(
  `^(?:(?:all|both|every(?:\\s+one)?)\\s+of\\s+(?:these|the\\s+following)(?:\\s+(?:conditions|things|rules))?(?:\\s+(?:hold|are\\s+true|apply|are\\s+met))?|all\\s+${WORD_COUNT_RE}\\s+of\\s+(?:these|the\\s+following)(?:\\s+(?:conditions|things|rules))?(?:\\s+(?:hold|are\\s+true|apply|are\\s+met))?|when\\s+${WORD_COUNT_RE}\\s+things\\s+come\\s+together|${WORD_COUNT_RE}\\s+things\\s+(?:come\\s+together|hold|are\\s+true|apply|are\\s+met)|these\\s+${WORD_COUNT_RE}\\s+things(?:\\s+(?:hold|are\\s+true|apply|are\\s+met))?)\\s*:\\s*([\\s\\S]+)$`,
  "i",
);

const COLON_ANY_RE =
  /^(?:(?:any(?:\s+one)?|at\s+least\s+one|either|one)\s+of\s+(?:these|the\s+following)(?:\s+(?:conditions|things|rules))?(?:\s+(?:holds?|is\s+true|are\s+true|appl(?:y|ies)|is\s+met|are\s+met))?)\s*:\s*([\s\S]+)$/i;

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
  /^(?:(?:a|an|the)\s+)?(?:the string\s+__Q\d+__|the number\s+-?\d+|__Q\d+__|18-25|26-35|36-45|46-59|60\+|true|false|null|-?\d+|NPSB|BEFTN|RTGS|INTERNAL|ONLINE|point of sale|POS|FRAUD|LEGIT|elderly customers?|students?(?: customers?)?|salaried(?: customers?)?|business(?: customers?)?|expat[_ ]family(?: customers?)?|general(?: customers?)?|ELDERLY|STUDENT|SALARIED|BUSINESS|EXPAT_FAMILY|EXPAT FAMILY|GENERAL|LOGIN|logins?|DEVICE_CHANGE|device changes?|SIM_SWAP|SIM swaps?|PASSWORD_RESET|password resets?|BENEFICIARY_ADD|beneficiary adds?|TRANSFER|transfers?|MFS_CASHOUT|MFS cash-?outs?|CARD_TXN|card payments?|BILL_PAY|bill payments?|SALARY_CREDIT|salary credits?|REMITTANCE_IN|incoming remittances?|ANALYST_VERDICT|analyst verdicts?)(?=$|[\s,;.)])/i;

const NEXT_CLAUSE_HINT_RE =
  /^(?:the\s+(?:customer|account|amount|rail|card|merchant|payee|counterparty|beneficiary|memo|device|login|event|hour|number|biller|source|salary|remittance|method|verdict|entry|minutes|days)|it(?:'s|\s+is|\s+was)|\bit\b|both\b|either\b|all\b|any\b|there\b|this\b|that\b|whose\b)/i;

const OPERATOR_AFTER_VALUE_RE =
  /^(?:is|was|has|equals|does not|less than|more than|at least|at most|no more than)\b/i;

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
      const itemMatch = VALUE_ITEM_START_RE.exec(rem);
      if (!itemMatch) break;

      const afterItem = pos + leadingWs + itemMatch[0].length;
      if (OPERATOR_AFTER_VALUE_RE.test(text.slice(afterItem).trimStart())) {
        break;
      }

      pos = afterItem;

      // Consume comma or conjunction to next value item if the next item looks like a value (not an operator subject)
      const sepMatch = /^(\s*(?:,\s*(?:or|and)?|,?\s+(?:or|and))\s+)/i.exec(
        text.slice(pos),
      );
      if (!sepMatch) break;

      const candidateStart = pos + sepMatch[0].length;
      const candidate = text.slice(candidateStart);
      if (NEXT_CLAUSE_HINT_RE.test(candidate)) break;

      const nextItemMatch = VALUE_ITEM_START_RE.exec(candidate);
      if (!nextItemMatch) break;
      const afterNext = candidateStart + nextItemMatch[0].length;
      if (OPERATOR_AFTER_VALUE_RE.test(text.slice(afterNext).trimStart())) {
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

function matchesNonBoolPair(
  text: string,
  idx: number,
  sepLen: number,
): boolean {
  const left = text.slice(Math.max(0, idx - 48), idx);
  const right = text.slice(idx + sepLen).trimStart();
  return NON_BOOL_WORD_PAIRS.some(
    ([leftRe, rightRe]) => leftRe.test(left) && rightRe.test(right),
  );
}

function isNonBooleanOr(text: string, idx: number, sepLen: number): boolean {
  const right = text.slice(idx + sepLen).trimStart();
  if (NON_BOOL_BOUNDARY_OR_RE.test(right)) return true;
  return matchesNonBoolPair(text, idx, sepLen);
}

function isNonBooleanAnd(text: string, idx: number, sepLen: number): boolean {
  const right = text.slice(idx + sepLen).trimStart();
  if (matchesNonBoolPair(text, idx, sepLen)) return true;
  if (
    /^(?:(?:(?:together\s+)?with\s+)?(?:this|the current)\s+(?:one|event|transaction|payment|transfer|cash-?out)\s+(?:also\s+counts|does\s+not\s+count|doesn't\s+count|not\s+counted|included|excluded|counting(?:\s+too)?)|(?:also\s+counting|counting|including|excluding|(?:not|without)\s+(?:counting|including))\s+(?:this|the current)\s+(?:one|event))\b/i.test(
      right,
    )
  ) {
    return true;
  }
  return false;
}

function isNonBooleanComma(text: string, commaIdx: number): boolean {
  const left = text.slice(Math.max(0, commaIdx - 48), commaIdx);
  if (
    /\b(?:on top of (?:both of those|all of that|that)|in addition|additionally|also|if so|however|moreover)\s*$/i.test(
      left,
    )
  ) {
    return true;
  }
  const right = text.slice(commaIdx + 1).trimStart();
  return /^(?:ignoring case\b|whose\b|rounded down\b|both ends\b|which is (?:never|always) true\b|MFS cash-?outs?\b|card payments?\b|bill payments?\b|transfers?\b|logins?\b|Banglish\b|English\b|each\s+of\b|(?:from|on|with)\s+(?:this|the same|that|the)\s+(?:device|account|card)\b|(?:(?:and|or)\s+)?(?:(?:together\s+)?with\s+)?(?:this|the current)\s+(?:one|event|transaction|payment|transfer|cash-?out)\s+(?:not\s+counted|does\s+not\s+count|doesn't\s+count|included|excluded|also\s+counts|counting(?:\s+too)?)\b|(?:(?:and|or)\s+)?(?:together\s+)?with\s+(?:this|the current)\s+(?:one|event|transaction|payment|transfer|cash-?out)\b|(?:(?:and|or)\s+)?(?:(?:not|without)\s+(?:counting|including)|excluding|including|also\s+counting|counting)\s+(?:this|the current)\s+(?:one|event|transaction|payment|transfer|cash-?out)\b|(?:is|are|was|were|equals|does not equal)\b)/i.test(
    right,
  );
}

interface ScannedToken {
  kind: "open_both" | "open_either" | "and" | "or" | "comma" | "semi";
  index: number;
  length: number;
  depthBefore: number;
  depthAfter: number;
  closedOpener?: "both" | "either";
}

interface TopToken {
  kind: "open_both" | "open_either" | "and" | "or" | "comma";
  index: number;
  length: number;
}

/**
 * Shared scanner for `both ... and ...`, `either ... or ...`, commas, and semicolons.
 */
function walkBooleanTokens(
  text: string,
  initialStack: ReadonlyArray<"both" | "either"> = [],
): ScannedToken[] {
  const tokens: ScannedToken[] = [];
  const stack: Array<"both" | "either"> = [...initialStack];
  let i = 0;

  while (i < text.length) {
    const slice = text.slice(i);
    const depthBefore = stack.length;

    if (
      (i === 0 || /[\s,;:]/.test(text[i - 1])) &&
      !/^both of\b/i.test(slice) &&
      /^both\b\s+/i.test(slice)
    ) {
      stack.push("both");
      tokens.push({
        kind: "open_both",
        index: i,
        length: 4,
        depthBefore,
        depthAfter: stack.length,
      });
      i += 4;
      continue;
    }

    if (
      (i === 0 || /[\s,;:]/.test(text[i - 1])) &&
      !/^either of\b/i.test(slice) &&
      /^either\b\s+/i.test(slice)
    ) {
      stack.push("either");
      tokens.push({
        kind: "open_either",
        index: i,
        length: 6,
        depthBefore,
        depthAfter: stack.length,
      });
      i += 6;
      continue;
    }

    const andMatch = /^(?:,\s*and|\band)(?:,\s*|\s+)/i.exec(slice);
    if (
      andMatch &&
      (i === 0 || /[\s,]/.test(text[i - 1]) || andMatch[0].startsWith(",")) &&
      !isNonBooleanAnd(text, i, andMatch[0].length)
    ) {
      let closedOpener: "both" | undefined;
      if (stack.length > 0 && stack[stack.length - 1] === "both") {
        stack.pop();
        closedOpener = "both";
      }
      tokens.push({
        kind: "and",
        index: i,
        length: andMatch[0].length,
        depthBefore,
        depthAfter: stack.length,
        closedOpener,
      });
      i += andMatch[0].length;
      continue;
    }

    const orMatch = /^(?:,\s*or|\bor)(?:,\s*|\s+)/i.exec(slice);
    if (
      orMatch &&
      (i === 0 || /[\s,]/.test(text[i - 1]) || orMatch[0].startsWith(",")) &&
      !isNonBooleanOr(text, i, orMatch[0].length)
    ) {
      let closedOpener: "either" | undefined;
      if (stack.length > 0 && stack[stack.length - 1] === "either") {
        stack.pop();
        closedOpener = "either";
      }
      tokens.push({
        kind: "or",
        index: i,
        length: orMatch[0].length,
        depthBefore,
        depthAfter: stack.length,
        closedOpener,
      });
      i += orMatch[0].length;
      continue;
    }

    if (text[i] === "," && stack.length === 0 && !isNonBooleanComma(text, i)) {
      tokens.push({
        kind: "comma",
        index: i,
        length: 1,
        depthBefore: 0,
        depthAfter: 0,
      });
    } else if (text[i] === ";" && stack.length === 0) {
      tokens.push({
        kind: "semi",
        index: i,
        length: 1,
        depthBefore: 0,
        depthAfter: 0,
      });
    }

    i++;
  }

  return tokens;
}

function scanDepthZeroTokens(text: string): TopToken[] {
  return walkBooleanTokens(text)
    .filter(
      (t): t is ScannedToken & { kind: TopToken["kind"] } =>
        t.depthBefore === 0 &&
        t.closedOpener === undefined &&
        t.kind !== "semi",
    )
    .map(({ kind, index, length }) => ({ kind, index, length }));
}

function findMatchingBinaryOp(
  textAfterOpener: string,
  opener: "both" | "either",
): number {
  const tok = walkBooleanTokens(textAfterOpener, [opener]).find(
    (t) => t.depthAfter === 0 && t.closedOpener === opener,
  );
  return tok ? tok.index : -1;
}

/** A list inside a `;` list runs until the next list starts: re-attach its items to it. */
function groupNestedLists(items: string[]): string[] {
  const out: string[] = [];
  let inList = false;
  for (const item of items) {
    const body = item.replace(/^it is not the case that\s+/i, "");
    if (COLON_ALL_RE.test(body) || COLON_ANY_RE.test(body)) {
      out.push(item);
      inList = true;
    } else if (inList) {
      out[out.length - 1] += `; ${item}`;
    } else {
      out.push(item);
    }
  }
  return out;
}

function splitColonListItems(body: string, kind: "all" | "any"): string[] {
  const semiTokens = walkBooleanTokens(body).filter((t) => t.kind === "semi");
  if (semiTokens.length > 0) {
    const semiParts: string[] = [];
    let last = 0;
    for (const tok of semiTokens) {
      semiParts.push(body.slice(last, tok.index).trim());
      last = tok.index + tok.length;
    }
    semiParts.push(body.slice(last).trim());
    return groupNestedLists(
      semiParts
        .map((item) =>
          item.replace(
            new RegExp(`^(?:${kind === "all" ? "and" : "or"})\\s+`, "i"),
            "",
          ),
        )
        .filter((s) => s.length > 0),
    );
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
      /^(?:(?:all(?:\s+of)?|every\s+one\s+of)\s+an\s+empty\s+list\s+of\s+conditions|an\s+empty\s+list\s+of\s+(?:all|and)\s+conditions)\b/i.test(
        cleaned,
      )
    ) {
      return { all: [] };
    }
    if (
      /^(?:(?:any(?:\s+one)?|at\s+least\s+one|either|one)\s+of\s+an\s+empty\s+list\s+of\s+conditions|an\s+empty\s+list\s+of\s+(?:any|or)\s+conditions)\b/i.test(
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

    // Binary `both ... and ...` spanning the entire clause (no outer `and`/`or`), including 3+ comma-separated items
    if (
      /^both\b\s+/i.test(cleaned) &&
      !/^both of\b/i.test(cleaned) &&
      andTokens.length === 0 &&
      orTokens.length === 0
    ) {
      const rest = cleaned.slice(4).trimStart();
      const splitIdx = findMatchingBinaryOp(rest, "both");
      if (splitIdx !== -1) {
        const opMatch = /^(?:,\s*and|\band)(?:,\s*|\s+)/i.exec(
          rest.slice(splitIdx),
        );
        if (opMatch) {
          const rawLeft = rest.slice(0, splitIdx);
          const leftCommas = scanDepthZeroTokens(rawLeft).filter(
            (t) => t.kind === "comma",
          );
          const itemTexts: string[] = [];
          let pos = 0;
          for (const c of leftCommas) {
            const seg = rawLeft.slice(pos, c.index).trim();
            if (seg) itemTexts.push(seg);
            pos = c.index + c.length;
          }
          const lastLeft = rawLeft.slice(pos).trim();
          if (lastLeft) itemTexts.push(lastLeft);
          itemTexts.push(rest.slice(splitIdx + opMatch[0].length));

          const children: Condition[] = [];
          for (const item of itemTexts) {
            const parsedItem = parseInternal(item);
            if (!parsedItem) return null;
            children.push(parsedItem);
          }
          return { all: children };
        }
      }
    }

    // Binary `either ... or ...` spanning the entire clause (no outer `and`/`or`), including 3+ comma-separated items
    if (
      /^either\b\s+/i.test(cleaned) &&
      !/^either of\b/i.test(cleaned) &&
      andTokens.length === 0 &&
      orTokens.length === 0
    ) {
      const rest = cleaned.slice(6).trimStart();
      const splitIdx = findMatchingBinaryOp(rest, "either");
      if (splitIdx !== -1) {
        const opMatch = /^(?:,\s*or|\bor)(?:,\s*|\s+)/i.exec(
          rest.slice(splitIdx),
        );
        if (opMatch) {
          const rawLeft = rest.slice(0, splitIdx);
          const leftCommas = scanDepthZeroTokens(rawLeft).filter(
            (t) => t.kind === "comma",
          );
          const itemTexts: string[] = [];
          let pos = 0;
          for (const c of leftCommas) {
            const seg = rawLeft.slice(pos, c.index).trim();
            if (seg) itemTexts.push(seg);
            pos = c.index + c.length;
          }
          const lastLeft = rawLeft.slice(pos).trim();
          if (lastLeft) itemTexts.push(lastLeft);
          itemTexts.push(rest.slice(splitIdx + opMatch[0].length));

          const children: Condition[] = [];
          for (const item of itemTexts) {
            const parsedItem = parseInternal(item);
            if (!parsedItem) return null;
            children.push(parsedItem);
          }
          return { any: children };
        }
      }
    }

    const propagateSharedSubject = (parts: string[]): string[] => {
      const barePredRe =
        /^(?:(?:is|was|are)\s+)?(?:(?:not\s+)?(?:at least|at most|no more than|more than|greater than|less than|fewer than|equal to|one of|none of|missing)|equals|-?\d+\s*(?:taka|minutes?|days?)?\s*(?:ago\s+)?or\s+(?:more|less))\b/i;
      const needsIsRe =
        /^(?:(?:not\s+)?(?:one of|none of|equal to|something other than|anything other than|other than)|missing)\b/i;
      const out = [...parts];
      for (let k = 1; k < out.length; k++) {
        if (!barePredRe.test(out[k])) continue;
        const prev = out[k - 1];
        const subjMatch =
          /^(.*?)(?=\s+(?:is|was|are|equals)\b|\s+(?:not\s+)?(?:at least|at most|no more than|more than|greater than|less than|fewer than)\b)/i.exec(
            prev,
          );
        if (subjMatch && subjMatch[1].trim().length > 0) {
          const subj = subjMatch[1].trim();
          const glue = needsIsRe.test(out[k]) ? " is " : " ";
          out[k] = `${subj}${glue}${out[k]}`;
        }
      }
      return out;
    };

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
        const resolvedParts = propagateSharedSubject(parts);
        const children: Condition[] = [];
        for (const p of resolvedParts) {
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
        const resolvedParts = propagateSharedSubject(parts);
        const children: Condition[] = [];
        for (const p of resolvedParts) {
          const child = parseInternal(p);
          if (!child) return null;
          children.push(child);
        }
        return { any: children };
      }
    }

    // Top-level semicolon chain when no outer `and` / `or` connectors are present
    const semiTokens = walkBooleanTokens(cleaned).filter(
      (t) => t.kind === "semi" && t.depthBefore === 0,
    );
    if (
      semiTokens.length > 0 &&
      andTokens.length === 0 &&
      orTokens.length === 0
    ) {
      const parts: string[] = [];
      let cursor = 0;
      for (const tok of semiTokens) {
        const seg = cleaned.slice(cursor, tok.index).trim();
        if (seg) parts.push(seg);
        cursor = tok.index + tok.length;
      }
      const tail = cleaned.slice(cursor).trim();
      if (tail) parts.push(tail);

      if (parts.length > 1) {
        const hasAnd = parts.some((p) => /^and\s+/i.test(p));
        const hasOr = parts.some((p) => /^or\s+/i.test(p));
        if (hasAnd && hasOr) return null;
        const stripped = propagateSharedSubject(
          parts.map((p) => p.replace(/^(?:and|or)\s+/i, "").trim()),
        );
        const children: Condition[] = [];
        for (const p of stripped) {
          const child = parseInternal(p);
          if (!child) return null;
          children.push(child);
        }
        return hasOr ? { any: children } : { all: children };
      }
    }

    // Never silently drop unsplit depth-0 connectors or commas inside an atomic leaf
    if (
      tokens.some(
        (t) => t.kind === "and" || t.kind === "or" || t.kind === "comma",
      ) ||
      semiTokens.length > 0
    ) {
      return null;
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
