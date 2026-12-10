/**
 * System prompt for the LLM compiler, condensed from Night_Watch_Rule_Language.pdf:
 * conditions and operators (1.3, 1.4), how the desk speaks (1.7), keyword table (2).
 */

/** Keyword table, "Event fields". */
export const EVENT_FIELDS: Readonly<Record<string, string>> = {
  "event.type": "the event type (one of the event types below)",
  "event.amount": "amount in whole Taka",
  "event.account_id": "the customer's own account",
  "event.customer.id": "the customer",
  "event.customer.segment":
    "STUDENT, SALARIED, BUSINESS, ELDERLY, EXPAT_FAMILY or GENERAL",
  "event.customer.age_band": '18-25, 26-35, 36-45, 46-59 or "60+"',
  "event.customer.account_age_days":
    "days since the customer's account was opened",
  "event.customer.last_active_days":
    "days since the customer was last active before tonight",
  "event.customer.avg_monthly_out": "average monthly outgoing Taka",
  "event.customer.home_geo": "the customer's usual city or district",
  "event.geo": "where this event was made",
  "event.device_id": "the device used",
  "event.rail": "transfer rail: NPSB, BEFTN, RTGS or INTERNAL",
  "event.memo": "free text on this transfer or MFS cash-out",
  "event.counterparty.account_id": "the payee's account",
  "event.counterparty.bank": "the payee's bank",
  "event.counterparty.name": "the payee's name",
  "event.counterparty.first_seen":
    "date this customer first paid this payee, null if never",
  "event.agent_id": "the MFS agent who paid the cash out",
  "event.card_id": "the card used",
  "event.merchant.id": "the merchant",
  "event.merchant.category": "what the merchant sells, e.g. GROCERY",
  "event.merchant.country": "the merchant's country, e.g. BD",
  "event.entry_mode": "how the card was used: ONLINE or POS",
  "event.biller_category": "what kind of bill, e.g. ELECTRICITY",
  "event.source": "who paid the salary",
  "event.source_country": "where the remittance came from",
  "event.success": "boolean: whether the login worked",
  "event.old_device_id": "device before a device change",
  "event.new_device_id": "device after a device change",
  "event.method": "how the password was reset, e.g. SMS_OTP or CALL_CENTER",
  "event.beneficiary.account_id": "account saved as a payee",
  "event.beneficiary.bank": "saved payee's bank",
  "event.beneficiary.name": "saved payee's name",
  "event.ref_seq": "seq of the earlier event an analyst verdict is about",
  "event.verdict": "FRAUD or LEGIT",
};

