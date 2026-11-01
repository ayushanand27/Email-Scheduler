/**
 * routes/emails.ts - the email API used by the dashboard.
 *
 *   POST /api/emails/schedule   take subject, body, recipients, start time, delay and hourly limit;
 *                               plan a send time for each recipient (timing.ts), save rows in MySQL,
 *                               index them in Elasticsearch and add delayed jobs to the queue.
 *   GET  /api/emails            list scheduled or sent emails
 *   GET  /api/emails/counts     numbers shown next to the Scheduled / Sent tabs
 *   GET  /api/emails/search     search through Elasticsearch (MySQL fallback)
 */
import { Router } from "express";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { RowDataPacket } from "mysql2";
import { requireAuth } from "../auth";
import { config } from "../config";
import { pool } from "../db";
import { enqueueMany, type PlannedJob } from "../queue";
import { indexEmails, searchEmailIds, type EmailDoc } from "../search";
import { hourWindowStart, planSchedule, rateKey } from "../timing";
import { usedSlots } from "../redis";
import { ensureSenders } from "./senders";
import { htmlToText } from "../text";

export const emailsRouter = Router();
emailsRouter.use(requireAuth);

const MAX_STORED_CHARS_PER_REQUEST = 100_000_000; // about 100 MB of body text across all recipient rows
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const scheduleSchema = z.object({
  subject: z.string().trim().min(1, "Subject is required").max(998).refine((s) => !/[\r\n]/.test(s), "Subject must be a single line"),
  body: z.string().trim().min(1, "Body is required").max(200_000, "Body is too long (200,000 characters at most)"),
  recipients: z.array(z.string()).min(1, "Add at least one recipient").max(5000),
  startTime: z
    .string()
    .datetime({ offset: true })
    .refine((t) => new Date(t).getTime() < Date.now() + 366 * 24 * 3600 * 1000, "Start time must be within the next year"),
  delayBetweenSeconds: z.number().min(0).max(3600),
  hourlyLimit: z.number().int().min(1).max(100000).optional(),
  senderId: z.string().optional(),
});

/** POST /api/emails/schedule - save to MySQL, then create one BullMQ delayed job per email. */
emailsRouter.post("/schedule", async (req, res) => {
  const parsed = scheduleSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request" });
  }
  const input = parsed.data;
  const userId = req.user!.id;

  const seen = new Set<string>();
  const recipients: string[] = [];
  let skipped = 0;
  for (const raw of input.recipients) {
    const r = raw.trim().toLowerCase();
    if (r.length > 254 || !EMAIL_RE.test(r) || seen.has(r)) {
      skipped++;
      continue;
    }
    seen.add(r);
    recipients.push(r);
  }
  if (recipients.length === 0) return res.status(400).json({ error: "No valid email addresses" });

  // Abuse limits. Each recipient gets its own row that stores the body, so size x recipients is what
  // the database really has to hold; and one user may not queue an unbounded amount of work.
  if (input.body.length * recipients.length > MAX_STORED_CHARS_PER_REQUEST) {
    return res.status(400).json({ error: "The message is too large for this many recipients" });
  }
  const [pend] = await pool.query<RowDataPacket[]>(
    "SELECT COUNT(*) AS n FROM emails WHERE user_id = ? AND status IN ('scheduled','sending')",
    [userId]
  );
  if (Number(pend[0].n) + recipients.length > config.MAX_PENDING_EMAILS_PER_USER) {
    return res.status(429).json({
      error: `Too many emails waiting (limit ${config.MAX_PENDING_EMAILS_PER_USER}). Wait for some to send.`,
    });
  }

  const allSenders = await ensureSenders(userId);
  const chosen = input.senderId ? allSenders.find((s) => s.id === input.senderId) : undefined;
  if (input.senderId && !chosen) return res.status(400).json({ error: "Unknown sender" });
  const senders = chosen ? [chosen] : allSenders;

  // The user's hourly limit can be lower than the server's limit, never higher.
  const hourlyLimit = Math.min(
    input.hourlyLimit ?? config.MAX_EMAILS_PER_HOUR_PER_SENDER,
    config.MAX_EMAILS_PER_HOUR_PER_SENDER
  );
  const now = Date.now();
  const alreadyUsed = await usedSlots(senders.map((s) => rateKey(s.id, hourWindowStart(now))));
  const plan = planSchedule({
    count: recipients.length,
    senderCount: senders.length,
    startMs: new Date(input.startTime).getTime(),
    delayMs: Math.round(input.delayBetweenSeconds * 1000),
    nowMs: now,
    hourlyLimit,
    alreadyUsed,
  });

  const rows = recipients.map((to, i) => ({
    id: randomUUID(),
    sender: senders[plan[i].senderIndex],
    to,
    at: plan[i].at,
    seq: i,
  }));

  const CHUNK = 500;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const slice = rows.slice(i, i + CHUNK);
    await pool.query(
      `INSERT INTO emails (id, user_id, sender_id, recipient, subject, body, scheduled_at, hourly_limit, seq)
       VALUES ?`,
      [
        slice.map((r) => [
          r.id,
          userId,
          r.sender.id,
          r.to,
          input.subject,
          input.body,
          new Date(r.at),
          hourlyLimit,
          r.seq,
        ]),
      ]
    );
  }

  const jobs: PlannedJob[] = rows.map((r) => ({
    data: { emailId: r.id, senderId: r.sender.id, userId, seq: r.seq },
    runAtMs: r.at,
  }));
  try {
    await enqueueMany(jobs);
  } catch (err) {
    // The rows are saved in MySQL, so nothing is lost: the periodic reconcile queues them within minutes.
    console.error("[schedule] queueing failed, reconcile will pick the emails up:", (err as Error).message);
  }

  const docs: EmailDoc[] = rows.map((r) => ({
    id: r.id,
    userId,
    recipient: r.to,
    subject: input.subject,
    body: htmlToText(input.body),
    status: "scheduled",
    scheduledAt: new Date(r.at).toISOString(),
    sentAt: null,
  }));
  await indexEmails(docs);

  res.status(201).json({
    scheduled: rows.length,
    skipped,
    hourlyLimit,
    firstSendAt: new Date(rows[0].at).toISOString(),
    lastSendAt: new Date(rows[rows.length - 1].at).toISOString(),
  });
});

