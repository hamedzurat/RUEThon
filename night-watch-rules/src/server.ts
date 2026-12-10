import { createServer, type IncomingMessage, type Server } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CompilationError, Compiler } from "./compiler.js";
import { evaluate } from "./engine.js";
import { loadEnv } from "./env.js";
import { isMoneyOut } from "./facts.js";

const MAX_BODY = 20 * 1024 * 1024;

async function readJson(req: IncomingMessage): Promise<any> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const p of req) {
    size += p.length;
    if (size > MAX_BODY) throw new Error("body too large");
    parts.push(p);
  }
  const d = JSON.parse(Buffer.concat(parts).toString("utf8"));
  if (!d || typeof d !== "object" || Array.isArray(d)) throw new Error("body must be a JSON object");
  return d;
}

export function makeServer(compiler: Compiler, token = process.env.ENGINE_TOKEN): Server {
  const server = createServer(async (req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(body));
    };
    try {
      const path = (req.url ?? "").split("?")[0];
      if (req.method === "GET" && path === "/health") return send(200, { status: "ok", models: compiler.targetNames.length });
      if (token && req.headers.authorization !== `Bearer ${token}`) return send(401, { error: "UNAUTHORIZED" });
      if (req.method !== "POST" || (path !== "/compile" && path !== "/evaluate")) return send(404, { error: "NOT_FOUND" });

      let b: any;
      try { b = await readJson(req); } catch (e) { return send(400, { error: "BAD_REQUEST", detail: (e as Error).message }); }

      if (path === "/compile") {
        const rs = b.ruleset;
        if (!rs?.default || !Array.isArray(rs.rules)) return send(400, { error: "BAD_REQUEST", detail: "send { ruleset }" });
        try { return send(200, { compiled: await compiler.compileRuleset(rs) }); }
        catch (e) {
          if (!(e instanceof CompilationError)) throw e;
          return send(422, { error: "COMPILATION_FAILED", failed: e.failed });
        }
      }
      if (!b.compiled?.default || !Array.isArray(b.compiled.rules) || !b.event || !Array.isArray(b.history) || !Number.isFinite(b.context?.balance))
        return send(400, { error: "BAD_REQUEST", detail: "send { compiled, event, history, context: { balance } }" });
      if (!isMoneyOut(b.event.type)) return send(400, { error: "NOT_A_MONEY_OUT_EVENT" });
      return send(200, evaluate(b.compiled, b.event, b.history, b.context));
    } catch (e) {
      console.error(e);
      if (!res.headersSent) send(500, { error: "INTERNAL" });
    }
  });
  server.keepAliveTimeout = 65_000;
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  loadEnv();
  const compiler = new Compiler();
  const port = Number(process.env.PORT) || 4000, host = process.env.HOST || "127.0.0.1";
  if (!compiler.targetNames.length) console.warn("WARNING: no GROQ_API_KEY set, /compile will answer 422");
  makeServer(compiler).listen(port, host, () => console.log(`rule engine on http://${host}:${port}, models: ${compiler.targetNames.join(", ") || "none"}`));
}
