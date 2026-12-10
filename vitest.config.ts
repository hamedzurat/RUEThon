import { defineConfig } from "vitest/config";
import { cloudflareTest } from "@cloudflare/vitest-pool-workers";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
  },
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.toml" },
      // Tests must never reach the real API, whatever key `.env` holds.
      miniflare: { bindings: { GROQ_API_KEY: "" } },
    }),
  ],
});
