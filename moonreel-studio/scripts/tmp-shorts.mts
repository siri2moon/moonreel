// Temporary: cuts Shorts for the given projects the way the app's button does (delete after use).
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { projects } from "@/db/schema";
import { enqueueShortsPlan } from "@/lib/queue";
const ids = process.argv.slice(2);
const rows = await db.update(projects).set({ shortsStatus: "writing", shortsError: null })
  .where(and(inArray(projects.id, ids), eq(projects.status, "done"))).returning({ id: projects.id });
// One queue send per project (3 here); pg-boss has no multi-send with per-job singleton keys.
for (const r of rows) await enqueueShortsPlan(r.id);
console.log(`queued ${rows.length}`);
process.exit(0);