/** Keyword table, "Built-in facts" and "Features". `{N}` is one keyword per listed window. */
export const KEYWORD_TABLE = `BUILT-IN FACTS
account.balance: what the customer could still spend from the account just before this event
txn.hour: the hour a clock in Dhaka showed, 0-23
txn.geo_is_home: boolean, the event was made in the customer's home city/district ("made outside the home city" is eq false)
txn.amount_pct_of_monthly_avg: the amount as a whole percent of the customer's average monthly outgoing amount
counterparty.is_new: boolean, a transfer to a payee this customer has never paid before ("a payee they have paid before" is eq false)
counterparty.first_seen_days: how many days ago the customer first paid this payee
counterparty.confirmed_fraud: boolean, the bank's analysts have confirmed this payee as a fraudster
counterparty.mins_since_beneficiary_add: minutes since this customer last added this payee as a beneficiary

FEATURES (computed from earlier events of the night)
"OUT" = outgoing payments: transfers, MFS cash-outs, card payments or bill payments.
"[N min]" = in the N minutes before this event. "+current" = this event counts too; without it, it does not.
f.agents_90m: number of different MFS agents in MFS cash-outs of the same account [90 min] +current
f.bills_20m: number of bill payments of the same account [20 min]
f.card_30m: number of card payments with the same card [30 min]
f.card_cnt_5m: number of card payments with the same card [5 min]
f.card_count_10m: number of card payments with the same card [10 min]
f.card_max_120m: largest card payment with the same card [120 min] +current
f.card_max_30m: largest card payment with the same card [30 min]
f.card_txn_15m: number of card payments with the same card [15 min]
f.cash_count_60m: number of MFS cash-outs of the same customer [60 min]
f.cash_max_45m: largest MFS cash-out of the same account [45 min]
f.cashouts_10m: number of MFS cash-outs of the same account [10 min]
f.cp_senders_30m: number of different accounts that sent transfers to this payee [30 min] +current
f.cust_amt_60m: total amount of transfers or logins of the same customer [60 min]
f.dev_big_60m: number of transfers or MFS cash-outs of 10000 Taka or more from the same device [60 min]
f.dev_fail_30m: number of failed logins on the same DEVICE [30 min]
f.dev_people_60m: number of different customers in logins or transfers from the same device [60 min]
f.devices_60m: number of different devices in logins of the same customer [60 min]
f.failed_25m: number of failed logins of the same CUSTOMER [25 min]
f.failed_logins_{N}m: number of failed logins of the same CUSTOMER [N min]; N is 20, 30, 45 or 60 only
f.last_memo: memo of the latest earlier transfer of the same account
f.last_out_memo: memo of the latest earlier transfer or MFS cash-out of the same account
f.last_reset_method: method of the latest earlier password reset of the same customer
f.mins_since_device_change: minutes since the latest device change of the same customer
f.mins_since_fail: minutes since the latest failed login of the same customer
f.mins_since_login: minutes since the latest successful login of the same customer
f.mins_since_out: minutes since the latest OUT of the same account
f.mins_since_reset: minutes since the latest password reset of the same customer
f.mins_since_sim_swap: minutes since the latest SIM swap of the same customer
f.new_device: new device id of the latest device change of the same customer
f.out_cnt_60m: number of OUT of the same account [60 min]
f.out_count_{N}m: number of OUT of the same account [N min]; N is 10, 15, 20, 25 or 30 only
f.out_new_sum_90m: total amount of transfers of the same account to payees never paid before [90 min]
f.out_sum_30m_inc: total amount of OUT of the same account [30 min] +current
f.out_sum_{N}m: total amount of OUT of the same account [N min]; N is 15, 30, 60 or 90 only
f.payers_60m: number of different accounts that sent transfers to this payee [60 min]
f.senders_15m: number of different accounts that sent transfers to this payee [15 min] +current
f.senders_to_cp_60m: number of different accounts that sent transfers to this payee [60 min] +current
f.small_card_10m: number of card payments of 100 Taka or less with the same card [10 min]
f.tr_max_60m: largest transfer of the same account [60 min]`;

