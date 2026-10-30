/**
 * queue.ts - the BullMQ queue that holds the delayed jobs (one job per email).
 *
 * A delayed job simply sleeps inside Redis until its time, then a worker picks it up. There is
 * no cron anywhere. The job id equals the email id, so adding the same email twice does nothing
 * (idempotent). Failed sends are retried 3 times with growing waits.
 */
import { Queue } from "bullmq";
import { QUEUE_NAME } from "./config";
import { createRedis } from "./redis";

export interface EmailJobData {
  emailId: string;
  senderId: string;
  userId: string;
  seq: number;
}

export const emailQueue = new Queue<EmailJobData>(QUEUE_NAME, {
  connection: createRedis(),
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: "exponential", delay: 5000 },
    removeOnComplete: { age: 24 * 3600, count: 5000 },
    removeOnFail: { age: 7 * 24 * 3600 },
  },
});

export interface PlannedJob {
  data: EmailJobData;
  runAtMs: number;
}

/**
 * Add many delayed jobs at once. The BullMQ jobId is the email's DB id, so adding
 * the same email twice is a no-op (idempotent enqueue).
 */
export async function enqueueMany(jobs: PlannedJob[]): Promise<void> {
  const now = Date.now();
  const CHUNK = 500;
  for (let i = 0; i < jobs.length; i += CHUNK) {
    const slice = jobs.slice(i, i + CHUNK);
    await emailQueue.addBulk(
      slice.map((j) => ({
        name: "send",
        data: j.data,
        opts: { jobId: j.data.emailId, delay: Math.max(0, j.runAtMs - now) },
      }))
    );
  }
}
