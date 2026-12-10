// Temporary: queues Short renders by id (delete after use).
import { enqueueShortRenders } from "@/lib/queue";
await enqueueShortRenders(process.argv.slice(2));
console.log("queued");
process.exit(0);
