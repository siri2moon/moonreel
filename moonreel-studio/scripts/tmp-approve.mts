// Temporary: edits a script, starts production and spaces the scene jobs gapSeconds apart (delete after use).
import { asc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { projects, scenes } from "@/db/schema";
import { getBoss, QUEUES, type SceneProduceJob } from "@/lib/queue";

const [id, title, editsJson, gapArg] = process.argv.slice(2);
const edits = JSON.parse(editsJson) as Record<string, { narration?: string; visualPrompt?: string; camera?: string }>;
const gap = Number(gapArg ?? 480);
const rows = await db.query.scenes.findMany({ where: eq(scenes.projectId, id), orderBy: [asc(scenes.index)], columns: { id: true, index: true } });
await db.transaction(async (tx) => {
  // One write per edited scene (at most a handful); each carries its own values.
  for (const [n, e] of Object.entries(edits)) {
    const row = rows.find((r) => r.index === Number(n) - 1)!;
    await tx.update(scenes).set(e).where(eq(scenes.id, row.id));
  }
  await tx.update(projects).set({ title, status: "producing", error: null, updatedAt: sql`now()` }).where(eq(projects.id, id));
});
const boss = await getBoss();
const now = Date.now();
await boss.insert(QUEUES.sceneProduce, rows.map((r, i) => ({ data: { sceneId: r.id } satisfies SceneProduceJob, startAfter: new Date(now + gap * 1000 * i) })));
console.log(`producing ${rows.length} scenes, ${gap}s apart`);
process.exit(0);
