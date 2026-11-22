/**
 * webhooks.ts - outgoing webhooks: tell the user's own server when something happens here.
 *
 * Events: email.sent, email.failed, sender.rate_limited (plus webhook.test from the Send test button).
 *
 * Flow:  worker sends an email  ->  emitWebhookEvent()  ->  one row per subscribed endpoint in
 *        webhook_deliveries + one job in the "webhook-deliver" queue  ->  deliver worker POSTs the JSON,
 *        signed with the endpoint's secret  ->  2xx = delivered, anything else = retry with backoff,
 *        and after the last try the row is marked failed (the user can press Retry in the delivery log).
 *
 * Rules that keep the email system safe:
 *  - emitting never throws into the sender: a webhook problem can not break or slow an email send.
 *  - a separate queue, so a slow customer URL never blocks emails.
 *  - delivery is at-least-once, so every request carries a stable event id (X-Outbox-Event-Id)
 *    that the receiver can use to ignore a repeat.
 */
import { Router } from "express";
import { randomBytes, randomUUID } from "node:crypto";
import dns from "node:dns/promises";
import { UnrecoverableError, Worker, type Job } from "bullmq";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { z } from "zod";
import { config, WEBHOOK_QUEUE_NAME } from "./config";
import { pool } from "./db";
import { requireAuth } from "./auth";
import { webhookQueue, type WebhookJobData } from "./queue";
import { createRedis, redis } from "./redis";
import {
  checkWebhookUrl,
  isPrivateIp,
  signPayload,
  WEBHOOK_EVENT_TYPES,
  type AnyWebhookEvent,
  type WebhookEventType,
} from "./webhookSign";

const allowPrivate = () => config.WEBHOOK_ALLOW_PRIVATE === "true";

// ---------------------------------------------------------------- emitting events

/** Build the JSON every receiver gets. */
export function buildEnvelope(eventId: string, type: AnyWebhookEvent, data: Record<string, unknown>): string {
  return JSON.stringify({ id: eventId, type, created: new Date().toISOString(), data });
}

async function createDelivery(
  endpointId: string,
  userId: string,
  eventId: string,
  type: AnyWebhookEvent,
  payload: string
): Promise<string> {
  const id = randomUUID();
  await pool.query(
    `INSERT INTO webhook_deliveries (id, endpoint_id, user_id, event_id, event_type, payload) VALUES (?,?,?,?,?,?)`,
    [id, endpointId, userId, eventId, type, payload]
  );
  await webhookQueue.add("deliver", { deliveryId: id }, { jobId: id });
  return id;
}

/**
 * Queue this event for every active endpoint of the user that subscribed to it.
 * Fire and forget: it catches its own errors, so the caller (the email worker) is never affected.
 */
export async function emitWebhookEvent(
  userId: string,
  type: WebhookEventType,
  data: Record<string, unknown>
): Promise<void> {
  try {
    const [endpoints] = await pool.query<RowDataPacket[]>(
      "SELECT id, events FROM webhook_endpoints WHERE user_id = ?",
      [userId]
    );
    const targets = endpoints.filter((e) => String(e.events).split(",").includes(type));
    if (targets.length === 0) return;
    const eventId = randomUUID();
    const payload = buildEnvelope(eventId, type, data);
    for (const e of targets) await createDelivery(e.id as string, userId, eventId, type, payload);
  } catch (err) {
    console.error("[webhook] could not queue %s: %s", type, (err as Error).message);
  }
}

/** The hourly-limit event, sent once per sender per hour window (same idea as the Slack alert). */
export async function emitRateLimited(args: {
  userId: string;
  senderId: string;
  senderEmail: string;
  limit: number;
  windowStartMs: number;
  resumeAtMs: number;
}): Promise<void> {
  try {
    const first = await redis.set(`wh-ratelimit:${args.senderId}:${args.windowStartMs}`, "1", "PX", 2 * 3600_000, "NX");
    if (first !== "OK") return;
    await emitWebhookEvent(args.userId, "sender.rate_limited", {
      senderId: args.senderId,
      senderEmail: args.senderEmail,
      hourlyLimit: args.limit,
      resumeAt: new Date(args.resumeAtMs).toISOString(),
    });
  } catch (err) {
    console.error("[webhook] rate-limit event failed:", (err as Error).message);
  }
}

// ---------------------------------------------------------------- delivering

/**
 * Resolve the host and refuse it if any address is private. Checked on every attempt, not only when the
 * endpoint is saved, because DNS can change later.
 * Known limit: the HTTP client looks the name up again when it connects, so a very fast DNS switch between
 * the two lookups could still slip through. The production answer is an egress proxy or a network rule.
 */
