import { inArray } from "drizzle-orm";
import { db } from "@/db";
import { projects } from "@/db/schema";
const rows = await db.select({ id: projects.id, t: projects.thumbnail, posts: projects.posts }).from(projects).where(inArray(projects.id, process.argv.slice(2)));
console.log(JSON.stringify(rows, null, 1).slice(0, 4000));
process.exit(0);
