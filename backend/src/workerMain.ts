// Run the worker as its own process (scale horizontally): `npm run worker`
// with RUN_WORKER=false on the API process. Rate limits stay correct because
// counters live in Redis, not in memory.
import { migrate } from "./db";
import { startWorker } from "./worker";

await migrate();
const worker = startWorker();
console.log("[worker] started");

const stop = async () => {
  await worker.close();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
