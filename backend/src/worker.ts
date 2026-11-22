/**
 * worker.ts - the part that actually sends emails, one job at a time.
 *
 * For every job it: (1) claims the email in MySQL so it can never be sent twice, (2) takes a slot
 * in the sender's hourly window in Redis and, if the hour is full, moves the job to the next hour
 * instead of failing it, (3) sends through SMTP and records the result.
 * Concurrency and the minimum gap between sends are configurable (see config.ts).
 */
import { DelayedError, Worker, type Job } from "bullmq";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { config, QUEUE_NAME } from "./config";
import { pool } from "./db";
import { createEtherealAccount, isAuthFailure, sendMail } from "./mailer";
import { createRedis, incrWithTtl, releaseSlot, takeSlot } from "./redis";
import type { EmailJobData } from "./queue";
import { updateEmailStatus } from "./search";
import { notifyRateLimitHit } from "./slack";
import { emitRateLimited, emitWebhookEvent } from "./webhooks";
import { HOUR_MS, hourWindowStart, nextHourWindowStart, overflowKey, overflowResumeAt, rateKey } from "./timing";

interface EmailRow extends RowDataPacket {
  id: string;
  user_id: string;
  sender_id: string;
  recipient: string;
  subject: string;
  body: string;
  hourly_limit: number;
  seq: number;
  sender_email: string;
  smtp_host: string;
  smtp_port: number;
  smtp_user: string;
  smtp_pass: string;
}

/**
 * Send one email. If the SMTP login is rejected (the throw-away Ethereal mailbox was deleted),
 * make a new mailbox, save it on the sender, and retry once, so a dead mailbox heals itself
 * instead of failing every email for that sender.
 */
async function sendWithHeal(
  row: EmailRow,
  msg: { id: string; to: string; subject: string; html: string }
): Promise<{ previewUrl: string | null }> {
  const acc = {
    email: row.sender_email,
    host: row.smtp_host,
    port: row.smtp_port,
    user: row.smtp_user,
    pass: row.smtp_pass,
  };
  try {
    return await sendMail(acc, msg);
  } catch (err) {
    if (config.MAIL_DRIVER === "stub" || !isAuthFailure(err)) throw err;
    const fresh = await createEtherealAccount();
    await pool.query(
      `UPDATE senders SET email=?, smtp_host=?, smtp_port=?, smtp_user=?, smtp_pass=? WHERE id=?`,
      [fresh.email, fresh.host, fresh.port, fresh.user, fresh.pass, row.sender_id]
    );
    console.warn("[worker] sender %s: mailbox login rejected, created a new mailbox", row.sender_id);
    return sendMail(fresh, msg);
  }
}

/**
 * One job = one email. The order of operations is what makes this safe:
 *  1. CLAIM  - atomic UPDATE ... WHERE status='scheduled'. If 0 rows changed, another worker
 *              (or an earlier run) already handled it, so we skip. This is the idempotency guard.
 *  2. LIMIT  - take a slot in this sender's current hour window (atomic Lua in Redis).
 *              If the window is full, put the email back to 'scheduled' and delay the job to the
 *              next window that still has room. Nothing is dropped and nothing fails.
 *  3. SEND   - send through SMTP, then mark 'sent'.
 */
