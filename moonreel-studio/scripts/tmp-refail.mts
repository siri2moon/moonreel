// Temporary: resets a project's failed scenes to pending and queues them gapSeconds apart (delete after use).
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { scenes } from "@/db/schema";
import { getBoss, QUEUES, type SceneProduceJob } from "@/lib/queue";
const [id, gapArg, onlyFirst] = process.argv.slice(2);
const gap = Number(gapArg ?? 240) * 1000;
const rows = await db.update(scenes).set({ status: "pending", error: null }).where(and(eq(scenes.projectId, id), eq(scenes.status, "failed"))).returning({ id: scenes.id, index: scenes.index });
rows.sort((a, b) => a.index - b.index);
const queue = onlyFirst ? rows.slice(0, 1) : rows;
const boss = await getBoss();
const now = Date.now();
await boss.insert(QUEUES.sceneProduce, queue.map((r, i) => ({ data: { sceneId: r.id } satisfies SceneProduceJob, startAfter: new Date(now + gap * i) })));
console.log(`reset ${rows.length}, queued ${queue.length}: ${queue.map((r) => r.index + 1).join(",")}`);
process.exit(0);
