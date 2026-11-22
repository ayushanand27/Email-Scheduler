/**
 * End-to-end check of outgoing webhooks against a REAL Redis + MySQL and a real HTTP receiver.
 * Run: `npx tsx test/webhooks-e2e.ts` (Redis and MySQL must be running; mail is stubbed).
 *
 * Proves: the secret is shown once, events are signed and verifiable, retries use backoff and keep the
 * same event id, a permanently failing URL ends as "failed" and can be retried, the rate-limit and
 * failed-email events fire, other users cannot see or retry your deliveries, and the input rules apply.
 */
import { spawn, type ChildProcess } from "node:child_process";
import http from "node:http";
import mysql from "mysql2/promise";
import { Redis } from "ioredis";
import { verifySignature } from "../src/webhookSign";

const PORT = 4110;
const BASE = `http://127.0.0.1:${PORT}`;
const RECV = 4119;
const DB = "email_scheduler_wh_e2e";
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
  WEBHOOK_ALLOW_PRIVATE: "true", // the receiver below is on localhost
  WEBHOOK_RETRY_BASE_MS: "300",
  WEBHOOK_ATTEMPTS: "4",
};

let server: ChildProcess | null = null;
let failures = 0;
const oneLine = (s: string) => s.replace(/[\r\n]+/g, " ");
const check = (name: string, ok: boolean, extra = "") => {
  console.log(oneLine(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  (" + extra + ")" : ""}`));
  if (!ok) failures++;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn: () => Promise<boolean> | boolean, timeoutMs: number) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(250);
  }
  return false;
}

// ---- a tiny receiver: remembers every request; the answer is decided per path
interface Hit { path: string; headers: http.IncomingHttpHeaders; body: string }
const hits: Hit[] = [];
let flakyLeft = 2; // /flaky answers 500 this many times, then 200
let downPath = true; // /down answers 500 until this is switched off
const receiver = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    hits.push({ path: req.url ?? "", headers: req.headers, body });
    if (req.url === "/flaky" && flakyLeft > 0) {
      flakyLeft--;
      res.statusCode = 500;
    } else if (req.url === "/down" && downPath) res.statusCode = 500;
    else if (req.url === "/redirect") {
      res.statusCode = 302;
      res.setHeader("Location", "http://127.0.0.1:1/internal");
    } else res.statusCode = 200;
    res.end("ok");
  });
});

async function startServer() {
  // node (absolute path) runs tsx directly: no PATH lookup. detached = its own process group, so one kill stops everything.
  server = spawn(process.execPath, ["node_modules/tsx/dist/cli.mjs", "src/server.ts"], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  server.stdout!.on("data", (d) => process.env.E2E_VERBOSE && process.stdout.write(d));
  server.stderr!.on("data", (d) => process.env.E2E_VERBOSE && process.stderr.write(d));
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(`${BASE}/health`)).ok) return;
    } catch {
      /* not up yet */
    }
    await sleep(500);
  }
  throw new Error("server did not start");
}
async function stopServer() {
  if (server?.pid) {
    try {
      process.kill(-server.pid, "SIGKILL"); // the whole group: tsx and the server it started
    } catch {
      /* already gone */
    }
  }
  await sleep(300);
}

let cookie = "";
async function login(email: string) {
  const r = await fetch(`${BASE}/auth/dev-login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email }),
  });
  cookie = (r.headers.get("set-cookie") ?? "").split(";")[0];
}
async function call<T = any>(path: string, init?: RequestInit): Promise<{ status: number; data: T }> {
  // only ever call our own server: resolve the path against BASE and refuse any other origin
  const target = new URL(path, BASE);
  if (target.origin !== new URL(BASE).origin) throw new Error(`refusing to call ${target.origin}`);
  const r = await fetch(target, {
    ...init,
    headers: { "Content-Type": "application/json", Cookie: cookie, ...(init?.headers ?? {}) },
  });
  return { status: r.status, data: (await r.json().catch(() => ({}))) as T };
}
const schedule = (recipients: string[], opts: { hourlyLimit?: number; senderId?: string } = {}) =>
  call("/api/emails/schedule", {
    method: "POST",
    body: JSON.stringify({
      subject: "Webhook test",
      body: "hello",
      recipients,
      startTime: new Date().toISOString(),
      delayBetweenSeconds: 0,
      ...opts,
    }),
  });
const enc = encodeURIComponent;
const hookPath = (id: string, tail = "") => `/api/webhooks/${enc(id)}${tail}`;
const retryPath = (deliveryId: string) => `/api/webhooks/deliveries/${enc(deliveryId)}/retry`;
const deliveries = async (endpointId?: string) =>
  (await call<{ items: any[] }>(`/api/webhooks/deliveries${endpointId ? `?endpointId=${enc(endpointId)}` : ""}`)).data.items;
const createEndpoint = (path: string, events?: string[]) =>
  call<{ endpoint: { id: string }; secret: string; error?: string }>("/api/webhooks", {
    method: "POST",
    body: JSON.stringify({ url: `http://127.0.0.1:${RECV}${path}`, ...(events ? { events } : {}) }),
  });

