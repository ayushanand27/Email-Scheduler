/**
 * server.ts - the front door of the backend.
 *
 * Starts the Express web server and wires everything together:
 *   - /health            tells monitors the service is up and which search engine is in use
 *   - /auth/*            Google login (see auth.ts)
 *   - /api/emails/*      schedule + list + search emails (routes/emails.ts)
 *   - /api/senders/*     the Ethereal sender mailboxes (routes/senders.ts)
 *   - /api/slack/*       connect Slack and send alerts (slack.ts)
 *   - /admin/queues      Bull Board, the live view of the job queue
 *   - everything else    serves the built React frontend (when STATIC_DIR exists)
 * On boot it also creates the MySQL tables, rebuilds any missing jobs (reconcile.ts)
 * and, unless RUN_WORKER=false, starts the worker that actually sends emails (worker.ts).
 */
import express from "express";
import type { RowDataPacket } from "mysql2";
import { existsSync } from "node:fs";
import path from "node:path";
import cors from "cors";
import cookieParser from "cookie-parser";
import { createBullBoard } from "@bull-board/api";
import { BullMQAdapter } from "@bull-board/api/bullMQAdapter";
import { ExpressAdapter } from "@bull-board/express";
import { config } from "./config";
import { migrate, pool } from "./db";
import { redis } from "./redis";
import { authRouter, requireAdmin, requireAuth } from "./auth";
import { emailQueue, webhookQueue } from "./queue";
import { reconcile } from "./reconcile";
import { ensureIndex, rebuildIndex, searchEnabled } from "./search";
import { slackRouter } from "./slack";
import { emailsRouter } from "./routes/emails";
import { sendersRouter } from "./routes/senders";
import { startWorker } from "./worker";
import { startWebhookWorker, webhooksRouter } from "./webhooks";
import rateLimit from "express-rate-limit";
import helmet from "helmet";

const app = express();
app.disable("x-powered-by"); // do not advertise "Express" to every visitor
// Standard security headers (HSTS, no-sniff, clickjacking protection...) plus a Content-Security-Policy.
// The app itself gets a strict policy. The Bull Board page (/admin/queues) ships inline scripts and styles,
// so it gets a looser (but still present) policy of its own.
const fontStyles = "https://fonts.googleapis.com";
const appCsp = helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'", fontStyles],
      fontSrc: ["'self'", "https://fonts.gstatic.com", "data:"],
      imgSrc: ["'self'", "data:", "https:"],
      connectSrc: ["'self'"],
      frameSrc: ["'self'"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'", "https://accounts.google.com", "https://slack.com"],
      frameAncestors: ["'self'"],
    },
  },
});
const boardCsp = helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:", "https:"],
      connectSrc: ["'self'"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      frameAncestors: ["'self'"],
    },
  },
});
app.use((req, res, next) => (req.path.startsWith("/admin/queues") ? boardCsp : appCsp)(req, res, next));
// Extra headers: switch off browser features the app never uses, and never let a browser or proxy cache
// private API / login / health responses (the built frontend files stay cacheable).
app.use((req, res, next) => {
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()");
  if (/^\/(api|auth|admin|health)(\/|$)/.test(req.path)) res.setHeader("Cache-Control", "no-store");
  next();
});
app.set("trust proxy", 1); // behind a cloud load balancer: use the real client IP
// Basic protection for every route: at most API_RATE_LIMIT_PER_MIN requests a minute per IP.
app.use(rateLimit({ windowMs: 60_000, limit: config.API_RATE_LIMIT_PER_MIN, standardHeaders: true, legacyHeaders: false }));
app.use(cors({ origin: config.FRONTEND_URL, credentials: true }));
app.use(express.json({ limit: "1mb" }));
app.use(cookieParser());

// true once MySQL/Redis answered and the tables are ready (the port opens before that, see main()).
let booted = false;
let bootError = "";

