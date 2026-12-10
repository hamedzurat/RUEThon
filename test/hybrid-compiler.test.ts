import { env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hybridRuleCompiler } from "../src/compiler/hybrid-compiler";
import { KEYWORD_TABLE } from "../src/compiler/llm-prompt";
import { GRADED_FACT_KEYWORD_SET } from "../src/domain/keywords";

const EASY =
  "If the amount is more than 10000, then decline it as card testing, and don't check any further rules.";

function compile(text: string, key: string | undefined = "test-key") {
  return hybridRuleCompiler.compileRuleset(
    {
      version: "v1",
      default: { decision: "APPROVE", reason: "NONE" },
      rules: [{ id: "R-1", priority: 1, enabled: true, text }],
    },
    { ...env, GROQ_API_KEY: key } as Env,
  );
}

function mockLlm(when: unknown) {
  const content = JSON.stringify({
    rules: [
      {
        index: 0,
        when,
        decision: "HOLD",
        reason: "MULE_ACTIVITY",
        freeze: false,
        stop: false,
      },
    ],
  });
  return vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () =>
      Response.json({ choices: [{ message: { content } }] }),
    );
}

// Rule texts differ between tests because LLM answers are cached by text.
const hard = (amount: number) =>
  `Money above ${amount} Taka: hold that one for a human, mule activity suspected, carry on with other rules.`;
const above = (value: number) => ({ fact: "event.amount", op: "gt", value });

afterEach(() => vi.restoreAllMocks());

describe("hybrid rule compiler", () => {
  it("lists every engine keyword in the LLM prompt", () => {
    // `f.out_count_{N}m: ...; N is 10, 15 or 20 only` stands for one keyword per window.
    const listed = KEYWORD_TABLE.split("\n").flatMap((line) => {
      const name = /^([a-z_]+\.[\w{}]+):/.exec(line)?.[1];
      if (!name) return [];
      if (!name.includes("{N}")) return [name];
      const windows = line.split("N is ")[1].match(/\d+/g) ?? [];
      return windows.map((n) => name.replace("{N}", n));
    });
    expect(listed.sort()).toEqual([...GRADED_FACT_KEYWORD_SET].sort());
  });

  it("runs tests without the real key from .env", () => {
    expect((env as { GROQ_API_KEY?: string }).GROQ_API_KEY).toBe("");
  });

  it("does not call the LLM for a rule the parser understands", async () => {
    const fetchSpy = mockLlm(above(1));
    expect((await compile(EASY)).ok).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("sends a hard rule to the LLM once and caches the answer", async () => {
    const fetchSpy = mockLlm(above(7000));
    for (let i = 0; i < 2; i++) {
      const res = await compile(hard(7000));
      expect(res.ok && res.ruleset.rules[0].when).toEqual(above(7000));
      expect(res.ok && res.ruleset.rules[0].outcome.decision).toBe("HOLD");
    }
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("fails compilation when the LLM invents a number or a fact", async () => {
    mockLlm(above(9999));
    expect((await compile(hard(7001))).ok).toBe(false);

    mockLlm({ fact: "f.made_up", op: "gt", value: 7002 });
    expect((await compile(hard(7002))).ok).toBe(false);
  });

  it("picks one of several comma-separated keys at random", async () => {
    const fetchSpy = mockLlm(above(7004));
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    await compile(hard(7004), "k1, k2,k3,k4");
    expect(fetchSpy.mock.calls[0][1]?.headers).toMatchObject({
      Authorization: "Bearer k3",
    });
  });

  it("moves to the next key when one is rate-limited", async () => {
    const fetchSpy = mockLlm(above(7005));
    fetchSpy.mockResolvedValueOnce(new Response(null, { status: 429 }));
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    expect((await compile(hard(7005), "k1,k2")).ok).toBe(true);
    expect(
      fetchSpy.mock.calls.map((call) =>
        new Headers(call[1]?.headers).get("Authorization"),
      ),
    ).toEqual(["Bearer k2", "Bearer k1"]);
  });

  it("tries each key once, then fails", async () => {
    const fetchSpy = mockLlm(above(7006));
    fetchSpy.mockResolvedValue(new Response(null, { status: 429 }));
    expect((await compile(hard(7006), "k1,k2,k3,k4")).ok).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(4);
  });

  it("never compiles text that is not a rule, or an always-true guess", async () => {
    mockLlm({ all: [] });
    expect((await compile("__FAIL_COMPILE__")).ok).toBe(false);
    expect((await compile(hard(7007))).ok).toBe(false);
  });

  it("behaves like the parser without an API key", async () => {
    const fetchSpy = mockLlm(above(7003));
    expect((await compile(hard(7003), "")).ok).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("keeps the parser's partial result when the LLM is down", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("down"));
    const res = await compile(
      "If the risk score is more than 80, then hold it as mule activity, and keep checking the rest.",
    );
    expect(res.ok && JSON.stringify(res.ruleset.rules[0].when)).toContain(
      "unknown.",
    );
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});
