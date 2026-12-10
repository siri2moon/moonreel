// Temporary: lists shorts of projects (delete after use).
import { inArray } from "drizzle-orm";
import { db } from "@/db";
import { shorts } from "@/db/schema";
const rows = await db.select().from(shorts).where(inArray(shorts.projectId, process.argv.slice(2)));
console.log(JSON.stringify(rows.map(r => ({ ...r })), null, 0).slice(0, 6000));
process.exit(0);
