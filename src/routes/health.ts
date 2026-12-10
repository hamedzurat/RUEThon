import { Hono } from "hono";
import { describeRoute, resolver } from "hono-openapi";
import * as v from "valibot";
import type { AppEnv } from "../types";

export const HealthResponseSchema = v.object({
  status: v.literal("ok"),
  timestamp: v.string(),
});

export const healthRoute = new Hono<AppEnv>().get(
  "/",
  describeRoute({
    description: "Health check endpoint",
    tags: ["System"],
    responses: {
      200: {
        description: "Service is healthy",
        content: {
          "application/json": {
            schema: resolver(HealthResponseSchema),
          },
        },
      },
    },
  }),
  (c) => {
    return c.json(
      {
        status: "ok" as const,
        timestamp: new Date().toISOString(),
      },
      200,
    );
  },
);
