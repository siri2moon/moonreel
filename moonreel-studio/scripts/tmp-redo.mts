// Temporary: rewrites one scene with a new keyframe and requeues it, like editScene (delete after use).
import { readFileSync } from "node:fs";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { projects, scenes } from "@/db/schema";
import { enqueueScenes } from "@/lib/queue";
const [projectId, n, file] = process.argv.slice(2);
const e = JSON.parse(readFileSync(file, "utf8"))[n] as { visualPrompt: string; camera: string };
const [row] = await db.update(scenes)
  .set({ ...e, status: "pending", error: null, clipPath: null, keyframePath: null })
  .where(and(eq(scenes.projectId, projectId), eq(scenes.index, Number(n) - 1)))
  .returning({ id: scenes.id });
await db.update(projects).set({ status: "producing", error: null, finalVideoPath: null, captionsPath: null }).where(eq(projects.id, projectId));
await enqueueScenes([row.id]);
console.log("requeued", row.id);
process.exit(0);
