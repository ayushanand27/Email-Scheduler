/**
 * End-to-end check against a REAL Redis + MySQL (no mocks), with the mail driver stubbed
 * because the test machine may not reach Ethereal. Run: `npx tsx test/e2e.ts`
 *
 * Proves: scheduling, concurrency, hourly rate limit + reschedule, crash/restart persistence,
 * and no duplicate sends after restart.
 */
import { spawn, type ChildProcess } from "node:child_process";
import http from "node:http";
import mysql from "mysql2/promise";
import { Redis } from "ioredis";

const PORT = 4100;
const BASE = `http://127.0.0.1:${PORT}`;
const DB = "email_scheduler_e2e";
const env = {
  ...process.env,
  PORT: String(PORT),
  BACKEND_URL: BASE,
  MYSQL_USER: process.env.MYSQL_USER ?? "app",
  MYSQL_PASSWORD: process.env.MYSQL_PASSWORD ?? "app",
  MYSQL_DATABASE: DB,
  MAIL_DRIVER: "stub",
  DEV_LOGIN: "true",
  MIN_DELAY_BETWEEN_EMAILS_MS: "100",
  MAX_EMAILS_PER_HOUR_PER_SENDER: "50",
  WORKER_CONCURRENCY: "5",
  ES_URL: "",
};

let server: ChildProcess | null = null;
let failures = 0;

function check(name: string, ok: boolean, extra = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  (" + extra + ")" : ""}`);
  if (!ok) failures++;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function startServer() {
  server = spawn("npx", ["tsx", "src/server.ts"], { env, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout!.on("data", (d) => process.env.E2E_VERBOSE && process.stdout.write(d));
  server.stderr!.on("data", (d) => process.env.E2E_VERBOSE && process.stderr.write(d));
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${BASE}/health`);
      if (r.ok) return;
    } catch {
      /* not up yet */
    }
    await sleep(500);
  }
  throw new Error("server did not start");
}

async function crashServer() {
  // SIGKILL: no graceful shutdown, simulates a real crash / power loss.
  server?.kill("SIGKILL");
  await sleep(500);
  // npx spawns a child; make sure nothing is still listening
  await new Promise<void>((r) => spawn("pkill", ["-9", "-f", "tsx.*src/server.ts"]).on("close", () => r()));
  await sleep(500);
}

let cookie = "";
async function login(email = "e2e@example.test") {
  const r = await fetch(`${BASE}/auth/dev-login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email }),
  });
  cookie = (r.headers.get("set-cookie") ?? "").split(";")[0];
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", Cookie: cookie, ...(init?.headers ?? {}) },
  });
  return (await r.json()) as T;
}

interface Item { recipient: string; status: string; scheduledAt: string }
async function list(view: "scheduled" | "sent"): Promise<Item[]> {
  const r = await api<{ items: Item[] }>(`/api/emails?view=${view}&pageSize=100`);
  return r.items;
}

function schedule(
  prefix: string,
  n: number,
  opts: { startInSec?: number; hourlyLimit?: number; senderId?: string }
) {
  return api<{ scheduled: number }>("/api/emails/schedule", {
    method: "POST",
    body: JSON.stringify({
      subject: `Test ${prefix}`,
      body: "Hello from the e2e test",
      recipients: Array.from({ length: n }, (_, i) => `${prefix}${i}@example.test`),
      startTime: new Date(Date.now() + (opts.startInSec ?? 0) * 1000).toISOString(),
      delayBetweenSeconds: 0,
      ...(opts.hourlyLimit ? { hourlyLimit: opts.hourlyLimit } : {}),
      ...(opts.senderId ? { senderId: opts.senderId } : {}),
    }),
  });
}

async function waitFor(fn: () => Promise<boolean>, timeoutMs: number) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(500);
  }
  return false;
}

