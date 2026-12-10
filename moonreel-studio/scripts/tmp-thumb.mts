// Temporary: queues a project thumbnail redraw (delete after use).
import { enqueueThumbnail } from "@/lib/queue";
await enqueueThumbnail(process.argv[2]);
console.log("thumbnail queued");
process.exit(0);