app.get("/health", async (_req, res) => {
  if (!booted) {
    // The web server is up but a dependency (MySQL / Redis) is not answering yet.
    if (bootError) console.error("[health] still starting:", bootError);
    return res.status(503).json({ status: "starting" });
  }
  try {
    await pool.query("SELECT 1");
    await redis.ping();
    // "Up but not sending" check: in the last 15 minutes, 3+ failed sends and none succeeded.
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT COALESCE(SUM(status='failed'),0) AS failed, COALESCE(SUM(status='sent'),0) AS sent
         FROM emails WHERE sent_at > (NOW(3) - INTERVAL 15 MINUTE)`
    );
    const failed = Number(rows[0]?.failed ?? 0);
    const sent = Number(rows[0]?.sent ?? 0);
    if (failed >= 3 && sent === 0) {
      return res.status(503).json({ status: "degraded", recentFailed: failed });
    }
    res.json({ status: "ok", search: searchEnabled ? "elasticsearch" : "mysql-fulltext", recentSent: sent, recentFailed: failed });
  } catch (err) {
    console.error("[health] check failed:", (err as Error).message); // details stay in the logs, not in the public response
    res.status(503).json({ status: "down" });
  }
});

app.use("/auth", authRouter);
app.get("/api/me", requireAuth, (req, res) => res.json({ user: req.user }));
// Limits the UI shows as defaults/maximums in the compose form.
app.get("/api/config", requireAuth, (_req, res) =>
  res.json({
    maxEmailsPerHourPerSender: config.MAX_EMAILS_PER_HOUR_PER_SENDER,
    minDelayBetweenEmailsMs: config.MIN_DELAY_BETWEEN_EMAILS_MS,
    workerConcurrency: config.WORKER_CONCURRENCY,
  })
);
app.use("/api/emails", emailsRouter);
app.use("/api/senders", sendersRouter);
app.use("/api/slack", slackRouter);
app.use("/api/webhooks", webhooksRouter);

// Live BullMQ dashboard (real-time queue visibility). Requires a logged-in session, and, when
// ADMIN_EMAILS is set, an admin email (the board shows every user's jobs).
const boardAdapter = new ExpressAdapter();
boardAdapter.setBasePath("/admin/queues");
createBullBoard({ queues: [new BullMQAdapter(emailQueue), new BullMQAdapter(webhookQueue)], serverAdapter: boardAdapter });
app.use("/admin/queues", requireAuth, requireAdmin, boardAdapter.getRouter());

// Production: serve the built React app from the same origin (one URL, no cross-site cookies).
const staticDir = path.resolve(process.cwd(), config.STATIC_DIR);
if (existsSync(path.join(staticDir, "index.html"))) {
  app.use(express.static(staticDir));
  app.get(/^\/(?!api\/|auth\/|admin\/|health).*/, (_req, res) =>
    res.sendFile(path.join(staticDir, "index.html"))
  );
}

app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error("[http]", err);
  res.status(500).json({ error: "Internal server error" });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  // Open the port first, so the platform sees a live process and /health can say "starting"
  // (instead of an unexplained 503) while MySQL / Redis are down or waking up.
  const server = app.listen(config.PORT, () => console.log(`[boot] listening on :${config.PORT}`));

  // Keep retrying until the dependencies answer, instead of crashing or hanging silently.
  for (;;) {
    try {
      await migrate();
      break;
    } catch (err) {
      bootError = (err as Error).message;
      console.error("[boot] MySQL not ready, retrying in 10s:", bootError);
      await sleep(10_000);
    }
  }
  try {
    await ensureIndex();
    // Fill the search engine from MySQL in the background (it may have just started empty).
    void rebuildIndex()
      .then((n) => n > 0 && console.log(`[search] indexed ${n} emails`))
      .catch((err) => console.error("[search] re-index failed:", (err as Error).message));
  } catch (err) {
    console.error("[search] could not prepare index:", (err as Error).message);
  }
  for (;;) {
    try {
      const { requeued } = await reconcile();
      console.log(`[boot] reconcile re-checked ${requeued} scheduled emails`);
      break;
    } catch (err) {
      bootError = (err as Error).message;
      console.error("[boot] Redis not ready, retrying in 10s:", bootError);
      await sleep(10_000);
    }
  }

  const worker = config.RUN_WORKER === "true" ? startWorker() : null;
  const webhookWorker = config.RUN_WORKER === "true" ? startWebhookWorker() : null;
  booted = true;

  // Safety net while running (not only at boot): releases emails stuck in 'sending' and queues any
  // 'scheduled' email whose job never reached Redis (for example after a short Redis outage).
  if (worker && config.RECONCILE_INTERVAL_MS > 0) {
    setInterval(() => {
      reconcile().catch((err) => console.error("[reconcile] periodic run failed:", (err as Error).message));
    }, config.RECONCILE_INTERVAL_MS).unref();
  }
  console.log(`[boot] ready | worker=${worker ? "on" : "off"} | concurrency=${config.WORKER_CONCURRENCY}`);

  const shutdown = async () => {
    server.close();
    await worker?.close(); // lets in-flight jobs finish; waiting/delayed jobs stay in Redis
    await webhookWorker?.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

// Never let one bad promise take the scheduler down; log it instead.
process.on("unhandledRejection", (err) => console.error("[process] unhandled rejection:", err));

main().catch((err) => {
  console.error("[boot] fatal:", err);
  process.exit(1);
});
