import { Hono } from "hono";
import { describeRoute, resolver } from "hono-openapi";
import * as v from "valibot";
import type { AppEnv } from "../types";

export const HealthResponseSchema = v.object({
  status: v.literal("ok"),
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
      },
      200,
    );
  },
);
