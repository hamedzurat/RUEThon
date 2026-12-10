import { drizzle as drizzleD1 } from "drizzle-orm/d1";
import { drizzle as drizzleDo } from "drizzle-orm/durable-sqlite";
import * as doSchema from "./do-schema";
import * as schema from "./schema";

/** Create a Drizzle ORM client bound to the Cloudflare D1 database instance. */
export function createDb(d1: D1Database) {
  return drizzleD1(d1, { schema });
}

/** Create a Drizzle ORM client bound to a Durable Object's embedded SQLite storage. */
export function createDoDb(storage: DurableObjectStorage) {
  return drizzleDo(storage, { schema: doSchema });
}

export type Database = ReturnType<typeof createDb>;
export type DoDatabase = ReturnType<typeof createDoDb>;
