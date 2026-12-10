// Temporary: replaces a project's scenes with a hand-written script from a JSON file (delete after use).
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { scenes } from "@/db/schema";

const [id, file] = process.argv.slice(2);
const rows = JSON.parse(readFileSync(file, "utf8")) as { narration: string; visualPrompt: string; camera: string; characterIds: string[] }[];
await db.transaction(async (tx) => {
  await tx.delete(scenes).where(eq(scenes.projectId, id));
  await tx.insert(scenes).values(rows.map((r, index) => ({ ...r, projectId: id, index })));
});
console.log(`${rows.length} scenes written`);
process.exit(0);