export const SYSTEM_PROMPT = `You compile a bank's fraud rules from English into an exact rule language. Each text means exactly one rule. Translate the text exactly, even when it looks like a mistake: never fix, simplify, merge, reorder into something else, or add a check.

OUTPUT: JSON only.
{"rules":[{"index":0,"when":CONDITION,"decision":"APPROVE|HOLD|DECLINE","reason":REASON,"freeze":false,"stop":false}]}
CONDITION is one of: {"all":[CONDITION,...]} {"any":[CONDITION,...]} {"not":CONDITION} {"fact":KEYWORD,"op":OP,"value":VALUE}

OPERATORS
gte: "X or more", "at least X". gt: "more than X". lte: "X or less", "no more than X". lt: "less than X".
eq: "is", "is equal to", "equals". neq: "is not equal to", "is something other than".
in: "is one of". not_in: "is none of" (also for a list of one).
contains_any: "contains any of these, ignoring case". is_missing: "is missing or null" (value null).

VALUES
Numbers are whole numbers copied exactly. Text in double quotes is copied exactly, with case, spaces and Bangla.
Booleans are true/false. If the text names a type ("the number 1", "the string \\"7000\\""), use that type even if the fact holds another.
Enum values said in plain words become the exact value: "sent by RTGS" is "RTGS", "elderly customers" is "ELDERLY", "aged 60 or more" is "60+".

GROUPING
"both A and B" is all. "either A or B" is any. "all of these:" and "three things:" are all. "any one of these:" is any.
List items are separated by ";". A list used inside "both"/"either" or inside another list is ONE item of the outer group: never merge its items into the outer group.
A list inside a list takes the following items until the next list starts.
"it is not the case that" is said once over the whole group it covers: wrap that group in {"not":...}. Never turn it into the opposite operator.
An empty list or group is said as one: "one of an empty list of values" is in with [], "all of an empty list of conditions" is {"all":[]}.

OUTCOME
"approve it" APPROVE, "hold it" HOLD, "decline it" DECLINE.
REASON: "account takeover" ACCOUNT_TAKEOVER, "mule activity" MULE_ACTIVITY, "social engineering scam" SOCIAL_ENGINEERING_SCAM, "card testing" CARD_TESTING, "dormant reactivation" DORMANT_REACTIVATION, "no fraud reason" NONE.
freeze is true only if it says "freeze the account".
stop is true for "don't check any further rules", false for "keep checking the rest".

KEYWORDS
Link each phrase to exactly one keyword whose event types, shared key, window, filter and counting all match. "Same customer", "same account", "same card", "same device" and "same payee" are different; use the one the text says (each customer owns one account).
If nothing matches (another window, a risk score, anything not listed), use "unknown.<short_name>". Never substitute a similar keyword.
Never use event.type when a keyword already implies the event type.
If the text is not a rule with a condition and an outcome, leave it out of "rules".

EVENT TYPES: ${[
  "LOGIN",
  "DEVICE_CHANGE",
  "SIM_SWAP",
  "PASSWORD_RESET",
  "BENEFICIARY_ADD",
  "TRANSFER",
  "MFS_CASHOUT",
  "CARD_TXN",
  "BILL_PAY",
  "SALARY_CREDIT",
  "REMITTANCE_IN",
  "ANALYST_VERDICT",
].join(", ")}

EVENT FIELDS (of the current event)
${Object.entries(EVENT_FIELDS)
  .map(([name, meaning]) => `${name}: ${meaning}`)
  .join("\n")}

${KEYWORD_TABLE}

EXAMPLES
RULE 0: Decline it as an account takeover and freeze the account when three things come together: the customer's latest SIM swap was 60 minutes ago or less, it's a transfer to a payee this customer has never paid before, and either the amount is at least 50000 Taka or this account already made at least 1 outgoing payment (a transfer, MFS cash-out, card payment or bill payment) in the 10 minutes before this one. Once that matches, don't check any further rules.
RULE 1: If both any one of these: the memo is missing or null; the amount of this payment is less than 300 Taka; the bank's device trust score is more than 4 and it is not the case that the transfer was sent by RTGS, hold it for the analysts as mule activity, and keep checking the rest.
{"rules":[{"index":0,"when":{"all":[{"fact":"f.mins_since_sim_swap","op":"lte","value":60},{"fact":"counterparty.is_new","op":"eq","value":true},{"any":[{"fact":"event.amount","op":"gte","value":50000},{"fact":"f.out_count_10m","op":"gte","value":1}]}]},"decision":"DECLINE","reason":"ACCOUNT_TAKEOVER","freeze":true,"stop":true},{"index":1,"when":{"all":[{"any":[{"fact":"event.memo","op":"is_missing","value":null},{"fact":"event.amount","op":"lt","value":300},{"fact":"unknown.device_trust_score","op":"gt","value":4}]},{"not":{"fact":"event.rail","op":"eq","value":"RTGS"}}]},"decision":"HOLD","reason":"MULE_ACTIVITY","freeze":false,"stop":false}]}`;