async function main() {
  // clean slate
  const root = await mysql.createConnection({
    host: "127.0.0.1",
    user: env.MYSQL_USER,
    password: env.MYSQL_PASSWORD,
  });
  await root.query(`DROP DATABASE IF EXISTS \`${DB}\``);
  await root.end();
  await new Redis().flushall();

  await startServer();
  await login();

  // --- A. basic scheduling + concurrency ---
  await schedule("a", 6, {});
  const okA = await waitFor(async () => (await list("sent")).filter((e) => e.recipient.startsWith("a")).length === 6, 20000);
  check("A. 6 scheduled emails are all sent", okA);

  // --- B. hourly limit: 2 senders x limit 2 => at most 4 of 5 go out, 1 is rescheduled ---
  // (fresh user = fresh senders, because the limit counter is per sender per hour)
  await login("limit@example.test");
  await schedule("b", 5, { hourlyLimit: 2 });
  await sleep(6000);
  const sentB = (await list("sent")).filter((e) => e.recipient.startsWith("b"));
  const pendB = (await list("scheduled")).filter((e) => e.recipient.startsWith("b"));
  check("B. hourly limit caps sends (4 sent)", sentB.length === 4, `sent=${sentB.length}`);
  check("B. over-limit email is kept, not dropped (1 scheduled)", pendB.length === 1, `scheduled=${pendB.length}`);
  const nextHour = Math.floor(Date.now() / 3600000) * 3600000 + 3600000;
  check(
    "B. over-limit email moved to the next hour window",
    pendB.length === 1 && new Date(pendB[0].scheduledAt).getTime() >= nextHour,
    pendB[0]?.scheduledAt
  );

  // --- C. crash + restart: future emails still go out, exactly once ---
  await login("restart@example.test");
  await schedule("c", 4, { startInSec: 12 });
  await sleep(1500);
  await crashServer();
  console.log("      (server killed with SIGKILL, waiting past the send time, then restarting)");
  await sleep(14000);
  const sentWhileDown = (await mysqlRows(`SELECT COUNT(*) n FROM emails WHERE recipient LIKE 'c%' AND status='sent'`))[0].n;
  check("C. nothing is sent while the server is down", Number(sentWhileDown) === 0, `sent=${sentWhileDown}`);
  await startServer();
  await login("restart@example.test");
  const okC = await waitFor(async () => (await list("sent")).filter((e) => e.recipient.startsWith("c")).length === 4, 20000);
  check("C. after restart the missed emails are sent", okC);
  const dupC = await mysqlRows(`SELECT COUNT(*) n FROM emails WHERE recipient LIKE 'c%' AND attempts <> 1`);
  check("C. each email sent exactly once (attempts = 1)", Number(dupC[0].n) === 0);

  // --- D. a second restart must not re-send anything ---
  const before = await mysqlRows(`SELECT id, sent_at FROM emails WHERE status='sent' ORDER BY id`);
  await crashServer();
  await startServer();
  await sleep(4000);
  const after = await mysqlRows(`SELECT id, sent_at FROM emails WHERE status='sent' ORDER BY id`);
  const same = JSON.stringify(before) === JSON.stringify(after);
  check("D. restart does not re-send already sent emails", same, `${before.length} sent rows unchanged`);

  // --- E. limit hit at send time (two campaigns share one sender) + live Slack call ---
  // Wait if we are too close to the end of the hour, so the test window does not roll over.
  const msLeft = 3600000 - (Date.now() % 3600000);
  if (msLeft < 40000) await sleep(msLeft + 2000);
  const slackMessages: string[] = [];
  const hook = http.createServer((req, res) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => {
      slackMessages.push(b);
      res.end("ok");
    });
  });
  await new Promise<void>((r) => hook.listen(4199, r));

  await login("slack@example.test");
  const me = await api<{ user: { id: string } }>("/api/me");
  const { senders } = await api<{ senders: { id: string }[] }>("/api/senders");
  // Slack "connected" while the server is already running: must work without a restart.
  await mysqlRows(
    `INSERT INTO slack_integrations (user_id, webhook_url, channel, team)
     VALUES ('${me.user.id}', 'http://127.0.0.1:4199/hook', '#alerts', 'test')`
  );
  await schedule("e1-", 2, { startInSec: 3, hourlyLimit: 3, senderId: senders[0].id });
  await schedule("e2-", 3, { startInSec: 3, hourlyLimit: 3, senderId: senders[0].id });
  await sleep(9000);
  const sentE = (await list("sent")).filter((e) => e.recipient.startsWith("e"));
  const pendE = (await list("scheduled")).filter((e) => e.recipient.startsWith("e"));
  check("E. shared sender sends only up to the limit (3 of 5)", sentE.length === 3, `sent=${sentE.length}`);
  const nextHourE = Math.floor(Date.now() / 3600000) * 3600000 + 3600000;
  const times = pendE.map((e) => new Date(e.scheduledAt).getTime()).sort((a, b) => a - b);
  check(
    "E. the 2 blocked emails go to the next window, in distinct ordered slots",
    pendE.length === 2 && times[0] >= nextHourE && times[1] > times[0],
    pendE.map((e) => e.scheduledAt).join(", ")
  );
  check("E. exactly one live Slack message for the limit hit", slackMessages.length === 1, `messages=${slackMessages.length}`);
  check("E. Slack message names the limit", /Hourly email limit reached/.test(slackMessages[0] ?? ""));
  hook.close();

  // --- F. API details: limit capped by server config, Bearer auth for Postman ---
  const capped = await api<{ hourlyLimit: number }>("/api/emails/schedule", {
    method: "POST",
    body: JSON.stringify({
      subject: "cap",
      body: "cap",
      recipients: ["cap@example.test"],
      startTime: new Date(Date.now() + 86400000).toISOString(),
      delayBetweenSeconds: 1,
      hourlyLimit: 99999,
    }),
  });
  check("F. hourly limit from the form is capped by MAX_EMAILS_PER_HOUR_PER_SENDER", capped.hourlyLimit === 50, `got ${capped.hourlyLimit}`);
  const bearer = await fetch(`${BASE}/api/me`, { headers: { Authorization: `Bearer ${cookie.split("=")[1]}` } });
  check("F. Bearer token works for API clients (Postman)", bearer.status === 200);
  const anon = await fetch(`${BASE}/admin/queues`);
  check("F. Bull Board requires login", anon.status === 401);
  const board = await fetch(`${BASE}/admin/queues`, { headers: { Cookie: cookie } });
  check("F. Bull Board loads for a logged-in user", board.status === 200);

  await crashServer();
  console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
  await new Redis().flushall();
  process.exit(failures === 0 ? 0 : 1);
}

async function mysqlRows(sql: string): Promise<Array<Record<string, unknown>>> {
  const c = await mysql.createConnection({
    host: "127.0.0.1",
    user: env.MYSQL_USER,
    password: env.MYSQL_PASSWORD,
    database: DB,
  });
  const [rows] = await c.query(sql);
  await c.end();
  return rows as Array<Record<string, unknown>>;
}

main().catch(async (e) => {
  console.error(e);
  await crashServer();
  process.exit(1);
});