async function assertPublicHost(url: string): Promise<void> {
  if (allowPrivate()) return;
  const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
  const addrs = await dns.lookup(host, { all: true });
  if (addrs.length === 0 || addrs.some((a) => isPrivateIp(a.address))) {
    throw new UnrecoverableError("The address points inside our network, so it was not called");
  }
}

interface DeliveryRow extends RowDataPacket {
  id: string;
  endpoint_id: string;
  event_id: string;
  event_type: string;
  payload: string;
  status: "pending" | "delivered" | "failed";
  url: string | null;
  secret: string | null;
}

/** One job = one delivery attempt. Throws on failure so BullMQ retries with backoff. */
export async function processWebhook(job: Job<WebhookJobData>): Promise<string> {
  const [rows] = await pool.query<DeliveryRow[]>(
    `SELECT d.id, d.endpoint_id, d.event_id, d.event_type, d.payload, d.status, e.url, e.secret
       FROM webhook_deliveries d LEFT JOIN webhook_endpoints e ON e.id = d.endpoint_id
      WHERE d.id = ?`,
    [job.data.deliveryId]
  );
  const d = rows[0];
  if (!d) return "missing";
  if (d.status === "delivered") return "skipped"; // already done (a retry after a crash)

  const markFailed = (msg: string) =>
    pool.query(`UPDATE webhook_deliveries SET status='failed', error=?, last_attempt_at=NOW(3) WHERE id=?`, [
      msg.slice(0, 500),
      d.id,
    ]);

  if (!d.url || !d.secret) {
    await markFailed("The endpoint was deleted");
    return "endpoint-deleted";
  }

  await pool.query(
    `UPDATE webhook_deliveries SET status='pending', attempts=attempts+1, last_attempt_at=NOW(3) WHERE id=?`,
    [d.id]
  );

  try {
    await assertPublicHost(d.url);
    const t = Math.floor(Date.now() / 1000);
    const resp = await fetch(d.url, {
      method: "POST",
      redirect: "manual", // a redirect could send us to an internal address, so never follow one
      signal: AbortSignal.timeout(config.WEBHOOK_TIMEOUT_MS),
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "Outbox-Webhooks/1.0",
        "X-Outbox-Event": d.event_type,
        "X-Outbox-Event-Id": d.event_id,
        "X-Outbox-Delivery": d.id,
        "X-Outbox-Signature": signPayload(d.secret, t, d.payload),
      },
      body: d.payload,
    });
    await resp.body?.cancel().catch(() => undefined); // we do not need the answer body
    if (resp.status >= 200 && resp.status < 300) {
      await pool.query(
        `UPDATE webhook_deliveries SET status='delivered', response_status=?, error=NULL, delivered_at=NOW(3) WHERE id=?`,
        [resp.status, d.id]
      );
      return "delivered";
    }
    await pool.query(`UPDATE webhook_deliveries SET response_status=? WHERE id=?`, [resp.status, d.id]);
    throw new Error(`The receiver answered HTTP ${resp.status}`);
  } catch (err) {
    const msg = (err as Error).message;
    const last = err instanceof UnrecoverableError || job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
    await pool.query(`UPDATE webhook_deliveries SET error=?, status=? WHERE id=?`, [
      msg.slice(0, 500),
      last ? "failed" : "pending",
      d.id,
    ]);
    throw err;
  }
}

export function startWebhookWorker(): Worker<WebhookJobData> {
  const worker = new Worker<WebhookJobData>(WEBHOOK_QUEUE_NAME, processWebhook, {
    connection: createRedis(),
    concurrency: 5,
  });
  worker.on("failed", (job, err) => console.error("[webhook] delivery %s failed: %s", job?.id, err.message));
  worker.on("error", (err) => console.error("[webhook] worker error:", err.message));
  return worker;
}

// ---------------------------------------------------------------- HTTP API

export const webhooksRouter = Router();
webhooksRouter.use(requireAuth);

interface EndpointRow extends RowDataPacket {
  id: string;
  url: string;
  events: string;
  created_at: Date;
}

const toEndpoint = (r: EndpointRow) => ({
  id: r.id,
  url: r.url,
  events: r.events.split(","),
  createdAt: r.created_at,
});

const createSchema = z.object({
  url: z.string().trim().min(1).max(2000),
  events: z.array(z.enum(WEBHOOK_EVENT_TYPES)).min(1).optional(),
});

/** The user's endpoints (the secret is never listed again after it was created). */
webhooksRouter.get("/", async (req, res) => {
  const [rows] = await pool.query<EndpointRow[]>(
    "SELECT id, url, events, created_at FROM webhook_endpoints WHERE user_id = ? ORDER BY created_at",
    [req.user!.id]
  );
  res.json({ endpoints: rows.map(toEndpoint), eventTypes: WEBHOOK_EVENT_TYPES });
});

