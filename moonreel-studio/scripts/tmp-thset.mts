// Temporary: sets thumbnail text + youtube title for a project (delete after use).
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { projects } from "@/db/schema";
const [id, text, title] = process.argv.slice(2);
await db.update(projects).set({
  thumbnail: sql`jsonb_set(${projects.thumbnail}, '{text}', to_jsonb(${text}::text))`,
  posts: sql`jsonb_set(${projects.posts}, '{youtube,title}', to_jsonb(${title}::text))`,
}).where(eq(projects.id, id));
console.log("ok");
process.exit(0);
