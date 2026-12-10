// Temporary: rewrites several scenes from a JSON file and marks them pending without queueing (delete after use).
// Usage: tmp-redo-many.mts <project> <file with {"<n>": {visualPrompt, camera}}>
import { readFileSync } from "node:fs";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { projects, scenes } from "@/db/schema";
const [projectId, file] = process.argv.slice(2);
const edits = JSON.parse(readFileSync(file, "utf8")) as Record<string, { visualPrompt: string; camera: string }>;
await db.transaction(async (tx) => {
  // One write per edited scene (a handful); each row gets its own prompt.
  for (const [n, e] of Object.entries(edits)) {
    await tx.update(scenes).set({ ...e, status: "pending", error: null, clipPath: null, keyframePath: null })
      .where(and(eq(scenes.projectId, projectId), eq(scenes.index, Number(n) - 1)));
  }
  await tx.update(projects).set({ status: "producing", error: null, finalVideoPath: null, captionsPath: null }).where(eq(projects.id, projectId));
});
console.log("pending", Object.keys(edits).join(","));
process.exit(0);
