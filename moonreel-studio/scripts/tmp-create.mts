// Temporary: creates a project in a niche with the niche's default cast and queues its script (delete after use).
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { nicheCharacters, niches, projectCharacters, projects } from "@/db/schema";
import { enqueueScript } from "@/lib/queue";
import { mediaDuration } from "@/lib/pipeline/render";
import { resolveKey } from "@/lib/storage";

const [slug, topic, count, audioPath, castArg] = process.argv.slice(2);
// Optional comma-separated character ids replacing the niche's default cast (first = lead).
const castIds = castArg ? castArg.split(",") : null;
const audioSeconds = audioPath ? await mediaDuration(resolveKey(audioPath)) : null;
const niche = await db.query.niches.findFirst({
  where: eq(niches.slug, slug),
  with: { defaultCast: { orderBy: [asc(nicheCharacters.position)], columns: { characterId: true } } },
});
if (!niche) throw new Error(`no niche ${slug}`);
const row = await db.transaction(async (tx) => {
  const [project] = await tx
    .insert(projects)
    .values({
      nicheId: niche.id,
      topic,
      aspectRatio: niche.defaultAspectRatio,
      sceneCount: count ? Number(count) : null,
      audioPath: audioPath || null,
      audioSeconds,
      title: topic.slice(0, 80),
      status: "scripting",
    })
    .returning({ id: projects.id });
  const cast = castIds ?? niche.defaultCast.map((c) => c.characterId);
  if (cast.length) {
    await tx
      .insert(projectCharacters)
      .values(cast.map((characterId, position) => ({ projectId: project.id, characterId, position })));
  }
  return project;
});
await enqueueScript(row.id);
console.log(row.id);
process.exit(0);
