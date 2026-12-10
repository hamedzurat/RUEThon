import { Hono } from "hono";
import { openAPIRouteHandler } from "hono-openapi";
import { decideRoute } from "./routes/decide";
import { healthRoute } from "./routes/health";
import type { AppEnv } from "./types";

export const app = new Hono<AppEnv>()
  .route("/health", healthRoute)
  .route("/decide", decideRoute);

app.get(
  "/openapi.json",
  openAPIRouteHandler(app, {
    exclude: ["/openapi.json"],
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