const VIEW_STATUSES = {
  scheduled: ["scheduled", "sending"],
  sent: ["sent", "failed"],
} as const;

interface ListRow extends RowDataPacket {
  id: string;
  recipient: string;
  subject: string;
  scheduled_at: Date;
  sent_at: Date | null;
  status: string;
  error: string | null;
  body: string;
  preview_url: string | null;
  sender_email: string;
}

function toDto(r: ListRow) {
  return {
    id: r.id,
    recipient: r.recipient,
    subject: r.subject,
    scheduledAt: new Date(r.scheduled_at).toISOString(),
    sentAt: r.sent_at ? new Date(r.sent_at).toISOString() : null,
    status: r.status,
    error: r.error,
    body: r.body,
    previewUrl: r.preview_url,
    sender: r.sender_email,
  };
}

const SELECT = `SELECT e.id, e.recipient, e.subject, e.scheduled_at, e.sent_at, e.status, e.error, e.body,
                       e.preview_url, s.email AS sender_email
                  FROM emails e JOIN senders s ON s.id = e.sender_id`;

/** GET /api/emails?view=scheduled|sent&page=1&pageSize=20 */
emailsRouter.get("/", async (req, res) => {
  const view = req.query.view === "sent" ? "sent" : "scheduled";
  const page = Math.min(1000, Math.max(1, Number(req.query.page) || 1));
  const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize) || 20));
  const statuses = [...VIEW_STATUSES[view]];
  const order = view === "sent" ? "e.sent_at DESC, e.scheduled_at DESC" : "e.scheduled_at ASC";

  const [rows] = await pool.query<ListRow[]>(
    `${SELECT} WHERE e.user_id = ? AND e.status IN (?) ORDER BY ${order} LIMIT ? OFFSET ?`,
    [req.user!.id, statuses, pageSize, (page - 1) * pageSize]
  );
  const [cnt] = await pool.query<RowDataPacket[]>(
    "SELECT COUNT(*) AS n FROM emails WHERE user_id = ? AND status IN (?)",
    [req.user!.id, statuses]
  );
  res.json({ items: rows.map(toDto), total: Number(cnt[0].n), page, pageSize });
});

/** GET /api/emails/counts - numbers for the sidebar */
emailsRouter.get("/counts", async (req, res) => {
  const [rows] = await pool.query<RowDataPacket[]>(
    "SELECT status, COUNT(*) AS n FROM emails WHERE user_id = ? GROUP BY status",
    [req.user!.id]
  );
  const n = (st: string[]) => rows.filter((r) => st.includes(r.status)).reduce((a, r) => a + Number(r.n), 0);
  res.json({ scheduled: n([...VIEW_STATUSES.scheduled]), sent: n([...VIEW_STATUSES.sent]) });
});

/** GET /api/emails/search?q=...&view=scheduled|sent - Elasticsearch (MySQL fallback) */
emailsRouter.get("/search", async (req, res) => {
  const q = String(req.query.q ?? "").trim().slice(0, 100);
  if (!q) return res.json({ items: [], engine: null });
  const view = req.query.view === "sent" ? "sent" : "scheduled";
  const { ids, engine } = await searchEmailIds(req.user!.id, q, [...VIEW_STATUSES[view]], 50);
  if (ids.length === 0) return res.json({ items: [], engine });
  const [rows] = await pool.query<ListRow[]>(
    `${SELECT} WHERE e.user_id = ? AND e.id IN (?)`,
    [req.user!.id, ids]
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  res.json({
    items: ids.map((id) => byId.get(id)).filter((r): r is ListRow => Boolean(r)).map(toDto),
    engine,
  });
});
