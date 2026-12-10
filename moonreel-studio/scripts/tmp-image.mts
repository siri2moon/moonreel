// Temporary: one Muse image, optionally from a local reference file (delete after use).
// Usage: tmp-image.mts <prompt> <1:1|16:9|9:16> <outPath> [refPath]
import { readFile, writeFile } from "node:fs/promises";
import { getProvider } from "@/lib/providers";

const [prompt, aspectRatio, out, ref] = process.argv.slice(2);
const referenceImage = ref ? `data:image/${ref.endsWith(".png") ? "png" : "jpeg"};base64,${(await readFile(ref)).toString("base64")}` : undefined;
const media = await getProvider().generateImage({ prompt, aspectRatio: aspectRatio as "1:1", referenceImage });
await writeFile(out.replace(/\.\w+$/, media.ext), media.data);
console.log(out.replace(/\.\w+$/, media.ext));
process.exit(0);
