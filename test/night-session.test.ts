import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";

describe("NightSession Durable Object & D1", () => {
  it("maps distinct session_ids to distinct Durable Object IDs", () => {
    const id1 = env.NIGHT_SESSION.idFromName("S-1").toString();
    const id2 = env.NIGHT_SESSION.idFromName("S-2").toString();
    expect(id1).not.toBe(id2);
  });

  it("runs embedded SQLite inside NightSession via RPC", async () => {
    const stub = env.NIGHT_SESSION.get(
      env.NIGHT_SESSION.idFromName("test-session"),
    );
    expect(await stub.ping()).toEqual({ ok: 1 });
  });

  it("keeps D1 database binding operational", async () => {
    const row = await env.DB.prepare("SELECT 1 AS ok").first<{ ok: number }>();
    expect(row).toEqual({ ok: 1 });
  });
});
