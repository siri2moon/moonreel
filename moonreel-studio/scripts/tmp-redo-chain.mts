// Temporary: redoes one scene starting from the previous clip's last frame (bypasses the chained cast check), then requeues it (delete after use).
import { readFileSync } from "node:fs";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { projects, scenes } from "@/db/schema";
import { enqueueScenes } from "@/lib/queue";
import { extractLastFrame } from "@/lib/pipeline/render";
import { resolveKey } from "@/lib/storage";
const [projectId, n, file] = process.argv.slice(2);
const idx = Number(n) - 1;
const e = JSON.parse(readFileSync(file, "utf8"))[n] as Record<string, string>;
const prev = await db.query.scenes.findFirst({ where: and(eq(scenes.projectId, projectId), eq(scenes.index, idx - 1)), columns: { clipPath: true, status: true } });
if (prev?.status !== "done" || !prev.clipPath) throw new Error("previous scene not done");
const key = `projects/${projectId}/scenes/${String(idx).padStart(2, "0")}-keyframe.jpg`;
await extractLastFrame(resolveKey(prev.clipPath), resolveKey(key));
const [row] = await db.update(scenes)
  .set({ ...e, status: "pending", error: null, clipPath: null, keyframePath: key })
  .where(and(eq(scenes.projectId, projectId), eq(scenes.index, idx)))
  .returning({ id: scenes.id });
await db.update(projects).set({ status: "producing", error: null, finalVideoPath: null, captionsPath: null }).where(eq(projects.id, projectId));
await enqueueScenes([row.id]);
console.log("requeued", n, row.id, key);
process.exit(0);
