import { restoreQuoteToken } from "./outcome-parser";
import type { Condition, LeafCondition, Operator } from "./types";

const ENUM_PHRASE_MAP: ReadonlyArray<[RegExp, string]> = [
  [/^NPSB$/i, "NPSB"],
  [/^BEFTN$/i, "BEFTN"],
  [/^RTGS$/i, "RTGS"],
  [/^INTERNAL$/i, "INTERNAL"],
  [/^ONLINE$/i, "ONLINE"],
  [/^(?:POS|point of sale)$/i, "POS"],
  [/^FRAUD$/i, "FRAUD"],
  [/^LEGIT$/i, "LEGIT"],
  [/^(?:STUDENTS?|student customers?)$/i, "STUDENT"],
  [/^(?:SALARIED|salaried customers?)$/i, "SALARIED"],
  [/^(?:BUSINESS|business customers?)$/i, "BUSINESS"],
  [/^(?:ELDERLY|elderly customers?)$/i, "ELDERLY"],
  [
    /^(?:EXPAT_FAMILY|EXPAT FAMILY|expat[_ ]family customers?)$/i,
    "EXPAT_FAMILY",
  ],
  [/^(?:GENERAL|general customers?)$/i, "GENERAL"],
  [/^18-25$/i, "18-25"],
  [/^26-35$/i, "26-35"],
  [/^36-45$/i, "36-45"],
  [/^46-59$/i, "46-59"],
  [/^60\+$/i, "60+"],
  [/^(?:LOGIN|logins?)$/i, "LOGIN"],
  [/^(?:DEVICE_CHANGE|device changes?)$/i, "DEVICE_CHANGE"],
  [/^(?:SIM_SWAP|SIM swaps?)$/i, "SIM_SWAP"],
  [/^(?:PASSWORD_RESET|password resets?)$/i, "PASSWORD_RESET"],
  [/^(?:BENEFICIARY_ADD|beneficiary adds?)$/i, "BENEFICIARY_ADD"],
  [/^(?:TRANSFER|transfers?)$/i, "TRANSFER"],
  [/^(?:MFS_CASHOUT|MFS cash-?outs?)$/i, "MFS_CASHOUT"],
  [/^(?:CARD_TXN|card payments?)$/i, "CARD_TXN"],
  [/^(?:BILL_PAY|bill payments?)$/i, "BILL_PAY"],
  [/^(?:SALARY_CREDIT|salary credits?)$/i, "SALARY_CREDIT"],
  [/^(?:REMITTANCE_IN|incoming remittances?)$/i, "REMITTANCE_IN"],
  [/^(?:ANALYST_VERDICT|analyst verdicts?)$/i, "ANALYST_VERDICT"],
];

function parseTypedValue(
  rawToken: string,
  quotes: readonly string[],
): { ok: true; value: unknown } | { ok: false } {
  // Rule Language 1.7: "Taka" or "minutes" may follow a number.
  const tok = rawToken
    .trim()
    .replace(/^(-?\d+)\s+(?:Taka|minutes?|days?)$/i, "$1");
  if (!tok) return { ok: false };

  const numTyped = /^the number\s+(-?\d+)$/i.exec(tok);
  if (numTyped) return { ok: true, value: Number(numTyped[1]) };

  const strTyped = /^the string\s+(__Q\d+__)$/i.exec(tok);
  if (strTyped) {
    const q = restoreQuoteToken(strTyped[1], quotes);
    return q !== null ? { ok: true, value: q } : { ok: false };
  }

  const qVal = restoreQuoteToken(tok, quotes);
  if (qVal !== null) return { ok: true, value: qVal };

  if (/^true$/i.test(tok)) return { ok: true, value: true };
  if (/^false$/i.test(tok)) return { ok: true, value: false };
  if (/^null$/i.test(tok)) return { ok: true, value: null };
  if (/^-?\d+$/.test(tok)) return { ok: true, value: Number(tok) };

  const cleaned = tok.replace(/^(?:a|an|the)\s+/i, "").trim();
  for (const [re, enumVal] of ENUM_PHRASE_MAP) {
    if (re.test(cleaned)) return { ok: true, value: enumVal };
  }

  return { ok: false };
}

function parseValueList(
  rhs: string,
  quotes: readonly string[],
): { ok: true; values: unknown[] } | { ok: false } {
  const cleaned = rhs.trim().replace(/^:\s*/, "").replace(/\.+$/, "").trim();
  if (!cleaned) return { ok: false };

  const items: unknown[] = [];
  const rawParts = cleaned
    .split(/\s*,\s*(?:or|and)\s+|\s*,\s*|\s+(?:or|and)\s+/i)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);

  if (rawParts.length === 0) return { ok: false };
  for (const part of rawParts) {
    const parsed = parseTypedValue(part, quotes);
    if (!parsed.ok) return { ok: false };
    items.push(parsed.value);
  }
  return { ok: true, values: items };
}

interface ExtractedModifiers {
  text: string;
  windowMinutes?: number;
  includeCurrent?: boolean;
  hasFailedLogin: boolean;
  hasSuccessLogin: boolean;
  hasAmountGte10000: boolean;
  hasAmountLte100: boolean;
  hasNewPayeeFilter: boolean;
}

function stripInclusionModifier(
  text: string,
  phraseRe: RegExp,
): { text: string; matched: boolean } {
  const parenWrapped = new RegExp(
    `\\(\\s*(?:and\\s+)?${phraseRe.source}\\s*\\)`,
    "i",
  );
  if (parenWrapped.test(text)) {
    return { text: text.replace(parenWrapped, " "), matched: true };
  }
  const commaWrapped = new RegExp(
    `,\\s*(?:and\\s+)?${phraseRe.source}(?:\\s*,|(?=\\s*$))`,
    "i",
  );
  if (commaWrapped.test(text)) {
    return { text: text.replace(commaWrapped, " "), matched: true };
  }
  if (phraseRe.test(text)) {
    return { text: text.replace(phraseRe, " "), matched: true };
  }
  return { text, matched: false };
}

