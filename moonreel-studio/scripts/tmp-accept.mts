// Temporary: accepts a failed scene's last clip (cast-check false positive) and queues the render when all scenes are done (delete after use).
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { projects, scenes } from "@/db/schema";
import { enqueueRender } from "@/lib/queue";
const [projectId, n] = process.argv.slice(2);
const idx = Number(n) - 1;
const key = `projects/${projectId}/scenes/${String(idx).padStart(2, "0")}.mp4`;
await db.update(scenes).set({ status: "done", clipPath: key, error: null }).where(and(eq(scenes.projectId, projectId), eq(scenes.index, idx)));
const rows = await db.query.scenes.findMany({ where: eq(scenes.projectId, projectId), columns: { status: true, clipPath: true, index: true } });
console.log(rows.map((r) => `${r.index + 1}:${r.status}:${r.clipPath}`).join(" "));
if (rows.every((r) => r.status === "done")) { await db.update(projects).set({ error: null }).where(eq(projects.id, projectId)); await enqueueRender(projectId); console.log("render queued"); }
process.exit(0);
