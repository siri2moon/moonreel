import { env } from "@/lib/env";
import { getBoss } from "@/lib/queue";
import { registerAllWorkerHandlers, runWorkerStartupRecovery } from "./handlers";

async function main() {
  const boss = await getBoss();
  const museConcurrency = env().MUSE_CONCURRENCY;

  await registerAllWorkerHandlers(boss, { museConcurrency });
  // Resumes studio productions a stopped worker left half done. Several machines sharing one database
  // should let only one of them do this (MOONREEL_WORKER_RECOVERY=false on the others): a machine
  // cannot finish a production whose files live on another machine.
  if (process.env.MOONREEL_WORKER_RECOVERY === "false") {
    console.log(`Worker ready (Muse concurrency ${museConcurrency}; start-up recovery off)`);
  } else {
    const recovered = await runWorkerStartupRecovery();
    console.log(
      `Worker ready (Muse concurrency ${museConcurrency}; recovered lifecycles=${recovered.recoveredLifecycleIds.length}, generationJobs=${recovered.recoveredGenerationJobIds.length}, batchItems=${recovered.recoveredBatchItems.length})`,
    );
  }

  const shutdown = async () => {
    console.log("Stopping worker…");
    await boss.stop({ graceful: true });
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
