// Temporary: queues the given scene ids for production (delete after use).
import { enqueueScenes } from "@/lib/queue";
await enqueueScenes(process.argv.slice(2));
console.log("queued", process.argv.slice(2).join(" "));
process.exit(0);