export async function processEmail(job: Job<EmailJobData>, token?: string): Promise<string> {
  const { emailId } = job.data;

  // 1. claim (also re-claims an email stuck in 'sending' for >2 min after a crash)
  const [claim] = await pool.query<ResultSetHeader>(
    `UPDATE emails
        SET status='sending', claimed_at=NOW(3), attempts=attempts+1
      WHERE id=? AND (status='scheduled'
            OR (status='sending' AND claimed_at < (NOW(3) - INTERVAL 2 MINUTE)))`,
    [emailId]
  );
  if (claim.affectedRows === 0) return "skipped";

  // Everything between the claim and the SMTP send must hand the claim back if it fails (Redis down,
  // a database hiccup...). Otherwise BullMQ's retry finds the row still 'sending', skips it, and the
  // email is stuck.
  const releaseClaim = () =>
    pool
      .query(
        `UPDATE emails SET status='scheduled', claimed_at=NULL, attempts=GREATEST(attempts-1,0)
          WHERE id=? AND status='sending'`,
        [emailId]
      )
      .catch(() => undefined);

  let row!: EmailRow;
  let now = 0;
  let limitKey = "";
  let slot = 0;
  let alert!: (resumeAtMs: number) => void;
  try {
    const [rows] = await pool.query<EmailRow[]>(
      `SELECT e.*, s.email AS sender_email, s.smtp_host, s.smtp_port, s.smtp_user, s.smtp_pass
         FROM emails e JOIN senders s ON s.id = e.sender_id WHERE e.id=?`,
      [emailId]
    );
    const found = rows[0];
    if (!found) return "missing";
    row = found;

    // 2. hourly rate limit per sender, shared across all workers through Redis
    now = Date.now();
    const windowStart = hourWindowStart(now);
    limitKey = rateKey(row.sender_id, windowStart);
    slot = await takeSlot(limitKey, row.hourly_limit, 2 * HOUR_MS);
    alert = (resumeAtMs: number) => {
      const info = {
        userId: row.user_id,
        senderId: row.sender_id,
        senderEmail: row.sender_email,
        limit: row.hourly_limit,
        windowStartMs: windowStart,
        resumeAtMs,
      };
      void notifyRateLimitHit(info);
      void emitRateLimited(info); // the user's webhook, also once per sender per hour
    };

    if (slot === -1) {
      // Window full: reserve a place in the next window that still has room (atomic counter),
      // so jobs keep their order and are not dropped or failed.
      const position = await incrWithTtl(overflowKey(row.sender_id, windowStart), 3 * HOUR_MS);
      const resumeAt = overflowResumeAt(now, position, row.hourly_limit, config.MIN_DELAY_BETWEEN_EMAILS_MS);
      await pool.query(
        `UPDATE emails SET status='scheduled', scheduled_at=?, attempts=attempts-1, claimed_at=NULL
          WHERE id=? AND status='sending'`,
        [new Date(resumeAt), emailId]
      );
      await updateEmailStatus(emailId, {
        status: "scheduled",
        scheduledAt: new Date(resumeAt).toISOString(),
      });
      alert(resumeAt); // de-duplicated: only the first hit per sender per window sends a message
      await job.moveToDelayed(resumeAt, token);
      throw new DelayedError();
    }
  } catch (err) {
    if (!(err instanceof DelayedError)) await releaseClaim();
    throw err;
  }

  // 3. send
  try {
    const msg = { id: row.id, to: row.recipient, subject: row.subject, html: row.body };
    const { previewUrl } = await sendWithHeal(row, msg);
    // The message is already delivered here, so a short database blip must not turn into a retry
    // (which would send it twice): try the update a few times before giving up.
    for (let attempt = 1; ; attempt++) {
      try {
        await pool.query(
          `UPDATE emails SET status='sent', sent_at=NOW(3), error=NULL, preview_url=? WHERE id=?`,
          [previewUrl, emailId]
        );
        break;
      } catch (err) {
        if (attempt >= 4) throw err;
        await new Promise((r) => setTimeout(r, 250 * attempt));
      }
    }
    const sentAt = new Date().toISOString();
    await updateEmailStatus(emailId, { status: "sent", sentAt });
    void emitWebhookEvent(row.user_id, "email.sent", {
      emailId,
      recipient: row.recipient,
      subject: row.subject,
      senderId: row.sender_id,
      senderEmail: row.sender_email,
      sentAt,
      previewUrl,
    });
    // This send used the last slot of the hour: tell Slack right now.
    if (slot === row.hourly_limit) alert(nextHourWindowStart(now));
    return "sent";
  } catch (err) {
    await releaseSlot(limitKey); // a failed attempt should not eat the sender's hourly quota
    const message = (err as Error).message.slice(0, 1000);
    const lastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
    const status = lastAttempt ? "failed" : "scheduled";
    await pool.query(
      `UPDATE emails SET status=?, error=?, claimed_at=NULL, sent_at=IF(?, NOW(3), NULL) WHERE id=?`,
      [status, message, lastAttempt, emailId]
    );
    if (lastAttempt) {
      await updateEmailStatus(emailId, { status: "failed" });
      void emitWebhookEvent(row.user_id, "email.failed", {
        emailId,
        recipient: row.recipient,
        subject: row.subject,
        senderId: row.sender_id,
        senderEmail: row.sender_email,
        error: message,
        attempts: job.attemptsMade + 1,
      });
    }
    throw err; // BullMQ retries with exponential backoff until attempts run out
  }
}

export function startWorker(): Worker<EmailJobData> {
  const worker = new Worker<EmailJobData>(QUEUE_NAME, processEmail, {
    connection: createRedis(),
    concurrency: config.WORKER_CONCURRENCY,
    // Minimum gap between sends: at most 1 job is started per MIN_DELAY_BETWEEN_EMAILS_MS.
    limiter: { max: 1, duration: Math.max(1, config.MIN_DELAY_BETWEEN_EMAILS_MS) },
  });
  worker.on("failed", (job, err) => {
    if (err instanceof DelayedError) return;
    console.error("[worker] job %s failed: %s", job?.id, err.message);
  });
  worker.on("error", (err) => console.error("[worker] error:", err.message));
  return worker;
}