function extractModifiers(clause: string): ExtractedModifiers {
  let text = clause
    .replace(/,\s*which is (?:never|always) true\s*$/i, "")
    .trim();

  let includeCurrent: boolean | undefined;
  const excPhraseRe =
    /\b(?:(?:not\s+counting|excluding|without\s+counting|(?:not|without)\s+including)\s+(?:this|the current)\s+(?:one|event|transaction|payment|transfer|cash-?out)|(?:with\s+)?(?:this|the current)\s+(?:one|event|transaction|payment|transfer|cash-?out)\s+(?:not\s+counted|excluded|does\s+not\s+count|doesn't\s+count|is\s+not\s+(?:counted|included)))\b/i;
  const excRes = stripInclusionModifier(text, excPhraseRe);
  if (excRes.matched) {
    includeCurrent = false;
    text = excRes.text;
  } else {
    const incPhraseRe =
      /\b(?:(?:including|also\s+counting)\s+(?:this|the current)\s+(?:one|event|transaction|payment|transfer|cash-?out)(?:\s+too)?|(?:together\s+)?with\s+(?:this|the current)\s+(?:one|event|transaction|payment|transfer|cash-?out)(?:\s+(?:too|also\s+counts|included|counted|counting(?:\s+too)?))?|(?:this|the current)\s+(?:one|event|transaction|payment|transfer|cash-?out)\s+(?:also\s+counts|(?:also\s+)?included|counted(?:\s+too)?|counting(?:\s+too)?)|counting\s+(?:this|the current)\s+(?:one|event|transaction|payment|transfer|cash-?out)(?:\s+too)?)\b/i;
    const incRes = stripInclusionModifier(text, incPhraseRe);
    if (incRes.matched) {
      includeCurrent = true;
      text = incRes.text;
    }
  }

  let windowMinutes: number | undefined;
  const windowPatterns = [
    /\b(?:in|during|over|across|within)\s+(?:the\s+)?(?:(?:last|past|preceding|previous)\s+)?(\d+)(?:\s*minutes?|-minute(?:\s+window)?)(?:\s+before\s+(?:this|the)\s+(?:\w+))?(?:\s*\([^)]*\))?/i,
  ];
  for (const re of windowPatterns) {
    const m = re.exec(text);
    if (m) {
      windowMinutes = Number(m[1]);
      text = text.replace(re, " ");
      break;
    }
  }

  let hasFailedLogin = false;
  const failedRe =
    /\bfailed\s+(?:to\s+log\s*in|logging\s*in|logins?)\b|\bunsuccessful\s+log\s*ins?\b|\blog\s*ins?\b[^,.;]*\b(?:that|which)\s+(?:failed|did not (?:work|succeed)|didn't (?:work|succeed))\b|\bwhose (?:event\.)?success (?:equals|is equal to|is) false\b/i;
  if (
    windowMinutes !== undefined ||
    /\bminutes?\b|\bsince\b|\bago\b/i.test(text)
  ) {
    if (failedRe.test(text)) {
      hasFailedLogin = true;
      text = text.replace(
        /\bwhose (?:event\.)?success (?:equals|is equal to|is) false\b/gi,
        " ",
      );
    }
  }

  let hasSuccessLogin = false;
  const successRe =
    /\bsuccessful\s+log\s*ins?\b|\blog(?:ged)?\s*in\s+successfully\b|\bsucceeded\s+(?:in\s+)?logging\s*in\b|\blog\s*ins?\b[^,.;]*\b(?:that|which)\s+(?:worked|succeeded)\b|\bwhose (?:event\.)?success (?:equals|is equal to|is) true\b/i;
  if (
    windowMinutes !== undefined ||
    /\bminutes?\b|\bsince\b|\bago\b/i.test(text)
  ) {
    if (successRe.test(text)) {
      hasSuccessLogin = true;
      text = text.replace(
        /\bwhose (?:event\.)?success (?:equals|is equal to|is) true\b/gi,
        " ",
      );
    }
  }

  let hasAmountGte10000 = false;
  if (/\bdevice\b/i.test(text) && windowMinutes !== undefined) {
    const bigInline =
      /\bwhose (?:event\.)?amount is (?:at least 10000|10000 (?:taka )?or more)\b|,?\s*(?:each\s+)?(?:of |for )?(?:at least\s+10000(?:\s+taka)?|10000\s*(?:taka\s+)?or\s+more)(?:\s*,)?(?=\s+(?:(?:made|sent|done|placed)\s+)?(?:from|of|on|by|using|via|with)\s+(?:this|the same|that|the)\s+device\b|\s+(?:in|during|over|within)\s+|\s+(?:is|are|was)\b|\s*$)/i;
    if (
      /\(\s*(?:each\s+)?(?:of\s+|for\s+)?(?:at least\s+10000(?:\s+taka)?|10000\s*(?:taka\s+)?or\s+more)\s*\)/i.test(
        text,
      )
    ) {
      hasAmountGte10000 = true;
      text = text.replace(
        /\(\s*(?:each\s+)?(?:of\s+|for\s+)?(?:at least\s+10000(?:\s+taka)?|10000\s*(?:taka\s+)?or\s+more)\s*\)/i,
        " ",
      );
    }
    if (bigInline.test(text)) {
      hasAmountGte10000 = true;
      text = text.replace(bigInline, " ");
    }
  }

  let hasAmountLte100 = false;
  if (/\bcard\b/i.test(text) && windowMinutes !== undefined) {
    const smallStripRe =
      /\(\s*(?:each\s+)?(?:of\s+|for\s+)?(?:(?:at most|no more than)\s+100(?:\s+taka)?|100\s*(?:taka\s+)?or\s+less)\s*\)|\bwhose\s+(?:event\.)?amount\s+is\s+(?:(?:at most|no more than)\s+100(?:\s+taka)?|100\s*(?:taka\s+)?or\s+less)\b|,?\s*(?:each\s+)?(?:of|for)\s+(?:(?:at most|no more than)\s+100(?:\s+taka)?|100\s*(?:taka\s+)?or\s+less)(?:\s*,)?/i;
    if (smallStripRe.test(text)) {
      hasAmountLte100 = true;
      text = text.replace(smallStripRe, " ");
    } else if (/\bsmall\b/i.test(text)) {
      hasAmountLte100 = true;
    }
  }

  let hasNewPayeeFilter = false;
  const newPayeeInline =
    /\bwhose (?:\w+\s+)*first.?seen(?:\s+date)? is missing or null\b|\bto (?:a |an )?(?:new )?(?:payees?|counterpart(?:y|ies)) (?:(?:that |whom |who )?(?:they|the customer|this customer) (?:have|has|had) )?(?:never|not) paid before\b|\bto (?:new|first-time) (?:payees?|counterpart(?:y|ies))\b/i;
  if (
    windowMinutes !== undefined &&
    /\bsum\b|\btotal\b/i.test(text) &&
    newPayeeInline.test(text)
  ) {
    hasNewPayeeFilter = true;
    text = text.replace(newPayeeInline, " ");
  }

  text = text
    .replace(/\(\s*both ends of the window included\s*\)/gi, " ")
    .replace(/\s+/g, " ")
    .trim();

  return {
    text,
    windowMinutes,
    includeCurrent,
    hasFailedLogin,
    hasSuccessLogin,
    hasAmountGte10000,
    hasAmountLte100,
    hasNewPayeeFilter,
  };
}

interface ExtractedPredicate {
  subject: string;
  op: Operator;
  value?: unknown;
}

function tryImplicitCondition(
  text: string,
  mods: ExtractedModifiers,
): LeafCondition | null {
  if (
    /\b(?:is one of|is none of|contains any of|is missing|is null or missing|is missing or null|is not equal to|is something other than|is anything other than|does not equal|is other than|is equal to|equals)\b|\b(?:is|was)\s+(?:true|false|null|the\s+(?:number|string)|__Q\d+__|-?\d+\b(?!-|(?:\s*(?:\+|or\s+(?:more|older)))(?=$|[\s,;.)])))/i.test(
      text,
    )
  ) {
    return null;
  }

  const isNegatedEnum =
    /\b(?:is not|isn't|was not|wasn't|not\s+(?:aged|in|sent|from|used|made|an?|the))\b/i.test(
      text,
    );
  const enumOp: Operator = isNegatedEnum ? "neq" : "eq";

  // Age band plain phrases (must run BEFORE boundary extraction!)
  if (
    /\b(?:aged|age(?: band)? is|in the)\s+60\s*(?:\+|or more|or older)(?=$|[\s,;.)])|\b60\+\s+age band\b|\bcustomer\s+is\s+(?:not\s+)?60\s*(?:\+|or more|or older)(?=$|[\s,;.)])/i.test(
      text,
    )
  ) {
    return { fact: "event.customer.age_band", op: enumOp, value: "60+" };
  }
  for (const band of ["18-25", "26-35", "36-45", "46-59"] as const) {
    if (
      new RegExp(
        `\\b(?:aged|age(?: band)? is|in the)\\s+${band}\\b|\\b${band}\\s+age band\\b`,
        "i",
      ).test(text)
    ) {
      return { fact: "event.customer.age_band", op: enumOp, value: band };
    }
  }

  // Only match implicit enum/boolean when there is NO boundary/window operator in the text
  const hasExplicitOp =
    /\b(?:at least|at most|no more than|more than|greater than|less than|fewer than)\b|\bor (?:more|less)\b/i.test(
      text,
    );
  if (hasExplicitOp || mods.windowMinutes !== undefined) return null;

  if (
    /\b(?:already paid (?:this payee )?before|(?:have|has) paid before|(?:has|have) been paid by (?:this|the) customer before|existing payee|(?:payee|counterparty)\s+(?:is not|isn't)\s+(?:a\s+)?new(?:\s+payee)?|not a new payee)\b/i.test(
      text,
    )
  ) {
    return { fact: "counterparty.is_new", op: "eq", value: false };
  }
  if (
    /\b(?:(?:never|has not|hasn't|had not|hadn't)\s+paid\s+(?:(?:this|the|that|a)\s+(?:payee|counterparty)\s+)?before|never been paid by (?:this|the) customer(?: before)?|payee is new|new payee)\b/i.test(
      text,
    ) &&
    !/\bdays\b/i.test(text)
  ) {
    return { fact: "counterparty.is_new", op: "eq", value: true };
  }

  if (
    /\bconfirmed\s+(?:(?:this|the|that)\s+(?:payee|counterparty)\s+)?(?:as\s+(?:a\s+)?)?fraud(?:ster)?\b|\bconfirmed\s+fraud(?:ster)?\b/i.test(
      text,
    )
  ) {
    const negated =
      /\b(?:not|never|hasn't|has not|isn't|is not|wasn't|was not)\b/i.test(
        text,
      );
    return { fact: "counterparty.confirmed_fraud", op: "eq", value: !negated };
  }

  if (
    /\b(?:from|in|matches|at|outside|away from|come from|comes from|(?:was )?made in|happened in|occurred in)\s+the customer'?s (?:home|usual) (?:city|district|geo|location)\b|\bgeo is home\b/i.test(
      text,
    )
  ) {
    const negated =
      /\b(?:not\s+(?:from|at|in|matching)|does not|doesn't|did not|didn't|isn't|is not|wasn't|was not|outside|away from|different from)\b/i.test(
        text,
      );
    return { fact: "txn.geo_is_home", op: "eq", value: !negated };
  }
  if (/\bnot from the customer'?s (?:home|usual)\b/i.test(text)) {
    return { fact: "txn.geo_is_home", op: "eq", value: false };
  }

  // Rails
  const railOp: Operator = /\b(?:not|isn't|wasn't)\b/i.test(text)
    ? "neq"
    : "eq";
  if (/\b(?:sent\s+)?(?:by|over|via)\s+RTGS\b|\bRTGS transfer\b/i.test(text)) {
    return { fact: "event.rail", op: railOp, value: "RTGS" };
  }
  if (/\b(?:sent\s+)?(?:by|over|via)\s+NPSB\b|\bNPSB transfer\b/i.test(text)) {
    return { fact: "event.rail", op: railOp, value: "NPSB" };
  }
  if (
    /\b(?:sent\s+)?(?:by|over|via)\s+BEFTN\b|\bBEFTN transfer\b/i.test(text)
  ) {
    return { fact: "event.rail", op: railOp, value: "BEFTN" };
  }
  if (/\binternal transfer\b|\bover INTERNAL\b/i.test(text)) {
    return { fact: "event.rail", op: railOp, value: "INTERNAL" };
  }

  // Customer segment
  const segMap: ReadonlyArray<[RegExp, string]> = [
    [
      /\belderly customers?\b|\bcustomer is (?:not )?(?:an? )?elderly\b|\b(?:in the )?elderly segment\b/i,
      "ELDERLY",
    ],
    [
      /\bstudent customers?\b|\bcustomer is (?:not )?(?:a )?student\b|\b(?:in the )?student segment\b/i,
      "STUDENT",
    ],
    [
      /\bsalaried customers?\b|\bcustomer is (?:not )?salaried\b|\b(?:in the )?salaried segment\b/i,
      "SALARIED",
    ],
    [
      /\bbusiness customers?\b|\bcustomer is (?:not )?(?:a )?business\b|\b(?:in the )?business segment\b/i,
      "BUSINESS",
    ],
    [
      /\bexpat family customers?\b|\bexpat_family\b|\bcustomer is (?:not )?(?:an? )?expat[ _]family\b|\b(?:in the )?expat[ _]family segment\b/i,
      "EXPAT_FAMILY",
    ],
    [
      /\bgeneral customers?\b|\bcustomer is (?:not )?general\b|\b(?:in the )?general segment\b/i,
      "GENERAL",
    ],
  ];
  for (const [re, seg] of segMap) {
    if (re.test(text)) {
      return { fact: "event.customer.segment", op: enumOp, value: seg };
    }
  }

  // Entry mode
  if (
    /\bonline card payment\b|\b(?:used|made|done|paid) online\b|\bonline entry mode\b/i.test(
      text,
    )
  ) {
    return { fact: "event.entry_mode", op: enumOp, value: "ONLINE" };
  }
  if (
    /\bpoint of sale\b|\bPOS card payment\b|\b(?:used|made|done|paid) at POS\b/i.test(
      text,
    )
  ) {
    return { fact: "event.entry_mode", op: enumOp, value: "POS" };
  }

  // Login success/fail (non-windowed)
  if (
    /\b(?:the )?log\s*in (?:failed|did not (?:work|succeed)|didn't (?:work|succeed)|was unsuccessful|was not successful)\b|\b(?:this|it)\s+is\s+(?:a\s+failed|an\s+unsuccessful)\s+log\s*in\b/i.test(
      text,
    )
  ) {
    return { fact: "event.success", op: "eq", value: false };
  }
  if (
    /\b(?:the )?log\s*in (?:worked|succeeded|was successful)\b|\b(?:this|it)\s+is\s+a\s+successful\s+log\s*in\b/i.test(
      text,
    )
  ) {
    return { fact: "event.success", op: "eq", value: true };
  }

  // Bare event type ("it's a transfer", "it is not a transfer", "the event is not a card payment")
  const bareTypeRe =
    /^(?:it(?:'s|\s+is)|the event is|this is)\s+(not\s+)?(?:a |an )?(transfer|MFS cash-?out|card payment|bill payment|login|SIM swap|device change|password reset|beneficiary add|salary credit|incoming remittance|analyst verdict)$/i;
  const bt = bareTypeRe.exec(text.trim());
  if (bt) {
    const mapped = parseTypedValue(bt[2], []);
    if (mapped.ok) {
      return {
        fact: "event.type",
        op: bt[1] ? "neq" : "eq",
        value: mapped.value,
      };
    }
  }

  return null;
}

const VERB_PREP_SRC =
  "(?:was paid by|is paid by|came from|comes from|was made in|happened in|occurred in|sells|(?:was\\s+)?reset\\s+(?:by|via|using|with))";
const IN_OR_NOT_IN_LIST_RE = new RegExp(
  `\\b(is|${VERB_PREP_SRC})\\s+(none|one) of(?:\\s+(?:these|the following))?(?:\\s+(?:values|items))?\\s*:?\\s*(.+)$`,
  "i",
);
const VERB_NEQ_RE = new RegExp(
  `\\b(${VERB_PREP_SRC})\\s+(?:something other than|anything other than|other than)\\s+`,
  "i",
);
const VERB_EQ_RE = new RegExp(`\\b(${VERB_PREP_SRC})\\s+`, "i");

function findRightmostTypedMatch(
  text: string,
  opRe: RegExp,
  op: Operator,
  quotes: readonly string[],
  preservePrefixGroup = false,
): ExtractedPredicate | null {
  const globalRe = new RegExp(opRe.source, "gi");
  const matches = [...text.matchAll(globalRe)];
  for (let i = matches.length - 1; i >= 0; i--) {
    const m = matches[i];
    const idx = m.index ?? 0;
    const rhs = text.slice(idx + m[0].length);
    const val = parseTypedValue(rhs, quotes);
    if (val.ok) {
      const subjectEnd = preservePrefixGroup && m[1] ? idx + m[1].length : idx;
      return {
        subject: text.slice(0, subjectEnd).trim(),
        op,
        value: val.value,
      };
    }
  }
  return null;
}

function extractPredicate(
  text: string,
  quotes: readonly string[],
): ExtractedPredicate | null {
  // 1. Empty lists
  if (/\bis one of an empty list of values\b/i.test(text)) {
    return {
      subject: text
        .replace(/\bis one of an empty list of values.*$/i, "")
        .trim(),
      op: "in",
      value: [],
    };
  }
  if (/\bis none of an empty list of values\b/i.test(text)) {
    return {
      subject: text
        .replace(/\bis none of an empty list of values.*$/i, "")
        .trim(),
      op: "not_in",
      value: [],
    };
  }
  if (/\bcontains any of an empty list\b/i.test(text)) {
    return {
      subject: text.replace(/\bcontains any of an empty list.*$/i, "").trim(),
      op: "contains_any",
      value: [],
    };
  }

  // 2. contains_any
  const caMatch =
    /\bcontains any of(?:\s+these|\s+the following)?(?:,?\s*ignoring case)?\s*:?\s*(.+)$/i.exec(
      text,
    );
  if (caMatch) {
    const tokens = [...caMatch[1].matchAll(/__Q(\d+)__/g)];
    const values = tokens
      .map((m) => restoreQuoteToken(`__Q${m[1]}__`, quotes))
      .filter((v): v is string => v !== null);
    if (values.length === 0) return null;
    return {
      subject: text.slice(0, caMatch.index).trim(),
      op: "contains_any",
      value: values,
    };
  }

  // 3. not_in / in (supports both `is one/none of` and `<verb-prep> one/none of`)
  const listMatch = IN_OR_NOT_IN_LIST_RE.exec(text);
  if (listMatch) {
    const list = parseValueList(listMatch[3], quotes);
    if (!list.ok) return null;
    const prefix = listMatch[1];
    const subjectEnd = /^is$/i.test(prefix)
      ? listMatch.index
      : listMatch.index + prefix.length;
    return {
      subject: text.slice(0, subjectEnd).trim(),
      op: listMatch[2].toLowerCase() === "none" ? "not_in" : "in",
      value: list.values,
    };
  }

  // 4. is_missing
  const missMatch =
    /\b(?:is missing or null|is null or missing|is missing)\s*$/i.exec(text);
  if (missMatch) {
    return {
      subject: text.slice(0, missMatch.index).trim(),
      op: "is_missing",
    };
  }

  // 5. neq
  const neqPred =
    findRightmostTypedMatch(
      text,
      /\b(?:is not equal to|is something other than|is anything other than|does not equal|is other than)\s+/,
      "neq",
      quotes,
    ) ?? findRightmostTypedMatch(text, VERB_NEQ_RE, "neq", quotes, true);
  if (neqPred) return neqPred;

  // 6. Numeric boundary operators — choose rightmost match, preferring longest match on equal end (so `not more than N` beats `more than N`)
  const boundaryPatterns: Array<[RegExp, Operator]> = [
    [
      /\b(?:is |was |are )?not\s+(?:more|greater)\s+than\s+(?:the number\s+)?(-?\d+)\s*(?:taka|minutes?|days?|times?|percent|%)?(?:\s+ago)?\b/gi,
      "lte",
    ],
    [
      /\b(?:is |was |are )?not\s+at\s+least\s+(?:the number\s+)?(-?\d+)\s*(?:taka|minutes?|days?|times?|percent|%)?(?:\s+ago)?\b/gi,
      "lt",
    ],
    [
      /\b(?:is |was |are )?not\s+(?:less|fewer)\s+than\s+(?:the number\s+)?(-?\d+)\s*(?:taka|minutes?|days?|times?|percent|%)?(?:\s+ago)?\b/gi,
      "gte",
    ],
    [
      /\b(?:is |was |are )?not\s+at\s+most\s+(?:the number\s+)?(-?\d+)\s*(?:taka|minutes?|days?|times?|percent|%)?(?:\s+ago)?\b/gi,
      "gt",
    ],
    [
      /\b(?:is |was |are )?(?:the number\s+)?(-?\d+)\s*(?:taka|minutes?|days?|times?|percent|%)?\s*(?:ago\s+)?or more\b/gi,
      "gte",
    ],
    [
      /\b(?:is |was |are )?at least\s+(?:the number\s+)?(-?\d+)\s*(?:taka|minutes?|days?|times?|percent|%)?(?:\s+ago)?\b/gi,
      "gte",
    ],
    [
      /\b(?:is |was |are )?(?:the number\s+)?(-?\d+)\s*(?:taka|minutes?|days?|times?|percent|%)?\s*(?:ago\s+)?or less\b/gi,
      "lte",
    ],
    [
      /\b(?:is |was |are )?(?:no more than|at most)\s+(?:the number\s+)?(-?\d+)\s*(?:taka|minutes?|days?|times?|percent|%)?(?:\s+ago)?\b/gi,
      "lte",
    ],
    [
      /\b(?:is |was |are )?(?:more than|greater than)\s+(?:the number\s+)?(-?\d+)\s*(?:taka|minutes?|days?|times?|percent|%)?(?:\s+ago)?\b/gi,
      "gt",
    ],
    [
      /\b(?:is |was |are )?(?:less than|fewer than)\s+(?:the number\s+)?(-?\d+)\s*(?:taka|minutes?|days?|times?|percent|%)?(?:\s+ago)?\b/gi,
      "lt",
    ],
  ];
  let bestBoundary: {
    index: number;
    end: number;
    op: Operator;
    value: number;
  } | null = null;
  for (const [re, op] of boundaryPatterns) {
    for (const m of text.matchAll(re)) {
      const idx = m.index ?? 0;
      const end = idx + m[0].length;
      if (
        !bestBoundary ||
        end > bestBoundary.end ||
        (end === bestBoundary.end && idx < bestBoundary.index)
      ) {
        bestBoundary = { index: idx, end, op, value: Number(m[1]) };
      }
    }
  }
  if (bestBoundary) {
    const subject =
      `${text.slice(0, bestBoundary.index)} ${text.slice(bestBoundary.end)}`
        .replace(/\s+/g, " ")
        .trim();
    return { subject, op: bestBoundary.op, value: bestBoundary.value };
  }

  // 7. Explicit eq (rightmost match so embedded `is` inside relative clauses does not win)
  const eqWordPred = findRightmostTypedMatch(
    text,
    /\b(?:is equal to|equals|is exactly)\s+/,
    "eq",
    quotes,
  );
  if (eqWordPred) return eqWordPred;

  const eqIsPred = findRightmostTypedMatch(
    text,
    /\b(?:is|was)\s+/,
    "eq",
    quotes,
  );
  if (eqIsPred) return eqIsPred;

  const verbEqPred = findRightmostTypedMatch(
    text,
    VERB_EQ_RE,
    "eq",
    quotes,
    true,
  );
  if (verbEqPred) return verbEqPred;

  const agoMatches = [
    ...text.matchAll(
      /\b(?:the number\s+)?(-?\d+)\s*(?:days?|minutes?|mins?)\s+ago\b/gi,
    ),
  ];
  if (agoMatches.length > 0) {
    const lastAgo = agoMatches[agoMatches.length - 1];
    const idx = lastAgo.index ?? 0;
    const end = idx + lastAgo[0].length;
    const subject = `${text.slice(0, idx)} ${text.slice(end)}`
      .replace(/\s+/g, " ")
      .trim();
    return { subject, op: "eq", value: Number(lastAgo[1]) };
  }

  return null;
}

function resolveWindowedFeature(
  subject: string,
  mods: ExtractedModifiers,
): string | null {
  const w = mods.windowMinutes;
  if (w === undefined) return null;

  const isSum = /\b(?:sum|total(?:\s+amount)?)\b/i.test(subject);
  const isMax = /\b(?:largest|maximum|max)\b/i.test(subject);
  const isDistinct = /\b(?:different|distinct|unique)\b/i.test(subject);

  const isSameAccount = /\b(?:same|this|that|the) account(?:'s)?\b/i.test(
    subject,
  );
  const isExplicitCustomerGroup =
    /\b(?:of|by|for|from)\s+(?:the\s+)?(?:same|this|that)\s+customer\b(?!'s\s+(?:account|card|device))|\bsame\s+customer(?:'s)?\b/i.test(
      subject,
    );
  const isSameCustomer =
    isExplicitCustomerGroup ||
    /\b(?:this|that|the) customer(?:'s)?\b/i.test(subject);
  const isSameDevice =
    /\b(?:same|this|that|of the|on the|from the|from this|on this|to this|with this|with the) device\b/i.test(
      subject,
    );
  const isSameCard = /\b(?:same|this|that|the) card(?:'s)?\b/i.test(subject);
  const isSamePayee =
    /\b(?:same|this|that|the) (?:payee|counterparty|beneficiary)(?:'s)?\b/i.test(
      subject,
    );

  const onlyGroupAllowed = (
    allowed: "account" | "customer" | "card" | "device" | "payee",
  ): boolean => {
    if (
      (allowed !== "account" && isSameAccount) ||
      (allowed !== "card" && isSameCard) ||
      (allowed !== "device" && isSameDevice) ||
      (allowed !== "payee" && isSamePayee)
    ) {
      return false;
    }
    if (allowed !== "customer") {
      const allowedPresent =
        (allowed === "account" && isSameAccount) ||
        (allowed === "card" && isSameCard) ||
        (allowed === "device" && isSameDevice) ||
        (allowed === "payee" && isSamePayee);
      if (allowedPresent ? isExplicitCustomerGroup : isSameCustomer) {
        return false;
      }
    }
    return true;
  };

  const isExclusive = mods.includeCurrent !== true;
  const isInclusive = mods.includeCurrent === true;
  const allowsInclusive = mods.includeCurrent !== false;

  // 1. Outgoing payments family (must check before individual payment types when parenthetical mentions all 4!)
  const mentionsAllOutgoing =
    /\boutgoing payments?\b/i.test(subject) ||
    (/\btransfers?\b/i.test(subject) &&
      /\bMFS cash-?outs?\b/i.test(subject) &&
      /\bcard payments?\b/i.test(subject) &&
      /\bbill payments?\b/i.test(subject));
  if (mentionsAllOutgoing) {
    if (!onlyGroupAllowed("account") || mods.hasNewPayeeFilter) return null;
    if (isSum) {
      if (isInclusive) {
        return w === 30 ? "f.out_sum_30m_inc" : null;
      }
      if (w === 15 || w === 30 || w === 60 || w === 90) {
        return `f.out_sum_${w}m`;
      }
      return null;
    }
    if (!isMax && !isDistinct && isExclusive) {
      if (w === 10 || w === 15 || w === 20 || w === 25 || w === 30) {
        return `f.out_count_${w}m`;
      }
      if (w === 60) return "f.out_cnt_60m";
    }
    return null;
  }

  // 2. Card payments
  if (/\bcard payments?\b|\bcard transactions?\b|\bcard\b/i.test(subject)) {
    if (!onlyGroupAllowed("card")) return null;
    if (isMax) {
      if (w === 120 && allowsInclusive) return "f.card_max_120m";
      if (w === 30 && isExclusive) return "f.card_max_30m";
      return null;
    }
    if (mods.hasAmountLte100 && isExclusive) {
      return w === 10 ? "f.small_card_10m" : null;
    }
    if (!isSum && !isDistinct && isExclusive) {
      if (w === 5) return "f.card_cnt_5m";
      if (w === 10) return "f.card_count_10m";
      if (w === 15) return "f.card_txn_15m";
      if (w === 30) return "f.card_30m";
    }
    return null;
  }

  // 3. MFS cash-outs
  if (
    /\bMFS\b|\bcash-?outs?\b|\bagents?\b/i.test(subject) &&
    !/\bdevice\b/i.test(subject)
  ) {
    if (isDistinct && /\bagent/i.test(subject) && onlyGroupAllowed("account")) {
      return w === 90 && allowsInclusive ? "f.agents_90m" : null;
    }
    if (isMax && onlyGroupAllowed("account") && isExclusive) {
      return w === 45 ? "f.cash_max_45m" : null;
    }
    if (!isSum && !isMax && !isDistinct && isExclusive) {
      if (isSameCustomer && onlyGroupAllowed("customer")) {
        return w === 60 ? "f.cash_count_60m" : null;
      }
      if (isSameAccount && onlyGroupAllowed("account")) {
        return w === 10 ? "f.cashouts_10m" : null;
      }
    }
    return null;
  }

  // 4. Bill payments
  if (/\bbill payments?\b|\bbills\b/i.test(subject) && isExclusive) {
    if (!isSum && !isMax && !isDistinct && onlyGroupAllowed("account")) {
      return w === 20 ? "f.bills_20m" : null;
    }
    return null;
  }

  // 5. Device features
  if (isSameDevice) {
    if (mods.hasAmountGte10000 && isExclusive && onlyGroupAllowed("device")) {
      return w === 60 ? "f.dev_big_60m" : null;
    }
    if (mods.hasFailedLogin && isExclusive && onlyGroupAllowed("device")) {
      return w === 30 ? "f.dev_fail_30m" : null;
    }
    if (
      isDistinct &&
      /\bcustomers?\b|\bpeople\b/i.test(subject) &&
      isExclusive &&
      !isSameAccount &&
      !isSameCard &&
      !isSamePayee
    ) {
      return w === 60 ? "f.dev_people_60m" : null;
    }
    return null;
  }

  // 6. Customer devices / customer amount / failed logins
  if (
    isDistinct &&
    /\bdevices?\b/i.test(subject) &&
    /\blog(?:ged)?\s*in\b|\blogins?\b/i.test(subject) &&
    isExclusive &&
    onlyGroupAllowed("customer")
  ) {
    return w === 60 ? "f.devices_60m" : null;
  }

  if (
    isSum &&
    /\btransfers?\b|\btransferred\b/i.test(subject) &&
    /\blog(?:ged)?\s*in\b|\blogins?\b/i.test(subject) &&
    isExclusive &&
    onlyGroupAllowed("customer")
  ) {
    return w === 60 ? "f.cust_amt_60m" : null;
  }

  if (
    mods.hasFailedLogin &&
    !isSameDevice &&
    isExclusive &&
    onlyGroupAllowed("customer")
  ) {
    if (w === 20 || w === 30 || w === 45 || w === 60) {
      return `f.failed_logins_${w}m`;
    }
    if (w === 25) return "f.failed_25m";
    return null;
  }

  // 7. Transfer / Payee features
  if (
    isSum &&
    mods.hasNewPayeeFilter &&
    isExclusive &&
    onlyGroupAllowed("account")
  ) {
    return w === 90 ? "f.out_new_sum_90m" : null;
  }

  if (
    isMax &&
    /\btransfers?\b/i.test(subject) &&
    isExclusive &&
    onlyGroupAllowed("account")
  ) {
    return w === 60 ? "f.tr_max_60m" : null;
  }

  if (
    isDistinct &&
    isSamePayee &&
    onlyGroupAllowed("payee") &&
    /\baccounts?\b|\bsenders?\b|\bpayers?\b/i.test(subject)
  ) {
    if (w === 15 && allowsInclusive) return "f.senders_15m";
    if (w === 30 && allowsInclusive) return "f.cp_senders_30m";
    if (w === 60) {
      return isInclusive ? "f.senders_to_cp_60m" : "f.payers_60m";
    }
    return null;
  }

  return null;
}

function isDerivedOrOutsideTableSubject(
  subjectLower: string,
  fullLower: string,
): boolean {
  // Non-Keyword-Table derived metrics, scores, lists, and unmapped entity sub-attributes
  if (
    /\b(?:risk|score|rating|watchlist|blocklist|blacklist|sanction|credit|expiry|battery|ip address|proxy|vpn)\b/i.test(
      subjectLower,
    )
  ) {
    return true;
  }
  const isMonthlyAvgPct =
    /\bamount_pct\b/i.test(subjectLower) ||
    (/\bmonthly\b/i.test(fullLower) &&
      /\b(?:average|avg|outgoing)\b/i.test(fullLower));
  if (
    !isMonthlyAvgPct &&
    (/\b(?:percent(?:age)?|fraction|half|double|twice)\s+(?:or\s+(?:more|less)\s+)?of\b|%\s+of\b/i.test(
      fullLower,
    ) ||
      /\b\d+\s*(?:percent|%)\s+(?:or\s+(?:more|less)\s+)?of\b/i.test(fullLower))
  ) {
    return true;
  }
  return false;
}

function resolveNonWindowedFact(
  subject: string,
  mods: ExtractedModifiers,
): string | null {
  const s = subject.toLowerCase();
  const full = mods.text.toLowerCase();

  if (isDerivedOrOutsideTableSubject(s, full)) {
    return null;
  }

  // 1. Latest earlier string/device value features (check before mins_since so "latest" stays unambiguous unless time-based)
  if (/\b(?:latest|last|most recent|previous)(?:\s+earlier)?\b/i.test(s)) {
    if (/\bmemo\b/i.test(s)) {
      if (/\bcash-?out\b|\boutgoing\b/i.test(s)) return "f.last_out_memo";
      if (/\btransfer\b/i.test(s)) return "f.last_memo";
    }
    if (/\breset\b/i.test(s) && /\bmethod\b/i.test(s)) {
      return "f.last_reset_method";
    }
    if (
      !/\b(?:minutes?|mins?|since|ago)\b/i.test(full) &&
      /\bdevice\b/i.test(s) &&
      /\b(?:change|new)\b/i.test(s)
    ) {
      return "f.new_device";
    }
  }

  // 2. Minutes-since built-in & features (require an explicit time-distance word in `full`)
  if (/\b(?:minutes?|mins?|since|ago)\b/i.test(full)) {
    if (
      /\bbeneficiar(?:y|ies)\b|\bsaved this payee\b|\badded this payee\b/i.test(
        s,
      )
    ) {
      return "counterparty.mins_since_beneficiary_add";
    }
    if (/\bsim\b/i.test(s) && /\bswap/i.test(s)) return "f.mins_since_sim_swap";
    if (
      /\bdevice changes?\b|\bmoved.*devices?\b|\bchanged.*devices?\b|\bdevices?\b.*\bchanged\b|\bswitched.*devices?\b/i.test(
        s,
      )
    ) {
      return "f.mins_since_device_change";
    }
    if (/\bpassword reset\b|\breset\b/i.test(s)) return "f.mins_since_reset";
    if (
      mods.hasFailedLogin ||
      (/\bfailed\b/i.test(s) && /\blog\s*in\b/i.test(s))
    ) {
      return "f.mins_since_fail";
    }
    if (mods.hasSuccessLogin || /\blog(?:ged)?\s*in\b|\blogin\b/i.test(s)) {
      return "f.mins_since_login";
    }
    if (
      !isDerivedOrOutsideTableSubject(s, full) &&
      /\boutgoing payment|\btransfers?\b.*\bbill payments?\b/i.test(s)
    ) {
      return "f.mins_since_out";
    }
  }

  // 3. Remaining built-in facts
  if (
    /\b(?:available balance|account(?:'s)? balance|could still spend|balance before)\b|^(?:the |this )?balance$/i.test(
      s,
    ) &&
    !/\b(?:payee|counterparty|beneficiary|merchant)\b/i.test(s)
  ) {
    return "account.balance";
  }
  if (/\bhour\b/i.test(s) && /\bdhaka|clock|day|event\b/i.test(s)) {
    return "txn.hour";
  }
  if (
    /\bgeo is home\b|\b(?:matches|(?:was )?made in|happened in|occurred in|is (?:in|at|from)|came? from)\s+(?:the )?(?:customer'?s )?(?:home|usual) (?:city|district|geo|location)\b|\bwhether\s+(?:the |this )?(?:event|txn|transaction|geo)\b.*\b(?:home|usual) (?:city|district|geo|location)\b/i.test(
      s,
    )
  ) {
    return "txn.geo_is_home";
  }
  if (
    ((/\bpercent(?:age)?\b|%/i.test(s) ||
      /\bpercent(?:age)?\b|%/i.test(full)) &&
      /\bmonthly\b|\baverage\b/i.test(s)) ||
    ((/\bratio\b/i.test(s) || /\bratio\b/i.test(full)) &&
      /\bmonthly\b/i.test(s)) ||
    /\bamount_pct\b/i.test(s)
  ) {
    return "txn.amount_pct_of_monthly_avg";
  }
  if (
    /\b(?:whether )?(?:the |this |customer(?:'s)? )?(?:payee|counterparty) is new\b|\bnever paid before\b/i.test(
      s,
    )
  ) {
    return "counterparty.is_new";
  }
  if (
    (/\bdays?\b/i.test(full) &&
      /\bfirst paid\b/i.test(s) &&
      !/\bdate\b/i.test(s)) ||
    /\bdays since first pay/i.test(s)
  ) {
    return "counterparty.first_seen_days";
  }
  if (/\bconfirmed\b.*\bfraud/i.test(s)) {
    return "counterparty.confirmed_fraud";
  }

  // 4. All 36 event.* fields (RL §2 pp. 10-11) with strict role/sub-attribute guards
  const mentionsOtherPartyAccount =
    /\b(?:payee|counterparty|beneficiary|saved payee)\b/i.test(s);
  const mentionsEarlierHistory = /\b(?:earlier|previous|latest|last)\b/i.test(
    s,
  );

  const eventFieldRules: ReadonlyArray<[RegExp, string]> = [
    [
      /\baverage monthly outgoing\b|\bmonthly outgoing average\b/i,
      "event.customer.avg_monthly_out",
    ],
    [
      /\baccount age\b|\bdays since (?:the )?account was opened\b|\bage of (?:the |this )?(?:customer(?:'s)? )?account\b/i,
      "event.customer.account_age_days",
    ],
    [
      /\blast active\b|\bdays since (?:the )?customer was last active\b|\binactive\b.*\bdays\b/i,
      "event.customer.last_active_days",
    ],
    [
      /\b(?:usual|home) (?:city|district|geo|location)\b/i,
      "event.customer.home_geo",
    ],
    [/\bage band\b/i, "event.customer.age_band"],
    [/\bcustomer(?:'s)? segment\b|\bsegment\b/i, "event.customer.segment"],
    [/\bcustomer(?:'s)? id\b|^(?:the |this )?customer$/i, "event.customer.id"],
    [
      /\bdate (?:this|the) customer first paid\b|\bfirst paid (?:this payee )?date\b/i,
      "event.counterparty.first_seen",
    ],
    [
      /\b(?:beneficiary|saved payee)(?:'s)? account(?: id)?\b(?!\s*(?:'s\b|age\b|balance\b|open|was opened))|\baccount saved as a payee\b/i,
      "event.beneficiary.account_id",
    ],
    [
      /\b(?:beneficiary|saved payee)(?:'s)? bank\b|\bbank of (?:the |this )?(?:beneficiary|saved payee)\b/i,
      "event.beneficiary.bank",
    ],
    [/\b(?:beneficiary|saved payee)(?:'s)? name\b/i, "event.beneficiary.name"],
    [
      /\b(?:payee|counterparty)(?:'s)? account(?: id)?\b(?!\s*(?:'s\b|age\b|balance\b|open|was opened))/i,
      "event.counterparty.account_id",
    ],
    [
      /\b(?:payee|counterparty)(?:'s)? bank\b|\bbank of (?:the |this )?(?:payee|counterparty)\b/i,
      "event.counterparty.bank",
    ],
    [/\b(?:payee|counterparty)(?:'s)? name\b/i, "event.counterparty.name"],
    [
      /\bmerchant(?:'s)? category\b|\bwhat the merchant sells\b|\bmerchant sells\b|\bcategory of (?:the |this )?merchant\b/i,
      "event.merchant.category",
    ],
    [
      /\bmerchant(?:'s)? country\b|\bcountry of (?:the |this )?merchant\b/i,
      "event.merchant.country",
    ],
    [/\bmerchant(?:'s)? id\b|^(?:the |this )?merchant$/i, "event.merchant.id"],
    [/\bentry mode\b|\bhow the card was used\b/i, "event.entry_mode"],
    [
      /\bcard(?:'s)? id\b|\b(?:the )?card used\b|^(?:the |this )?card$/i,
      "event.card_id",
    ],
    [
      /\bMFS agent(?:'s)?(?: id)?\b(?!\s*'s\b)|\bagent who paid\b|\bagent(?:'s)? id\b|^(?:the |this )?(?:MFS )?agent$/i,
      "event.agent_id",
    ],
    [
      /\bbiller category\b|\bkind of bill\b|\bbill is for\b/i,
      "event.biller_category",
    ],
    [
      /\b(?:remittance\b.*\bsource country|source country|remittance (?:came|comes) from)\b/i,
      "event.source_country",
    ],
    [
      /\bwho paid the salary\b|\bsalary (?:(?:was )?paid by|comes from|came from)\b|\bsalary source\b|\bsource of (?:the )?salary\b/i,
      "event.source",
    ],
    [/\bdevice before the change\b|\bold device\b/i, "event.old_device_id"],
    [/\bdevice after the change\b|\bnew device\b/i, "event.new_device_id"],
    [
      /\bdevice(?:'s)? id\b|\b(?:the )?device used\b|^(?:the |this )?device$/i,
      "event.device_id",
    ],
    [/\btransfer rail\b|^(?:the |this )?rail$|\bevent\.rail\b/i, "event.rail"],
    [
      /\b(?:where (?:this|the|an?) )?event was made(?:\s+in)?\b|\b(?:city|district)(?:\s+or\s+(?:city|district))?\s+(?:where\s+)?(?:this|the)\s+event\s+(?:was\s+made|happened|occurred)(?:\s+in)?\b|\bevent(?:'s)? geo\b/i,
      "event.geo",
    ],
    [
      /\b(?:whether\s+(?:the\s+)?)?log\s*in (?:worked|succeeded)\b|\blog\s*in success\b|\bevent\.success\b/i,
      "event.success",
    ],
    [
      /\bhow the password was reset\b|\breset method\b|\bpassword (?:was )?reset (?:by|via|using|with)\b/i,
      "event.method",
    ],
    [
      /\breferenced seq\b|\bseq of the earlier event\b|\bearlier event the verdict is about\b/i,
      "event.ref_seq",
    ],
  ];

  // Check customer account age / last active phrasing when days/opened/inactive are preserved in `full`
  if (
    !mentionsOtherPartyAccount &&
    (/\baccount age\b|\bage of (?:the |this )?(?:customer(?:'s)? )?account\b/i.test(
      s,
    ) ||
      (/\baccount\b/i.test(s) &&
        /\bopen(?:ed)?\b/i.test(s) &&
        /\bdays?\b/i.test(full)))
  ) {
    return "event.customer.account_age_days";
  }
  if (
    (/\bcustomer\b/i.test(s) &&
      /\bactive\b/i.test(s) &&
      /\bdays?\b/i.test(full)) ||
    (/\binactive\b/i.test(s) && /\bdays?\b/i.test(full))
  ) {
    return "event.customer.last_active_days";
  }

  const hasNonIdAccountAttr =
    /\b(?:balance|age|days?\b|opened|limit|status)\b/i.test(s);
  for (const [re, keyword] of eventFieldRules) {
    if (
      keyword === "event.customer.account_age_days" &&
      mentionsOtherPartyAccount
    ) {
      continue;
    }
    if (
      (keyword === "event.counterparty.account_id" ||
        keyword === "event.beneficiary.account_id") &&
      hasNonIdAccountAttr
    ) {
      continue;
    }
    if (re.test(s)) return keyword;
  }

  if (!mentionsEarlierHistory) {
    if (/\bmemo\b|\bfree text\b/i.test(s)) return "event.memo";
    if (/\banalyst(?:'s|s')? verdict\b|^(?:the |this )?verdict$/i.test(s)) {
      return "event.verdict";
    }
    if (
      /\b(?:event(?:'s)? |transaction |payment |transfer |cash-?out )?amount\b/i.test(
        s,
      ) &&
      !/\bbalance|limit|avg|average|monthly|sum|total|max|largest\b/i.test(s)
    ) {
      return "event.amount";
    }
    if (
      !mentionsOtherPartyAccount &&
      !/\b(?:opened|age|balance|avg|average|monthly)\b/i.test(s) &&
      (/\b(?:customer(?:'s)? own |the |this )?account id\b/i.test(s) ||
        /^(?:the |this )?(?:customer(?:'s)? own )?account$/i.test(s))
    ) {
      return "event.account_id";
    }
    if (/\b(?:the )?event type\b|\bkind of event\b/i.test(s)) {
      return "event.type";
    }
  }

  return null;
}

function makeUnknownSlug(subject: string): string {
  const slug = subject
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
  return `unknown.${slug || "fact"}`;
}

const EXPLICIT_OP_HINT_RE =
  /\b(?:is one of|is none of|contains any of|is missing|is null or missing|is missing or null|is not equal to|is something other than|does not equal|is other than|is equal to|equals|at least|at most|no more than|more than|greater than|less than|fewer than)\b|\bor (?:more|less)\b/i;

const UNKNOWN_BOOL_COPULA_RE =
  /^.+\b(?:(?:is|was|are)\s+(?:not\s+)?(?:(?:on|in|at|from|under|within|outside|over|below|above|near|beyond|part\s+of)\s+[a-z0-9_][\w\s'/-]*|(?:flagged|listed|blacklisted|whitelisted|blocked|frozen|suspended|verified|unverified|rooted|compromised|sanctioned|suspicious|present|available|enabled|disabled)(?:\s+(?:as|in|on|by|for)\s+[a-z0-9_][\w\s'/-]*)?|(?:a|an)\s+[a-z][a-z\s-]{2,})|(?:has|have)\s+(?:a\s+|an\s+|been\s+)?(?:flagged|blacklisted|whitelisted|blocked|frozen|suspended|verified|rooted|compromised|sanctioned|[a-z]+\s+(?:flag|status|score|alert|warning|hold)))$/i;

/** Parse one atomic natural-English leaf clause into a `Condition`. */
export function parseLeafClause(
  leafText: string,
  quotes: readonly string[],
): Condition | null {
  const mods = extractModifiers(leafText);
  if (!mods.text) return null;

  // "the payment comes from account X" has no comparison word.
  const fromAccount =
    /^(?:the |this )?(?:payment|event|money) (?:comes|is) from (?:the )?account (__Q\d+__)$/i.exec(
      mods.text,
    );
  if (fromAccount) {
    const account = restoreQuoteToken(fromAccount[1], quotes);
    if (account !== null) {
      return { fact: "event.account_id", op: "eq", value: account };
    }
  }

  // 1. Try implicit boolean / enum plain-word clauses first (e.g. "aged 60 or more", "elderly customer", "sent by RTGS")
  const implicit = tryImplicitCondition(mods.text, mods);
  if (implicit) return implicit;

  // 2. Extract comparison operator + typed value
  const pred = extractPredicate(mods.text, quotes);
  const suffix =
    mods.windowMinutes !== undefined ? `_${mods.windowMinutes}m` : "";
  if (!pred) {
    if (
      !EXPLICIT_OP_HINT_RE.test(mods.text) &&
      UNKNOWN_BOOL_COPULA_RE.test(mods.text)
    ) {
      return {
        fact: `${makeUnknownSlug(mods.text)}${suffix}`,
        op: "eq",
        value: true,
      };
    }
    return null;
  }

  // 3. Shorthand event-type + amount clause (e.g. "it's a transfer of at least 5 Taka")
  if (mods.windowMinutes === undefined && pred.op !== "is_missing") {
    const typeAndAmountRe =
      /^(?:it(?:'s|\s+is)|this is|the event is)\s+(?:a|an)\s+(transfer|MFS cash-?out|card payment|bill payment)\s+(?:of|for)$/i;
    const taMatch = typeAndAmountRe.exec(pred.subject);
    if (taMatch) {
      const mappedType = parseTypedValue(taMatch[1], []);
      if (mappedType.ok) {
        return {
          all: [
            { fact: "event.type", op: "eq", value: mappedType.value },
            { fact: "event.amount", op: pred.op, value: pred.value },
          ],
        };
      }
    }
  }

  // 4. Resolve exact Keyword Table identifier (or `unknown.<slug>` if outside table)
  const fact =
    mods.windowMinutes !== undefined
      ? resolveWindowedFeature(pred.subject, mods)
      : resolveNonWindowedFact(pred.subject, mods);

  const resolvedFact = fact ?? `${makeUnknownSlug(pred.subject)}${suffix}`;

  const leaf: LeafCondition = { fact: resolvedFact, op: pred.op };
  if (pred.op !== "is_missing") {
    leaf.value = pred.value;
  }
  return leaf;
}
