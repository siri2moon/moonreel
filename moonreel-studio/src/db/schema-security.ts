import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const secProviderAuthorizations = pgTable(
  "sec_provider_authorizations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    providerId: text("provider_id").notNull(),
    authorizedByRole: text("authorized_by_role").notNull(),
    authorizedByActor: text("authorized_by_actor").notNull(),
    isPaidOrExternal: boolean("is_paid_or_external").notNull().default(true),
    ownerExplicitlyAuthorized: boolean("owner_explicitly_authorized").notNull().default(false),
    allowedOperations: jsonb("allowed_operations").$type<string[]>().notNull().default([]),
    maxRequestsPerHour: integer("max_requests_per_hour").notNull().default(60),
    revoked: boolean("revoked").notNull().default(false),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("uq_sec_provider_authorization_provider").on(table.providerId),
    check(
      "chk_sec_paid_provider_owner_authorized",
      sql`NOT ${table.isPaidOrExternal} OR ${table.revoked} = true OR (${table.ownerExplicitlyAuthorized} = true AND ${table.authorizedByRole} = 'OWNER')`,
    ),
  ],
);

export const secAuditEvents = pgTable(
  "sec_audit_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    category: text("category").notNull(),
    eventCode: text("event_code").notNull(),
    severity: text("severity").notNull().default("INFO"),
    actorId: text("actor_id").notNull().default("anonymous"),
    actorRole: text("actor_role").notNull().default("ANONYMOUS"),
    targetResource: text("target_resource").notNull().default(""),
    allowed: boolean("allowed").notNull().default(false),
    reason: text("reason").notNull().default(""),
    redactedMetadata: jsonb("redacted_metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("idx_sec_audit_category").on(table.category),
    index("idx_sec_audit_created_at").on(table.createdAt),
  ],
);
