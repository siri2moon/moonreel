// Temporary: queues a project render (delete after use).
import { enqueueRender } from "@/lib/queue";
await enqueueRender(process.argv[2]);
console.log("render queued");
process.exit(0);
