// Posts a finished vertical video as a reel right away and waits for the result, for the
// Telegram bot's "Đăng Reel" button. The worker does the upload; this queues it and watches.
//
//   npx tsx --env-file=.env scripts/post-reel.mts <projectId> <captionFile> [facebook|instagram|auto]
//
// "auto" (default) posts to the Facebook Page and, when the Page has one linked, its Instagram
// account. Prints one JSON line: { page, results: [{ platform, status, videoId, url, error, note }] }.
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { projects, type ReelPost } from "@/db/schema";
import { enqueueReelPost } from "@/lib/queue";

type Platform = "facebook" | "instagram";
const WAIT_MS = 12 * 60 * 1000;

const [id, captionFile, which = "auto"] = process.argv.slice(2);
if (!id || !captionFile) throw new Error("usage: post-reel.mts <projectId> <captionFile> [facebook|instagram|auto]");
const caption = readFileSync(captionFile, "utf8").trim();
if (!caption) throw new Error("empty caption");

const project = await db.query.projects.findFirst({
  where: eq(projects.id, id),
  columns: { status: true, aspectRatio: true, finalVideoPath: true },
  with: { niche: { columns: { name: true }, with: { facebookPage: { columns: { name: true, instagramId: true } } } } },
});
if (!project) throw new Error(`no project ${id}`);
const page = project.niche.facebookPage;
if (!page) throw new Error(`niche "${project.niche.name}" has no Facebook Page connected`);
if (!project.finalVideoPath) throw new Error("the video has not been rendered yet");

const platforms: Platform[] =
  which === "auto" ? (page.instagramId ? ["facebook", "instagram"] : ["facebook"]) : [which as Platform];

const column = (p: Platform) => (p === "facebook" ? projects.facebookReel : projects.instagramReel);
const queued: Platform[] = [];
for (const platform of platforms) {
  const reel: ReelPost = { status: "uploading", caption, publishAt: null, videoId: null, error: null };
  const col = column(platform);
  // Same rule as the app: only a new or failed reel is (re)posted, so a double tap never posts twice.
  const set = platform === "facebook" ? { facebookReel: reel } : { instagramReel: reel };
  const [row] = await db
    .update(projects)
    .set(set)
    .where(and(eq(projects.id, id), or(isNull(col), sql`${col}->>'status' = 'failed'`)))
    .returning({ id: projects.id });
  if (row) {
    await enqueueReelPost({ platform, kind: "project", id, publishAt: null });
    queued.push(platform);
  }
}

const url = (p: Platform, r: ReelPost | null) =>
  r?.status === "published" && r.videoId && p === "facebook" ? `https://www.facebook.com/reel/${r.videoId}` : null;

const deadline = Date.now() + WAIT_MS;
let reels: Record<Platform, ReelPost | null> = { facebook: null, instagram: null };
while (true) {
  const row = await db.query.projects.findFirst({
    where: eq(projects.id, id),
    columns: { facebookReel: true, instagramReel: true },
  });
  reels = { facebook: row?.facebookReel ?? null, instagram: row?.instagramReel ?? null };
  const pending = platforms.some((p) => reels[p]?.status === "uploading");
  if (!pending || Date.now() > deadline) break;
  await sleep(5000);
}

console.log(
  JSON.stringify({
    page: page.name,
    results: platforms.map((p) => ({
      platform: p,
      alreadyPosted: !queued.includes(p),
      status: reels[p]?.status ?? "unknown",
      videoId: reels[p]?.videoId ?? null,
      url: url(p, reels[p]),
      error: reels[p]?.error ?? null,
      note: reels[p]?.note ?? null,
    })),
  }),
);
process.exit(0);
