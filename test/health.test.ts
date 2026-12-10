import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

describe("health & openapi", () => {
  it("GET /health returns ok status and valid ISO timestamp", async () => {
    const res = await SELF.fetch("http://example.com/health");
    expect(res.status).toBe(200);

    const body = await res.json<{ status: string; timestamp: string }>();
    expect(body.status).toBe("ok");
    expect(Number.isNaN(Date.parse(body.timestamp))).toBe(false);
    expect(new Date(body.timestamp).toISOString()).toBe(body.timestamp);
  });

  it("GET /openapi.json returns OpenAPI spec with /health route", async () => {
    const res = await SELF.fetch("http://example.com/openapi.json");
    expect(res.status).toBe(200);

    const spec = await res.json<{
      openapi: string;
      info: { title: string; version: string };
      paths: Record<string, { get?: unknown }>;
    }>();
    expect(spec.openapi).toMatch(/^3\./);
    expect(spec.info.title).toBe("RUEThon API");
    expect(spec.paths["/health"]?.get).toBeDefined();
    expect(spec.paths["/docs"]).toBeUndefined();
  });

  it("GET /docs serves static Scalar web UI via ASSETS without invoking worker", async () => {
    const workerRes = await SELF.fetch("http://example.com/docs");
    expect(workerRes.status).toBe(404);

    const res = await env.ASSETS.fetch("http://example.com/docs");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");

    const html = await res.text();
    expect(html).toContain("Scalar.createApiReference");
    expect(html).toContain("/openapi.json");
    expect(html).toContain("agent: { disabled: true }");
    expect(html).toContain("mcp: { disabled: true }");
    expect(html).toContain('showDeveloperTools: "never"');
  });
});
