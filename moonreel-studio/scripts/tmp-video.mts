// Temporary: one Muse clip from a local first frame (delete after use).
// Usage: tmp-video.mts <promptFile> <firstFrame> <out.mp4> [seconds]
import { readFile, writeFile } from "node:fs/promises";
import { getProvider } from "@/lib/providers";

const [promptFile, frame, out, secs] = process.argv.slice(2);
const mime = frame.endsWith(".png") ? "png" : frame.endsWith(".webp") ? "webp" : "jpeg";
const firstFrame = `data:image/${mime};base64,${(await readFile(frame)).toString("base64")}`;
const prompt = await readFile(promptFile, "utf8");
const media = await getProvider().generateVideo({ prompt, aspectRatio: "9:16", durationSeconds: Number(secs ?? 8), firstFrame });
await writeFile(out, media.data);
console.log(out, media.ext);
process.exit(0);
