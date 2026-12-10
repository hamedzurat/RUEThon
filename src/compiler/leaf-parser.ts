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
  [/^STUDENTS?$/i, "STUDENT"],
  [/^SALARIED$/i, "SALARIED"],
  [/^BUSINESS$/i, "BUSINESS"],
  [/^ELDERLY$/i, "ELDERLY"],
  [/^EXPAT_FAMILY|EXPAT FAMILY$/i, "EXPAT_FAMILY"],
  [/^GENERAL$/i, "GENERAL"],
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
  const tok = rawToken.trim();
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
  includeCurrent: boolean;
  hasFailedLogin: boolean;
  hasSuccessLogin: boolean;
  hasAmountGte10000: boolean;
  hasAmountLte100: boolean;
  hasNewPayeeFilter: boolean;
}

function extractModifiers(clause: string): ExtractedModifiers {
  let text = clause
    .replace(/,\s*which is (?:never|always) true\s*$/i, "")
    .trim();

  let includeCurrent = false;
  const incRe =
    /\b(?:including (?:this|the current) (?:one|event|transaction|payment|transfer|cash-?out)|(?:this|the current) (?:one|event|transaction|payment|transfer|cash-?out) also counts|also counting (?:this|the current) (?:one|event))\b/i;
  if (incRe.test(text)) {
    includeCurrent = true;
    text = text.replace(incRe, " ");
  }
  const excRe =
    /\b(?:not counting|excluding) (?:this|the current) (?:one|event|transaction|payment|transfer|cash-?out)\b/i;
  if (excRe.test(text)) {
    includeCurrent = false;
    text = text.replace(excRe, " ");
  }

  let windowMinutes: number | undefined;
  const windowPatterns = [
    /\bin the (?:last |past )?(\d+)\s*minutes?(?:\s+before this (?:\w+))?(?:\s*\([^)]*\))?/i,
    /\bwithin (?:the (?:last |past )?)?(\d+)\s*minutes?(?:\s+before this (?:\w+))?(?:\s*\([^)]*\))?/i,
    /\bover the (?:last |past )?(\d+)\s*minutes?(?:\s+before this (?:\w+))?/i,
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
    /\bfailed (?:to log ?in|logins?)\b|\bunsuccessful logins?\b|\bwhose (?:event\.)?success (?:equals|is equal to|is) false\b/i;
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
    /\bsuccessful logins?\b|\blogins? that (?:worked|succeeded)\b|\bwhose (?:event\.)?success (?:equals|is equal to|is) true\b/i;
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
      /\bwhose (?:event\.)?amount is (?:at least 10000|10000 (?:taka )?or more)\b|\b(?:of |for )?(?:at least 10000|10000 (?:taka )?or more)\b(?=\s+(?:from|of|on)\s+the same device|\s+(?:is|are|was)\b|\s*$)/i;
    if (
      /\(\s*(?:of\s+)?(?:at least 10000|10000 (?:taka )?or more)\s*\)/i.test(
        text,
      )
    ) {
      hasAmountGte10000 = true;
      text = text.replace(
        /\(\s*(?:of\s+)?(?:at least 10000|10000 (?:taka )?or more)\s*\)/i,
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
    const smallInline =
      /\(\s*(?:of\s+)?(?:at most 100|100 (?:taka )?or less|no more than 100)\s*\)|\bwhose (?:event\.)?amount is (?:at most 100|100 (?:taka )?or less|no more than 100)\b|\bof 100 (?:taka )?or less\b|\bsmall\b/i;
    if (smallInline.test(text)) {
      hasAmountLte100 = true;
      text = text.replace(
        /\(\s*(?:of\s+)?(?:at most 100|100 (?:taka )?or less|no more than 100)\s*\)|\bwhose (?:event\.)?amount is (?:at most 100|100 (?:taka )?or less|no more than 100)\b|\bof 100 (?:taka )?or less\b/i,
        " ",
      );
    }
  }

  let hasNewPayeeFilter = false;
  const newPayeeInline =
    /\bwhose (?:\w+\s+)*first.?seen(?:\s+date)? is missing or null\b|\bto (?:a )?(?:new )?payees? (?:they|the customer|this customer) (?:have|has) never paid before\b|\bto new payees?\b/i;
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
  // Age band plain phrases (must run BEFORE boundary extraction!)
  if (
    /\b(?:aged|age is|age band is)\s+60\s*(?:\+|or more|or older)\b/i.test(
      text,
    ) ||
    /\b60\+ age band\b/i.test(text)
  ) {
    return { fact: "event.customer.age_band", op: "eq", value: "60+" };
  }
  for (const band of ["18-25", "26-35", "36-45", "46-59"] as const) {
    if (new RegExp(`\\b(?:aged|age band is)\\s+${band}\\b`, "i").test(text)) {
      return { fact: "event.customer.age_band", op: "eq", value: band };
    }
  }

  // Only match implicit enum/boolean when there is NO comparison/list operator in the text
  const hasExplicitOp =
    /\b(?:is one of|is none of|contains any of|is missing|is null or missing|is not equal to|is something other than|does not equal|is equal to|equals|at least|at most|no more than|more than|greater than|less than|fewer than)\b|\bor (?:more|less)\b/i.test(
      text,
    );
  if (hasExplicitOp || mods.windowMinutes !== undefined) return null;

  if (
    /\b(?:never paid before|payee is new|new payee)\b/i.test(text) &&
    !/\bdays\b/i.test(text)
  ) {
    return { fact: "counterparty.is_new", op: "eq", value: true };
  }
  if (
    /\b(?:already paid before|existing payee|not a new payee)\b/i.test(text)
  ) {
    return { fact: "counterparty.is_new", op: "eq", value: false };
  }

  if (
    /\bconfirmed (?:this payee )?(?:as a )?fraud(?:ster)?\b|\bconfirmed fraud\b/i.test(
      text,
    )
  ) {
    return { fact: "counterparty.confirmed_fraud", op: "eq", value: true };
  }

  if (
    /\b(?:from|matches|at) the customer'?s (?:home|usual) (?:city|district|geo|location)\b|\bgeo is home\b/i.test(
      text,
    )
  ) {
    const negated = /\b(?:not from|outside|away from|different from)\b/i.test(
      text,
    );
    return { fact: "txn.geo_is_home", op: "eq", value: !negated };
  }
  if (/\bnot from the customer'?s (?:home|usual)\b/i.test(text)) {
    return { fact: "txn.geo_is_home", op: "eq", value: false };
  }

  // Rails
  if (/\b(?:sent )?(?:by|over|via)\s+RTGS\b|\bRTGS transfer\b/i.test(text)) {
    return { fact: "event.rail", op: "eq", value: "RTGS" };
  }
  if (/\b(?:sent )?(?:by|over|via)\s+NPSB\b|\bNPSB transfer\b/i.test(text)) {
    return { fact: "event.rail", op: "eq", value: "NPSB" };
  }
  if (/\b(?:sent )?(?:by|over|via)\s+BEFTN\b|\bBEFTN transfer\b/i.test(text)) {
    return { fact: "event.rail", op: "eq", value: "BEFTN" };
  }
  if (/\binternal transfer\b|\bover INTERNAL\b/i.test(text)) {
    return { fact: "event.rail", op: "eq", value: "INTERNAL" };
  }

  // Customer segment
  const segMap: ReadonlyArray<[RegExp, string]> = [
    [/\belderly customers?\b|\bcustomer is (?:an? )?elderly\b/i, "ELDERLY"],
    [/\bstudent customers?\b|\bcustomer is (?:a )?student\b/i, "STUDENT"],
    [/\bsalaried customers?\b|\bcustomer is salaried\b/i, "SALARIED"],
    [/\bbusiness customers?\b|\bcustomer is (?:a )?business\b/i, "BUSINESS"],
    [
      /\bexpat family customers?\b|\bexpat_family\b|\bcustomer is (?:an? )?expat[ _]family\b/i,
      "EXPAT_FAMILY",
    ],
    [/\bgeneral customers?\b|\bcustomer is general\b/i, "GENERAL"],
  ];
  for (const [re, seg] of segMap) {
    if (re.test(text)) {
      return { fact: "event.customer.segment", op: "eq", value: seg };
    }
  }

  // Entry mode
  if (
    /\bonline card payment\b|\bused online\b|\bonline entry mode\b/i.test(text)
  ) {
    return { fact: "event.entry_mode", op: "eq", value: "ONLINE" };
  }
  if (/\bpoint of sale\b|\bPOS card payment\b|\bused at POS\b/i.test(text)) {
    return { fact: "event.entry_mode", op: "eq", value: "POS" };
  }

  // Login success/fail (non-windowed)
  if (/\bthe login (?:worked|succeeded)\b|\blogin succeeded\b/i.test(text)) {
    return { fact: "event.success", op: "eq", value: true };
  }
  if (/\bthe login failed\b|\blogin did not succeed\b/i.test(text)) {
    return { fact: "event.success", op: "eq", value: false };
  }

  // Bare event type ("it's a transfer", "it is a card payment")
  const bareTypeRe =
    /^(?:it(?:'s| is) |the event is |this is )(?:a |an )?(transfer|MFS cash-?out|card payment|bill payment|login|SIM swap|device change|password reset|beneficiary add|salary credit|incoming remittance|analyst verdict)$/i;
  const bt = bareTypeRe.exec(text.trim());
  if (bt) {
    const mapped = parseTypedValue(bt[1], []);
    if (mapped.ok) {
      return { fact: "event.type", op: "eq", value: mapped.value };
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

  // 3. not_in / in
  const notInMatch =
    /\bis none of(?:\s+these|\s+the following)?\s*:?\s*(.+)$/i.exec(text);
  if (notInMatch) {
    const list = parseValueList(notInMatch[1], quotes);
    if (!list.ok) return null;
    return {
      subject: text.slice(0, notInMatch.index).trim(),
      op: "not_in",
      value: list.values,
    };
  }

  const inMatch =
    /\bis one of(?:\s+these|\s+the following)?\s*:?\s*(.+)$/i.exec(text);
  if (inMatch) {
    const list = parseValueList(inMatch[1], quotes);
    if (!list.ok) return null;
    return {
      subject: text.slice(0, inMatch.index).trim(),
      op: "in",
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
  const neqMatch =
    /\b(?:is not equal to|is something other than|does not equal|is other than)\s+(.+)$/i.exec(
      text,
    );
  if (neqMatch) {
    const val = parseTypedValue(neqMatch[1], quotes);
    if (!val.ok) return null;
    return {
      subject: text.slice(0, neqMatch.index).trim(),
      op: "neq",
      value: val.value,
    };
  }

  // 6. Numeric boundary operators (can appear inline before units/nouns, e.g. "2 or more times")
  const boundaryPatterns: Array<[RegExp, Operator]> = [
    [
      /\b(?:is |was |are )?(-?\d+)\s*(?:taka|minutes?|days?|times?|percent|%)?\s*(?:ago\s+)?or more\b/i,
      "gte",
    ],
    [
      /\b(?:is |was |are )?at least\s+(-?\d+)\s*(?:taka|minutes?|days?|times?|percent|%)?\b/i,
      "gte",
    ],
    [
      /\b(?:is |was |are )?(-?\d+)\s*(?:taka|minutes?|days?|times?|percent|%)?\s*(?:ago\s+)?or less\b/i,
      "lte",
    ],
    [
      /\b(?:is |was |are )?(?:no more than|at most)\s+(-?\d+)\s*(?:taka|minutes?|days?|times?|percent|%)?\b/i,
      "lte",
    ],
    [
      /\b(?:is |was |are )?(?:more than|greater than)\s+(-?\d+)\s*(?:taka|minutes?|days?|times?|percent|%)?\b/i,
      "gt",
    ],
    [
      /\b(?:is |was |are )?(?:less than|fewer than)\s+(-?\d+)\s*(?:taka|minutes?|days?|times?|percent|%)?\b/i,
      "lt",
    ],
  ];
  for (const [re, op] of boundaryPatterns) {
    const m = re.exec(text);
    if (m) {
      const subject =
        `${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}`
          .replace(/\s+/g, " ")
          .trim();
      return { subject, op, value: Number(m[1]) };
    }
  }

  // 7. Explicit eq
  const eqWordMatch = /\b(?:is equal to|equals)\s+(.+)$/i.exec(text);
  if (eqWordMatch) {
    const val = parseTypedValue(eqWordMatch[1], quotes);
    if (!val.ok) return null;
    return {
      subject: text.slice(0, eqWordMatch.index).trim(),
      op: "eq",
      value: val.value,
    };
  }

  const eqIsMatch = /\b(?:is|was)\s+(.+)$/i.exec(text);
  if (eqIsMatch) {
    const val = parseTypedValue(eqIsMatch[1], quotes);
    if (val.ok) {
      return {
        subject: text.slice(0, eqIsMatch.index).trim(),
        op: "eq",
        value: val.value,
      };
    }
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

  const isSameAccount = /\b(?:same|this|the) account\b/i.test(subject);
  const isSameCustomer = /\b(?:same|this|the) customer\b/i.test(subject);
  const isSameDevice = /\b(?:same|this|of the|on the|from the) device\b/i.test(
    subject,
  );
  const isSameCard = /\b(?:same|this|the) card\b/i.test(subject);
  const isSamePayee = /\b(?:same|this|the) (?:payee|counterparty)\b/i.test(
    subject,
  );

  // 1. Outgoing payments family (must check before individual payment types when parenthetical mentions all 4!)
  const mentionsAllOutgoing =
    /\boutgoing payments?\b/i.test(subject) ||
    (/\btransfers?\b/i.test(subject) &&
      /\bMFS cash-?outs?\b/i.test(subject) &&
      /\bcard payments?\b/i.test(subject) &&
      /\bbill payments?\b/i.test(subject));
  if (mentionsAllOutgoing) {
    if (isSum && (isSameAccount || !isSameCustomer)) {
      if (mods.includeCurrent) {
        return w === 30 ? "f.out_sum_30m_inc" : null;
      }
      if (w === 15 || w === 30 || w === 60 || w === 90) {
        return `f.out_sum_${w}m`;
      }
      return null;
    }
    if (!isSum && !isMax && !isDistinct && !mods.includeCurrent) {
      if (w === 10 || w === 15 || w === 20 || w === 25 || w === 30) {
        return `f.out_count_${w}m`;
      }
      if (w === 60) return "f.out_cnt_60m";
    }
    return null;
  }

  // 2. Card payments
  if (/\bcard payments?\b|\bcard transactions?\b|\bcard\b/i.test(subject)) {
    if (isMax) {
      if (mods.includeCurrent) return w === 120 ? "f.card_max_120m" : null;
      return w === 30 ? "f.card_max_30m" : null;
    }
    if (mods.hasAmountLte100 && !mods.includeCurrent) {
      return w === 10 ? "f.small_card_10m" : null;
    }
    if (
      !isSum &&
      !isDistinct &&
      !mods.includeCurrent &&
      (isSameCard || !isSameAccount)
    ) {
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
    if (isDistinct && /\bagent/i.test(subject)) {
      return w === 90 ? "f.agents_90m" : null;
    }
    if (isMax && (isSameAccount || !isSameCustomer) && !mods.includeCurrent) {
      return w === 45 ? "f.cash_max_45m" : null;
    }
    if (!isSum && !isMax && !isDistinct && !mods.includeCurrent) {
      if (isSameCustomer && !isSameAccount) {
        return w === 60 ? "f.cash_count_60m" : null;
      }
      if (isSameAccount) {
        return w === 10 ? "f.cashouts_10m" : null;
      }
    }
    return null;
  }

  // 4. Bill payments
  if (/\bbill payments?\b|\bbills\b/i.test(subject) && !mods.includeCurrent) {
    if (!isSum && !isMax && !isDistinct && (isSameAccount || !isSameCustomer)) {
      return w === 20 ? "f.bills_20m" : null;
    }
    return null;
  }

  // 5. Device features
  if (isSameDevice) {
    if (mods.hasAmountGte10000 && !mods.includeCurrent) {
      return w === 60 ? "f.dev_big_60m" : null;
    }
    if (mods.hasFailedLogin && !mods.includeCurrent) {
      return w === 30 ? "f.dev_fail_30m" : null;
    }
    if (
      isDistinct &&
      /\bcustomers?\b|\bpeople\b/i.test(subject) &&
      !mods.includeCurrent
    ) {
      return w === 60 ? "f.dev_people_60m" : null;
    }
    return null;
  }

  // 6. Customer devices / customer amount / failed logins
  if (
    isDistinct &&
    /\bdevices?\b/i.test(subject) &&
    /\blogins?\b/i.test(subject) &&
    !mods.includeCurrent
  ) {
    return w === 60 ? "f.devices_60m" : null;
  }

  if (
    isSum &&
    /\btransfers?\b/i.test(subject) &&
    /\blogins?\b/i.test(subject) &&
    !mods.includeCurrent
  ) {
    return w === 60 ? "f.cust_amt_60m" : null;
  }

  if (mods.hasFailedLogin && !isSameDevice && !mods.includeCurrent) {
    if (w === 20 || w === 30 || w === 45 || w === 60) {
      return `f.failed_logins_${w}m`;
    }
    if (w === 25) return "f.failed_25m";
    return null;
  }

  // 7. Transfer / Payee features
  if (isSum && mods.hasNewPayeeFilter && !mods.includeCurrent) {
    return w === 90 ? "f.out_new_sum_90m" : null;
  }

  if (isMax && /\btransfers?\b/i.test(subject) && !mods.includeCurrent) {
    return w === 60 ? "f.tr_max_60m" : null;
  }

  if (
    isDistinct &&
    isSamePayee &&
    /\baccounts?\b|\bsenders?\b|\bpayers?\b/i.test(subject)
  ) {
    if (w === 15 && mods.includeCurrent) return "f.senders_15m";
    if (w === 30 && mods.includeCurrent) return "f.cp_senders_30m";
    if (w === 60) {
      return mods.includeCurrent ? "f.senders_to_cp_60m" : "f.payers_60m";
    }
    return null;
  }

  return null;
}

function resolveNonWindowedFact(
  subject: string,
  mods: ExtractedModifiers,
): string | null {
  const s = subject.toLowerCase();
  const full = mods.text.toLowerCase();

  // 1. Latest earlier string/device value features (check before mins_since so "latest" stays unambiguous)
  if (/\b(?:latest|last|most recent|previous)(?:\s+earlier)?\b/i.test(s)) {
    if (/\bmemo\b/i.test(s)) {
      if (/\bcash-?out\b|\boutgoing\b/i.test(s)) return "f.last_out_memo";
      if (/\btransfer\b/i.test(s)) return "f.last_memo";
    }
    if (/\breset\b/i.test(s) && /\bmethod\b/i.test(s)) {
      return "f.last_reset_method";
    }
    if (/\bdevice\b/i.test(s) && /\b(?:change|new)\b/i.test(s)) {
      return "f.new_device";
    }
  }

  // 2. Minutes-since built-in & features (check full modifier text so stripped "minutes ago" remains visible)
  if (
    /\b(?:minutes?|mins?)\b|\bsince\b|\bago\b|\bwas swapped\b|\bwas reset\b/i.test(
      full,
    )
  ) {
    if (
      /\bbeneficiar(?:y|ies)\b|\bsaved this payee\b|\badded this payee\b/i.test(
        s,
      )
    ) {
      return "counterparty.mins_since_beneficiary_add";
    }
    if (/\bsim\b/i.test(s)) return "f.mins_since_sim_swap";
    if (/\bdevice change\b|\bmoved.*device\b|\bchanged.*device\b/i.test(s)) {
      return "f.mins_since_device_change";
    }
    if (/\bpassword reset\b|\breset\b/i.test(s)) return "f.mins_since_reset";
    if (
      mods.hasFailedLogin ||
      (/\bfailed\b/i.test(s) && /\blog ?in\b/i.test(s))
    ) {
      return "f.mins_since_fail";
    }
    if (mods.hasSuccessLogin || /\blog ?in\b/i.test(s)) {
      return "f.mins_since_login";
    }
    if (
      /\boutgoing payment/i.test(s) ||
      (/\btransfers?\b/i.test(s) && /\bbill payments?\b/i.test(s))
    ) {
      return "f.mins_since_out";
    }
  }

  // 3. Remaining built-in facts
  if (/\b(?:available balance|could still spend|balance before)\b/i.test(s)) {
    return "account.balance";
  }
  if (/\bhour\b/i.test(s) && /\bdhaka|clock|day|event\b/i.test(s)) {
    return "txn.hour";
  }
  if (
    /\bgeo is home\b|\bmatches (?:the )?(?:customer'?s )?(?:home|usual) (?:city|district|geo)\b/i.test(
      s,
    )
  ) {
    return "txn.geo_is_home";
  }
  if (
    (/\bpercent(?:age)?\b|%/i.test(s) && /\bmonthly\b|\baverage\b/i.test(s)) ||
    (/\bratio\b/i.test(s) && /\bmonthly\b/i.test(s)) ||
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
    /\bdays ago\b.*\bfirst paid\b|\bfirst paid\b.*\bdays ago\b|\bdays since first pay/i.test(
      s,
    )
  ) {
    return "counterparty.first_seen_days";
  }
  if (/\bconfirmed\b.*\bfraud/i.test(s)) {
    return "counterparty.confirmed_fraud";
  }

  // 4. All 36 event.* fields (RL §2 pp. 10-11)
  const eventFieldRules: ReadonlyArray<[RegExp, string]> = [
    [
      /\baverage monthly outgoing\b|\bmonthly outgoing average\b/i,
      "event.customer.avg_monthly_out",
    ],
    [
      /\baccount age\b|\bdays since (?:the )?account was opened\b/i,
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
    [/\bcustomer(?:'s)? id\b|^the customer$/i, "event.customer.id"],
    [
      /\bdate (?:this|the) customer first paid\b|\bfirst paid (?:this payee )?date\b/i,
      "event.counterparty.first_seen",
    ],
    [
      /\b(?:payee|counterparty)(?:'s)? account\b/i,
      "event.counterparty.account_id",
    ],
    [/\b(?:payee|counterparty)(?:'s)? bank\b/i, "event.counterparty.bank"],
    [/\b(?:payee|counterparty)(?:'s)? name\b/i, "event.counterparty.name"],
    [
      /\b(?:beneficiary|saved payee)(?:'s)? account\b|\baccount saved as a payee\b/i,
      "event.beneficiary.account_id",
    ],
    [/\b(?:beneficiary|saved payee)(?:'s)? bank\b/i, "event.beneficiary.bank"],
    [/\b(?:beneficiary|saved payee)(?:'s)? name\b/i, "event.beneficiary.name"],
    [
      /\bmerchant(?:'s)? category\b|\bwhat the merchant sells\b/i,
      "event.merchant.category",
    ],
    [/\bmerchant(?:'s)? country\b/i, "event.merchant.country"],
    [/\bmerchant(?:'s)? id\b|\bthe merchant\b/i, "event.merchant.id"],
    [/\bentry mode\b|\bhow the card was used\b/i, "event.entry_mode"],
    [/\bcard used\b|\bcard id\b|\bthe card\b/i, "event.card_id"],
    [/\bMFS agent\b|\bagent who paid\b|\bagent id\b/i, "event.agent_id"],
    [/\bbiller category\b|\bkind of bill\b/i, "event.biller_category"],
    [
      /\bremittance\b.*\bsource country\b|\bsource country\b|\bwhere the remittance came from\b/i,
      "event.source_country",
    ],
    [/\bwho paid the salary\b|\bsalary source\b/i, "event.source"],
    [/\bdevice before the change\b|\bold device\b/i, "event.old_device_id"],
    [/\bdevice after the change\b|\bnew device\b/i, "event.new_device_id"],
    [/\bdevice used\b|\bdevice id\b|\bthe device\b/i, "event.device_id"],
    [/\btransfer rail\b|\brail\b/i, "event.rail"],
    [/\bmemo\b|\bfree text\b/i, "event.memo"],
    [
      /\bwhere (?:this|the) event was made\b|\b(?:city|district) where (?:this|the) event was made\b|\bevent(?:'s)? geo\b/i,
      "event.geo",
    ],
    [
      /\bwhether the login (?:worked|succeeded)\b|\blogin success\b/i,
      "event.success",
    ],
    [/\bhow the password was reset\b|\breset method\b/i, "event.method"],
    [/\breferenced seq\b|\bseq of the earlier event\b/i, "event.ref_seq"],
    [/\banalyst(?:'s|s')? verdict\b|\bverdict\b/i, "event.verdict"],
    [/\bamount\b/i, "event.amount"],
    [/\b(?:customer's own )?account(?: id)?\b/i, "event.account_id"],
    [/\b(?:the )?event type\b|\bkind of event\b/i, "event.type"],
  ];
  for (const [re, keyword] of eventFieldRules) {
    if (re.test(s)) return keyword;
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

/** Parse one atomic natural-English leaf clause into a `Condition`. */
export function parseLeafClause(
  leafText: string,
  quotes: readonly string[],
): Condition | null {
  const mods = extractModifiers(leafText);
  if (!mods.text) return null;

  // 1. Try implicit boolean / enum plain-word clauses first (e.g. "aged 60 or more", "elderly customer", "sent by RTGS")
  const implicit = tryImplicitCondition(mods.text, mods);
  if (implicit) return implicit;

  // 2. Extract comparison operator + typed value
  const pred = extractPredicate(mods.text, quotes);
  if (!pred) return null;

  // 3. Resolve exact Keyword Table identifier (or `unknown.<slug>` if outside table)
  let fact: string | null;
  if (mods.windowMinutes !== undefined) {
    fact = resolveWindowedFeature(pred.subject, mods);
  } else {
    fact = resolveNonWindowedFact(pred.subject, mods);
  }

  if (!fact) {
    const suffix =
      mods.windowMinutes !== undefined ? `_${mods.windowMinutes}m` : "";
    fact = `${makeUnknownSlug(pred.subject)}${suffix}`;
  }

  const leaf: LeafCondition = { fact, op: pred.op };
  if (pred.op !== "is_missing") {
    leaf.value = pred.value;
  }
  return leaf;
}
