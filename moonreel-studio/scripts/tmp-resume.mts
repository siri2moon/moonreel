// Temporary: queues a project's pending scenes (from scene N on), gapSeconds apart, the first one gap after now (delete after use).
import { and, asc, eq, gte } from "drizzle-orm";
import { db } from "@/db";
import { scenes } from "@/db/schema";
import { getBoss, QUEUES, type SceneProduceJob } from "@/lib/queue";
const [id, fromArg, gapArg] = process.argv.slice(2);
const gap = Number(gapArg ?? 480) * 1000;
const rows = await db.query.scenes.findMany({
  where: and(eq(scenes.projectId, id), gte(scenes.index, Number(fromArg) - 1), eq(scenes.status, "pending")),
  orderBy: [asc(scenes.index)],
  columns: { id: true, index: true },
});
const boss = await getBoss();
const now = Date.now();
await boss.insert(QUEUES.sceneProduce, rows.map((r, i) => ({ data: { sceneId: r.id } satisfies SceneProduceJob, startAfter: new Date(now + gap * (i + 1)) })));
console.log(`queued ${rows.length} scenes, ${(rows[0]?.index ?? 0) + 1}–${(rows.at(-1)?.index ?? 0) + 1}`);
process.exit(0);