async function main() {
  const root = await mysql.createConnection({ host: "127.0.0.1", user: env.MYSQL_USER, password: env.MYSQL_PASSWORD });
  await root.query(`DROP DATABASE IF EXISTS \`${DB}\``);
  await root.end();
  await new Redis().flushall();
  await new Promise<void>((r) => receiver.listen(RECV, r));
  await startServer();
  await login("hook@example.test");

  // --- 1. create: secret shown once, never listed again
  const ok = await createEndpoint("/ok");
  check("1. endpoint created (201) with a whsec_ secret", ok.status === 201 && ok.data.secret.startsWith("whsec_"));
  const listed = await call<{ endpoints: any[] }>("/api/webhooks");
  check("1. list never shows the secret", listed.data.endpoints.length === 1 && !JSON.stringify(listed.data).includes(ok.data.secret));

  // --- 2. test event: delivered and the signature verifies with the secret
  await call(hookPath(ok.data.endpoint.id, "/test"), { method: "POST" });
  const gotTest = await waitFor(() => hits.some((h) => h.path === "/ok"), 8000);
  check("2. test event reaches the receiver", gotTest);
  const th = hits.find((h) => h.path === "/ok");
  check(
    "2. signature verifies with the secret",
    !!th && verifySignature(ok.data.secret, String(th.headers["x-outbox-signature"]), th.body)
  );
  check("2. signature fails with a wrong secret", !!th && !verifySignature("whsec_wrong", String(th.headers["x-outbox-signature"]), th.body));
  check("2. headers carry event type and event id", th?.headers["x-outbox-event"] === "webhook.test" && th?.headers["x-outbox-event-id"] === JSON.parse(th!.body).id);

  // --- 3. real emails produce email.sent events
  hits.length = 0;
  await schedule(["w1@example.test", "w2@example.test", "w3@example.test"]);
  const three = await waitFor(() => hits.filter((h) => h.path === "/ok" && h.headers["x-outbox-event"] === "email.sent").length === 3, 15000);
  check("3. three sent emails -> three email.sent webhooks", three);
  const sentBody = JSON.parse(hits.find((h) => h.headers["x-outbox-event"] === "email.sent")!.body);
  check("3. payload has recipient, subject and sender", !!sentBody.data.recipient && sentBody.data.subject === "Webhook test" && !!sentBody.data.senderEmail);
  const logOk = await waitFor(async () => (await deliveries(ok.data.endpoint.id)).filter((d) => d.status === "delivered").length >= 4, 8000);
  check("3. delivery log shows them as delivered (HTTP 200)", logOk && (await deliveries()).every((d) => d.responseStatus === 200));

  // --- 4. flaky receiver: 500, 500, then 200. Same event id each time, 3 attempts, delivered
  const flaky = await createEndpoint("/flaky", ["email.sent"]);
  hits.length = 0;
  await schedule(["f1@example.test"]);
  const flakyDone = await waitFor(async () => (await deliveries(flaky.data.endpoint.id)).some((d) => d.status === "delivered"), 15000);
  const fd = (await deliveries(flaky.data.endpoint.id))[0];
  check("4. flaky receiver ends delivered after retries", flakyDone && fd.attempts === 3, `attempts=${fd?.attempts}`);
  const flakyHits = hits.filter((h) => h.path === "/flaky");
  const ids = new Set(flakyHits.map((h) => h.headers["x-outbox-event-id"]));
  check("4. every retry carries the same event id", flakyHits.length === 3 && ids.size === 1, `requests=${flakyHits.length}`);

  // --- 5. a permanently failing URL ends as failed, then a manual retry works once it is fixed
  const down = await createEndpoint("/down", ["email.sent"]);
  await schedule(["d1@example.test"]);
  const failedEnd = await waitFor(async () => (await deliveries(down.data.endpoint.id)).some((d) => d.status === "failed"), 20000);
  const dd = (await deliveries(down.data.endpoint.id))[0];
  check("5. a permanently failing URL ends as failed after 4 attempts", failedEnd && dd.attempts === 4 && dd.responseStatus === 500, `attempts=${dd?.attempts}`);
  downPath = false;
  const rr = await call(retryPath(dd.id), { method: "POST" });
  const retried = await waitFor(async () => (await deliveries(down.data.endpoint.id)).some((d) => d.status === "delivered"), 10000);
  check("5. Retry after the receiver is fixed -> delivered", rr.status === 202 && retried);

  // --- 6. redirects are never followed (could point at an internal address)
  const redir = await createEndpoint("/redirect", ["email.sent"]);
  await schedule(["r1@example.test"]);
  const redirFailed = await waitFor(async () => (await deliveries(redir.data.endpoint.id)).some((d) => d.status === "failed"), 20000);
  const rdd = (await deliveries(redir.data.endpoint.id))[0];
  check("6. a 302 redirect is not followed and counts as a failure", redirFailed && rdd.responseStatus === 302);

  // --- 7. failed email -> email.failed, with the error
  await call(hookPath(redir.data.endpoint.id), { method: "DELETE" });
  const failHook = await createEndpoint("/ok", ["email.failed"]);
  hits.length = 0;
  await schedule(["fail-me@example.test"]);
  const gotFailed = await waitFor(() => hits.some((h) => h.headers["x-outbox-event"] === "email.failed"), 40000);
  const fb = hits.find((h) => h.headers["x-outbox-event"] === "email.failed");
  check("7. a failed email sends email.failed with the error", gotFailed && JSON.parse(fb!.body).data.error.includes("simulated SMTP failure") && JSON.parse(fb!.body).data.attempts === 3);
  await call(hookPath(failHook.data.endpoint.id), { method: "DELETE" });

  // --- 8. hourly limit -> exactly one sender.rate_limited per sender per hour
  const msLeft = 3600000 - (Date.now() % 3600000);
  if (msLeft < 40000) await sleep(msLeft + 2000);
  await login("rate@example.test");
  const rate = await createEndpoint("/ok", ["sender.rate_limited"]);
  const { data: s } = await call<{ senders: { id: string }[] }>("/api/senders");
  hits.length = 0;
  await schedule(["l1@example.test", "l2@example.test", "l3@example.test", "l4@example.test"], { hourlyLimit: 2, senderId: s.senders[0].id });
  const gotRate = await waitFor(() => hits.some((h) => h.headers["x-outbox-event"] === "sender.rate_limited"), 15000);
  await sleep(2500);
  const rateHits = hits.filter((h) => h.headers["x-outbox-event"] === "sender.rate_limited");
  check("8. hitting the hourly limit sends sender.rate_limited exactly once", gotRate && rateHits.length === 1, `events=${rateHits.length}`);

  // --- 9. isolation between users
  const mine = await deliveries();
  await login("other@example.test");
  const theirs = await deliveries();
  check("9. another user sees none of these deliveries", mine.length > 0 && theirs.length === 0);
  const steal = await call(retryPath(mine[0].id), { method: "POST" });
  const stealDel = await call(hookPath(rate.data.endpoint.id), { method: "DELETE" });
  const stealTest = await call(hookPath(rate.data.endpoint.id, "/test"), { method: "POST" });
  check("9. another user cannot retry, delete or test them (404)", steal.status === 404 && stealDel.status === 404 && stealTest.status === 404);

  // --- 10. validation
  const noAuth = await fetch(`${BASE}/api/webhooks`);
  check("10. API needs a login (401)", noAuth.status === 401);
  const badUrl = await call("/api/webhooks", { method: "POST", body: JSON.stringify({ url: "not a url" }) });
  const badEvent = await call("/api/webhooks", { method: "POST", body: JSON.stringify({ url: "http://127.0.0.1:1/x", events: ["nope"] }) });
  check("10. bad URL and unknown event are rejected (400)", badUrl.status === 400 && badEvent.status === 400);
  for (let i = 0; i < 5; i++) await createEndpoint(`/n${i}`);
  const sixth = await createEndpoint("/n6");
  check("10. at most 5 endpoints per user", sixth.status === 400);

  await stopServer();
  receiver.close();
  console.log(failures === 0 ? "\nALL WEBHOOK CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(async (e) => {
  console.error(e);
  await stopServer();
  process.exit(1);
});
