import { Hono } from "hono";
import { openAPIRouteHandler } from "hono-openapi";
import { healthRoute } from "./routes/health";
import type { AppEnv } from "./types";

const DOCS_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>RUEThon API Docs</title>
  </head>
  <body>
    <div id="app"></div>
    <script src="https://cdn.jsdelivr.net/npm/@scalar/api-reference"></script>
    <script>
      Scalar.createApiReference("#app", {
        url: "/openapi.json",
        agent: { disabled: true },
        mcp: { disabled: true },
        hideClientButton: true,
        showDeveloperTools: "never",
        telemetry: false,
      });
    </script>
  </body>
</html>`;

export const app = new Hono<AppEnv>().route("/health", healthRoute);

app.get("/docs", (c) => c.html(DOCS_HTML));

app.get(
  "/openapi.json",
  openAPIRouteHandler(app, {
    exclude: ["/openapi.json", "/docs"],
    documentation: {
      info: {
        title: "RUEThon API",
        version: "0.1.0",
        description: "Cloudflare Workers REST API",
      },
    },
  }),
);

export type AppType = typeof app;