/** Create an endpoint. The signing secret is returned here once, and only here. */
webhooksRouter.post("/", async (req, res) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Enter a URL and pick at least one event" });
  const bad = checkWebhookUrl(parsed.data.url, allowPrivate());
  if (bad) return res.status(400).json({ error: bad });

  const [counted] = await pool.query<RowDataPacket[]>(
    "SELECT COUNT(*) AS n FROM webhook_endpoints WHERE user_id = ?",
    [req.user!.id]
  );
  if (Number(counted[0].n) >= config.WEBHOOK_MAX_ENDPOINTS_PER_USER) {
    return res.status(400).json({ error: `You can have at most ${config.WEBHOOK_MAX_ENDPOINTS_PER_USER} webhook URLs` });
  }

  const id = randomUUID();
  const secret = `whsec_${randomBytes(24).toString("hex")}`;
  const events = [...new Set(parsed.data.events ?? WEBHOOK_EVENT_TYPES)];
  await pool.query("INSERT INTO webhook_endpoints (id, user_id, url, secret, events) VALUES (?,?,?,?,?)", [
    id,
    req.user!.id,
    parsed.data.url,
    secret,
    events.join(","),
  ]);
  res.status(201).json({ endpoint: { id, url: parsed.data.url, events, createdAt: new Date() }, secret });
});

webhooksRouter.delete("/:id", async (req, res) => {
  const [r] = await pool.query<ResultSetHeader>("DELETE FROM webhook_endpoints WHERE id = ? AND user_id = ?", [
    req.params.id,
    req.user!.id,
  ]);
  if (r.affectedRows === 0) return res.status(404).json({ error: "Webhook not found" });
  res.json({ ok: true });
});

/** Send a webhook.test event to one endpoint so the user can check their receiver and signature code. */
webhooksRouter.post("/:id/test", async (req, res) => {
  const [rows] = await pool.query<RowDataPacket[]>("SELECT id FROM webhook_endpoints WHERE id = ? AND user_id = ?", [
    req.params.id,
    req.user!.id,
  ]);
  if (!rows[0]) return res.status(404).json({ error: "Webhook not found" });
  const eventId = randomUUID();
  const payload = buildEnvelope(eventId, "webhook.test", { message: "This is a test event from Outbox." });
  const deliveryId = await createDelivery(req.params.id, req.user!.id, eventId, "webhook.test", payload);
  res.status(202).json({ deliveryId });
});

/** The delivery log, newest first. Optional ?endpointId= and ?page=. */
webhooksRouter.get("/deliveries", async (req, res) => {
  const pageSize = 20;
  const page = Math.max(1, Number(req.query.page) || 1);
  const endpointId = typeof req.query.endpointId === "string" ? req.query.endpointId : null;
  const where = endpointId ? "d.user_id = ? AND d.endpoint_id = ?" : "d.user_id = ?";
  const args = endpointId ? [req.user!.id, endpointId] : [req.user!.id];
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT d.id, d.endpoint_id, e.url, d.event_id, d.event_type, d.status, d.attempts, d.response_status,
            d.error, d.created_at, d.last_attempt_at, d.delivered_at
       FROM webhook_deliveries d LEFT JOIN webhook_endpoints e ON e.id = d.endpoint_id
      WHERE ${where} ORDER BY d.created_at DESC LIMIT ? OFFSET ?`,
    [...args, pageSize, (page - 1) * pageSize]
  );
  const [cnt] = await pool.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS n FROM webhook_deliveries d WHERE ${where}`,
    args
  );
  res.json({
    items: rows.map((r) => ({
      id: r.id,
      endpointId: r.endpoint_id,
      url: r.url,
      eventId: r.event_id,
      eventType: r.event_type,
      status: r.status,
      attempts: r.attempts,
      responseStatus: r.response_status,
      error: r.error,
      createdAt: r.created_at,
      lastAttemptAt: r.last_attempt_at,
      deliveredAt: r.delivered_at,
    })),
    total: Number(cnt[0].n),
    page,
    pageSize,
  });
});

/** Send a failed (or any) delivery again, with the same body and event id. */
webhooksRouter.post("/deliveries/:id/retry", async (req, res) => {
  const [rows] = await pool.query<RowDataPacket[]>(
    "SELECT id, status FROM webhook_deliveries WHERE id = ? AND user_id = ?",
    [req.params.id, req.user!.id]
  );
  const d = rows[0];
  if (!d) return res.status(404).json({ error: "Delivery not found" });
  if (d.status === "pending") return res.status(409).json({ error: "This delivery is still being tried" });
  await pool.query("UPDATE webhook_deliveries SET status='pending', error=NULL, attempts=0 WHERE id=?", [d.id]);
  // a new job id, because BullMQ keeps the finished job under the old one
  await webhookQueue.add("deliver", { deliveryId: d.id }, { jobId: `${d.id}-r${Date.now()}` });
  res.status(202).json({ ok: true });
});
