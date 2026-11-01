/** reconcile.ts - safety net that makes MySQL and Redis agree again after a crash or restart. */
import type { RowDataPacket } from "mysql2";
import { pool } from "./db";
import { enqueueMany, type PlannedJob } from "./queue";

/**
 * Runs on every boot. BullMQ keeps delayed jobs in Redis, so a normal restart loses nothing.
 * This is the safety net for the rare cases where Redis lost data or a crash happened between
 * "row saved in MySQL" and "job added to Redis":
 *   - emails stuck in 'sending' for more than 2 minutes are released,
 *   - every still-'scheduled' email is re-enqueued. The jobId is the email id, so jobs that
 *     already exist are ignored: no duplicates, no restart from scratch.
 */
export async function reconcile(): Promise<{ requeued: number }> {
  await pool.query(
    `UPDATE emails SET status='scheduled', claimed_at=NULL
      WHERE status='sending' AND claimed_at < (NOW(3) - INTERVAL 2 MINUTE)`
  );

  let requeued = 0;
  let lastId = "";
  const PAGE = 2000;
  for (;;) {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT id, user_id, sender_id, seq, scheduled_at FROM emails
        WHERE status='scheduled' AND id > ? ORDER BY id LIMIT ?`,
      [lastId, PAGE]
    );
    if (rows.length === 0) break;
    const jobs: PlannedJob[] = rows.map((r) => ({
      data: { emailId: r.id, senderId: r.sender_id, userId: r.user_id, seq: r.seq },
      runAtMs: new Date(r.scheduled_at).getTime(),
    }));
    await enqueueMany(jobs);
    requeued += rows.length;
    lastId = rows[rows.length - 1].id;
  }
  return { requeued };
}
