import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { env } from "@/lib/env";
import * as schema from "./schema";

// Reuse one pool across Next.js dev hot reloads, initialized lazily so `next build`
// never crashes when runtime DATABASE_URL / MUSE2API_KEY secrets are absent.
const globalForDb = globalThis as unknown as {
  pgPool?: Pool;
  drizzleDb?: NodePgDatabase<typeof schema>;
};

export function getPool(): Pool {
  if (!globalForDb.pgPool) {
    const connectionString =
      process.env.DATABASE_URL ||
      (process.env.NEXT_PHASE === "phase-production-build"
        ? "postgres://127.0.0.1:5432/moonreel_build_only"
        : env().DATABASE_URL);
    globalForDb.pgPool = new Pool({ connectionString, max: 10 });
  }
  return globalForDb.pgPool;
}

export function getDb(): NodePgDatabase<typeof schema> {
  if (!globalForDb.drizzleDb) {
    globalForDb.drizzleDb = drizzle(getPool(), { schema });
  }
  return globalForDb.drizzleDb;
}

export const pool: Pool = new Proxy({} as Pool, {
  get(_target, prop, receiver) {
    const instance = getPool();
    const value = Reflect.get(instance, prop, receiver);
    return typeof value === "function" ? value.bind(instance) : value;
  },
});

export const db: NodePgDatabase<typeof schema> = new Proxy({} as NodePgDatabase<typeof schema>, {
  get(_target, prop, receiver) {
    const instance = getDb();
    const value = Reflect.get(instance, prop, receiver);
    return typeof value === "function" ? value.bind(instance) : value;
  },
});

export { schema };
