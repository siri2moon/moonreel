// Temporary: creates characters and draws their references, optionally from another reference image (delete after use).
// Usage: tmp-cast.mts '[{"name":"Lena","appearance":"...","from":"characters/<id>/reference.webp"}]'
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { characters } from "@/db/schema";
import { getProvider } from "@/lib/providers";
import { buildCharacterReferencePrompt } from "@/lib/pipeline/prompts";
import { saveFile, toDataUrl } from "@/lib/storage";

const specs = JSON.parse(process.argv[2]) as { name: string; appearance: string; from?: string }[];
const rows = await db.insert(characters).values(specs.map(({ name, appearance }) => ({ name, appearance }))).returning();
// Muse draws one image at a time; these are HTTP calls, not DB queries.
for (const [i, c] of rows.entries()) {
  const from = specs[i].from;
  const prompt = from
    ? `${buildCharacterReferencePrompt(c)} Same woman as in the reference image: keep her face, hair and body exactly, change only the clothes.`
    : buildCharacterReferencePrompt(c);
  const media = await getProvider().generateImage({ prompt, aspectRatio: "9:16", referenceImage: from ? await toDataUrl(from) : undefined });
  const key = await saveFile(`characters/${c.id}/reference${media.ext}`, media.data);
  await db.update(characters).set({ referenceImagePath: key, referenceStatus: "ready" }).where(eq(characters.id, c.id));
  console.log(c.name, c.id, key);
}
process.exit(0);
