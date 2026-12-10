// Temporary: requeues a project's unfinished scenes, spaced gapSeconds apart (delete after use).
import { and, asc, eq, ne } from "drizzle-orm";
import { db } from "@/db";
import { scenes } from "@/db/schema";
import { getBoss, QUEUES, type SceneProduceJob } from "@/lib/queue";
const [id, gapArg] = process.argv.slice(2);
const gap = Number(gapArg ?? 480);
const rows = await db.update(scenes).set({ status: "pending", error: null })
  .where(and(eq(scenes.projectId, id), ne(scenes.status, "done"))).returning({ id: scenes.id, index: scenes.index });
rows.sort((a, b) => a.index - b.index);
const boss = await getBoss();
const now = Date.now();
await boss.insert(QUEUES.sceneProduce, rows.map((r, i) => ({ data: { sceneId: r.id } satisfies SceneProduceJob, startAfter: new Date(now + gap * 1000 * i) })));
console.log(`requeued ${rows.length} scenes, ${gap}s apart`);
process.exit(0);
