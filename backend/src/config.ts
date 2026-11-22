/**
 * config.ts - every setting of the app, read once from environment variables.
 *
 * Nothing is hard-coded: ports, database/Redis addresses, the hourly limit, the minimum delay
 * between emails and the worker concurrency all come from here, so the same code runs on a
 * laptop and in the cloud. zod checks the values at start-up, so a typo fails loudly.
 * Secrets (passwords, client secrets) live only in environment variables, never in git.
 */
import "dotenv/config";
import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.string().default("development"),
  PORT: z.coerce.number().default(4000),
  BACKEND_URL: z.string().default("http://localhost:4000"),
  FRONTEND_URL: z.string().default("http://localhost:5173"),
  JWT_SECRET: z.string().min(8).default("dev-secret-change-me"),
  // Comma-separated emails allowed to open the Bull Board (/admin/queues). Empty = any logged-in user
  // (fine for local use and demos). In production set it, so only operators see every user's jobs.
  ADMIN_EMAILS: z.string().optional().default(""),
  // Requests per minute allowed from one IP address (basic abuse protection on every route).
  API_RATE_LIMIT_PER_MIN: z.coerce.number().default(600),

  MYSQL_HOST: z.string().default("127.0.0.1"),
  MYSQL_PORT: z.coerce.number().default(3306),
  MYSQL_USER: z.string().default("root"),
  MYSQL_PASSWORD: z.string().default(""),
  MYSQL_DATABASE: z.string().default("email_scheduler"),
  // Managed MySQL (e.g. Aiven) needs TLS: MYSQL_SSL=true, and MYSQL_SSL_CA=<CA certificate PEM> to verify it.
  MYSQL_SSL: z.enum(["true", "false"]).default("false"),
  MYSQL_SSL_CA: z.string().optional().default(""),

  REDIS_URL: z.string().default("redis://127.0.0.1:6379"),
  // Elasticsearch. Leave ES_URL empty to use the MySQL search fallback.
  // ES_API_KEY (Elastic Cloud) or ES_USERNAME/ES_PASSWORD are optional.
  ES_URL: z.string().optional().default(""),
  ES_API_KEY: z.string().optional().default(""),
  ES_USERNAME: z.string().optional().default(""),
  ES_PASSWORD: z.string().optional().default(""),

  GOOGLE_CLIENT_ID: z.string().optional().default(""),
  GOOGLE_CLIENT_SECRET: z.string().optional().default(""),
  SLACK_CLIENT_ID: z.string().optional().default(""),
  SLACK_CLIENT_SECRET: z.string().optional().default(""),
  // Slack only accepts https redirect URLs. Locally, point this at an https tunnel
  // (e.g. https://<id>.trycloudflare.com/api/slack/callback). Defaults to BACKEND_URL.
  SLACK_REDIRECT_URI: z.string().optional().default(""),

  RUN_WORKER: z.enum(["true", "false"]).default("true"),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).default(5),
  MIN_DELAY_BETWEEN_EMAILS_MS: z.coerce.number().int().min(0).default(2000),
  MAX_EMAILS_PER_HOUR_PER_SENDER: z.coerce.number().int().min(1).default(200),

  // Local testing only: enables /auth/dev-login (never enable in production)
  DEV_LOGIN: z.enum(["true", "false"]).default("false"),

  // Abuse limits: most emails one user may have waiting at once, and how often the safety-net
  // reconcile runs (0 = only at boot).
  MAX_PENDING_EMAILS_PER_USER: z.coerce.number().int().min(1).default(20000),
  RECONCILE_INTERVAL_MS: z.coerce.number().int().min(0).default(300000),

  // Outgoing webhooks. By default only public https URLs are allowed (SSRF protection). Set
  // WEBHOOK_ALLOW_PRIVATE=true for local testing only: it allows http:// and localhost receivers.
  WEBHOOK_ALLOW_PRIVATE: z.enum(["true", "false"]).default("false"),
  WEBHOOK_MAX_ENDPOINTS_PER_USER: z.coerce.number().int().min(1).default(5),
  WEBHOOK_TIMEOUT_MS: z.coerce.number().int().min(500).default(8000),
  // First retry wait; it doubles each time (10s, 20s, 40s, 80s, 160s) for WEBHOOK_ATTEMPTS tries in all.
  WEBHOOK_RETRY_BASE_MS: z.coerce.number().int().min(1).default(10000),
  WEBHOOK_ATTEMPTS: z.coerce.number().int().min(1).default(6),

  MAIL_DRIVER: z.enum(["ethereal", "stub"]).default("ethereal"),

  // Folder with the built frontend (frontend/dist). When it exists the API also serves the UI,
  // so the whole app can run as one service on one URL.
  STATIC_DIR: z.string().optional().default("../frontend/dist"),
});

export const config = schema.parse(process.env);

// In production the session secret must be set to something private. Failing at start-up is
// better than quietly running with a secret that is printed in the source code.
if (config.NODE_ENV === "production" && (config.JWT_SECRET === "dev-secret-change-me" || config.JWT_SECRET.length < 16)) {
  throw new Error("JWT_SECRET must be set to a private value of at least 16 characters in production.");
}
if (config.NODE_ENV === "production" && config.DEV_LOGIN === "true") {
  throw new Error("DEV_LOGIN must never be enabled in production: it lets anyone log in as any email.");
}
export const QUEUE_NAME = "email-send";
export const WEBHOOK_QUEUE_NAME = "webhook-deliver";
