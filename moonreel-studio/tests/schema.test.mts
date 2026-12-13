import assert from "node:assert/strict";
import test from "node:test";
import { is } from "drizzle-orm";
import { PgTable, getTableConfig } from "drizzle-orm/pg-core";
import * as schema from "../src/db/schema";

// Postgres silently truncates identifiers to 63 bytes. drizzle-kit then sees the truncated
// constraint as a different one and drops and re-adds it on every `pnpm db:push`.
const POSTGRES_MAX_IDENTIFIER = 63;

test("every table, constraint and index name fits Postgres's identifier limit", () => {
  const tooLong: string[] = [];
  for (const value of Object.values(schema)) {
    if (!is(value, PgTable)) continue;
    const config = getTableConfig(value);
    const names = [
      config.name,
      ...config.foreignKeys.map((fk) => fk.getName()),
      ...config.primaryKeys.map((pk) => pk.getName()),
      ...config.uniqueConstraints.map((unique) => unique.getName()),
      ...config.checks.map((check) => check.name),
      ...config.indexes.map((index) => index.config.name),
      ...config.columns.filter((column) => column.isUnique).map((column) => column.uniqueName),
    ].filter((name): name is string => Boolean(name));
    for (const name of names) {
      if (name.length > POSTGRES_MAX_IDENTIFIER) tooLong.push(`${config.name}: ${name} (${name.length})`);
    }
  }
  assert.deepEqual(tooLong, [], "give these an explicit shorter name");
});
