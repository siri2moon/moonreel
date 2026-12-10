// Temporary: prints a project's status and its scenes (delete after use).
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { projects, scenes } from "@/db/schema";
const id = process.argv[2];
const p = await db.query.projects.findFirst({ where: eq(projects.id, id), with: { scenes: { orderBy: [asc(scenes.index)] } } });
console.log(JSON.stringify({ status: p?.status, error: p?.error, title: p?.title, final: p?.finalVideoPath }));
for (const s of p?.scenes ?? []) console.log(`#${s.index + 1} ${s.status} chain=${s.continuesPrevious} [${s.camera}]\n N: ${s.narration}\n V: ${s.visualPrompt}${s.error ? `\n E: ${s.error.slice(0, 200)}` : ""}`);
process.exit(0);
