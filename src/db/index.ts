import { drizzle } from "drizzle-orm/d1";
import * as schema from "./schema";

/** Create a Drizzle ORM client bound to the Cloudflare D1 database instance. */
export function createDb(d1: D1Database) {
  return drizzle(d1, { schema });
}

export type Database = ReturnType<typeof createDb>;
