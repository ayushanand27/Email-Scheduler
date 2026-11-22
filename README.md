# ReachInbox Email Scheduler

> **New to this project?** Read [`docs/START_HERE.md`](docs/START_HERE.md) first (plain language, no tech background needed). How it was deployed, and what went wrong on the way: [`docs/DEPLOYMENT_AND_LESSONS.md`](docs/DEPLOYMENT_AND_LESSONS.md). Every test, scan and review we ran, with results and decisions: [`docs/QUALITY_AND_TESTING.md`](docs/QUALITY_AND_TESTING.md).

A production-style email scheduler and dashboard.

**Live demo:** https://outbox-scheduler.agreeableglacier-6a4de57b.eastasia.azurecontainerapps.io (sign in with Google). Everything runs inside one Azure service: web app, worker, MySQL and Redis. A monitor checks `/health` every 5 minutes and emails an alert if it fails. See section 4b for what changed after the first deployment.

- **Backend:** TypeScript, Express 5, BullMQ delayed jobs on Redis (no cron), MySQL, Elasticsearch, Bull Board, Ethereal SMTP, Slack OAuth.
- **Two modes, same code.** Locally (`docker-compose`) it runs with Redis (AOF) and Elasticsearch. The live Azure deployment runs Redis and ZincSearch (an Elasticsearch-compatible engine, used through the same official Elasticsearch client) inside the app container; MySQL stays the source of truth and rebuilds every timer on boot (section 4b).
- **Frontend:** React 18, Vite, TypeScript and Tailwind CSS, built to the supplied Figma, with real Google login.

```
reachinbox-scheduler/
├── backend/            Express API + BullMQ worker (TypeScript)
│   ├── src/            config, db, redis, queue, worker, timing, auth, slack, search, routes/
│   └── test/           unit tests (vitest) + end-to-end test on real Redis/MySQL
├── frontend/           React + Vite + Tailwind (TypeScript)
│   └── src/            pages/, components/, lib/
├── samples/            leads-small.csv (5 leads), leads-1000.csv (load demo)
├── docker-compose.yml  Redis (AOF on) + MySQL + Elasticsearch
└── Dockerfile          one image: API + worker + built frontend
```

---

## 1. Run it locally

You need Node 22+ and Docker Desktop.

```bash
# 1) infrastructure: Redis (with AOF persistence), MySQL, Elasticsearch
docker compose up -d

# 2) backend (API + worker) on http://localhost:4000
cd backend
cp .env.example .env        # then fill GOOGLE_* (and SLACK_* for Slack)
npm install
npm run dev

# 3) frontend on http://localhost:5173 (new terminal)
cd frontend
npm install
npm run dev
```

Open **http://localhost:5173**. Use `localhost`, not `127.0.0.1`, so the login cookie is shared between ports 5173 and 4000.
Vite proxies `/api`, `/auth` and `/admin` to the backend.

To scale workers separately, set `RUN_WORKER=false` for the API and start any number of workers with `npm run worker`.
Workers coordinate only through Redis and MySQL.

### Ethereal Email (fake SMTP)
There is nothing to set up. The first time a user logs in, the backend calls `nodemailer.createTestAccount()` twice and stores
**two Ethereal sender mailboxes** for that user in MySQL. Every sent email gets a preview link
("Open the delivered message on Ethereal" in the email detail view). You can also log in at https://ethereal.email with the
sender's credentials stored in the `senders` table.

### Google OAuth (login)
1. Google Cloud Console → APIs & Services → Credentials → *Create OAuth client ID* → Web application.
2. Authorized JavaScript origin: `http://localhost:5173`. Authorized redirect URI: `http://localhost:4000/auth/google/callback`.
3. Put the client id and secret in `backend/.env` (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`).
4. While the OAuth consent screen is in *Testing*, add your Google account as a test user.

### Slack (rate-limit alerts)
1. https://api.slack.com/apps → *Create New App* → From scratch.
2. *OAuth & Permissions* → Bot Token Scopes → add **`incoming-webhook`**.
3. Slack only accepts **https** redirect URLs. Locally, open an https tunnel to the backend, for example
   `cloudflared tunnel --url http://localhost:4000` (or `ngrok http 4000`).
4. Add `https://<tunnel-host>/api/slack/callback` under *Redirect URLs*, and put the same URL in `SLACK_REDIRECT_URI`.
5. Put the client id and secret (*Basic Information*) in `SLACK_CLIENT_ID` and `SLACK_CLIENT_SECRET`, then restart the backend.
6. In the dashboard click **Connect Slack**, pick a channel and allow. You return to the dashboard as connected.

The OAuth `state` is a random one-time code stored in Redis for 10 minutes, mapped to the user id. Because of that, the callback works through the tunnel
even though the login cookie lives on `localhost`.

### Using the API from Postman
Every `/api` route accepts the session either as the `session` cookie or as `Authorization: Bearer <token>`.
To get the token, copy the `session` cookie value from the browser dev tools after logging in.

```http
POST http://localhost:4000/api/emails/schedule
Authorization: Bearer <token>
Content-Type: application/json

{
  "subject": "Hello",
  "body": "<p>Hi there</p>",
  "recipients": ["a@example.com", "b@example.com"],
  "startTime": "2026-10-30T10:00:00.000Z",
  "delayBetweenSeconds": 2,
  "hourlyLimit": 50
}
```

Other routes:

| Route | What it does |
|---|---|
| `GET /api/emails?view=scheduled\|sent&page=1` | list emails |
| `GET /api/emails/search?view=…&q=…` | Elasticsearch search |
| `GET /api/emails/counts` | counts for the sidebar |
| `GET /api/senders` | list senders |
| `GET /api/config` | server limits |
| `GET /admin/queues` | Bull Board (log in with Google first; if `ADMIN_EMAILS` is set, only those emails may open it; in production it stays closed until `ADMIN_EMAILS` is set) |
| `GET /health` | health check |

### Tests
```bash
cd backend && npm test            # unit tests: hour windows, schedule planning, overflow slots, html→text
cd backend && npx tsx test/e2e.ts # end-to-end on real Redis + MySQL (mail stubbed); needs both running
cd backend && npx tsx test/webhooks-e2e.ts # outgoing webhooks: signatures, retries, delivery log, isolation (same needs)
cd frontend && npm test           # CSV email extraction, preview text
```

The end-to-end script starts the real server and checks the following:
- emails are sent;
- the hourly cap holds;
- over-limit emails are rescheduled, not dropped;
- after a `SIGKILL` crash and restart, missed emails are sent exactly once and nothing is re-sent;
- two campaigns sharing one sender are capped at runtime, with the overflow moved into ordered slots in the next window;
- **exactly one** Slack message reaches a webhook that was connected while the server was already running;
- the form limit is capped by the env limit;
- Bearer auth works;
- Bull Board requires login.

---

## 2. Architecture

### The big picture

<p align="center"><img src="docs/img/architecture.png" alt="Architecture: browser, API, Redis queue and counters, worker, MySQL, Elasticsearch, Ethereal and Slack" width="100%"></p>

<details>
<summary>Text version of the diagram (Mermaid)</summary>

```mermaid
flowchart LR
    U["Browser<br/>(React app)"] -->|"schedule, list, search"| API["API server<br/>(Express)"]
    API -->|"save every email<br/>(source of truth)"| DB[("MySQL")]
    API -->|"one delayed job<br/>per email"| Q[["Queue in Redis<br/>(BullMQ)"]]
    API -->|"index for search"| ES[("Elasticsearch")]
    Q -->|"job is due"| W["Worker"]
    W -->|"send the mail"| SMTP["Ethereal SMTP"]
    W -->|"mark as sent"| DB
    W <-->|"hourly counter<br/>per sender"| R[("Redis counters")]
    W -.->|"limit reached"| SL["Slack channel"]
    BB["Bull Board<br/>/admin/queues"] -.->|"watches"| Q
    G["Google login"] -.-> API
```

</details>


In simple words: the API only **saves** the email and sets a timer for it. The worker is the one that
**sends** it when the timer ends. MySQL remembers everything, Redis keeps the timers and the hourly counts.

### What happens to one email

<p align="center"><img src="docs/img/email-flow.png" alt="What happens to one email, from Send to Sent" width="100%"></p>

<details>
<summary>Text version of the diagram (Mermaid)</summary>

```mermaid
flowchart TD
    A["You press Send in the app"] --> B["API saves the email in MySQL<br/>status = scheduled"]
    B --> C["API adds a timer (delayed job) in Redis<br/>job id = email id"]
    C --> D{"Time reached?"}
    D -- "not yet" --> D
    D -- "yes" --> E["Worker picks the job"]
    E --> F{"Did this worker claim the row?<br/>(only one worker can)"}
    F -- "no, someone else has it" --> Z1["Skip it (no double send)"]
    F -- "yes" --> G{"Does the sender still have<br/>a free slot this hour?"}
    G -- "yes" --> H["Send through SMTP"]
    H --> I["Mark as sent in MySQL"]
    G -- "no, limit reached" --> J["Move the job to the next hour<br/>(same order, nothing dropped)"]
    J --> K["Send a message to Slack<br/>(only if Slack is connected)"]
    J --> D
```

</details>


If the server stops in the middle, nothing is lost: the timers are in Redis, and on the next start the server
checks MySQL and puts back any timer that is missing (details below).

### How scheduling works
`POST /api/emails/schedule` does the following:
1. Cleans the recipient list: trims, lowercases, removes invalid addresses and de-duplicates.
2. **Plans a send time for every email** (`planSchedule` in `timing.ts`):
   - It starts at `max(startTime, now)`.
   - Each email is `delayBetweenSeconds` after the previous one.
   - Emails go round-robin over the chosen sender(s).
   - A sender never gets more than its hourly limit in one hour window. Overflow moves to the next window, keeping the order.
   - It starts from the slots each sender has **already used this hour** (read from Redis), so a second campaign does not over-book a sender.
3. Inserts the rows into MySQL in chunks of 500.
4. Adds **one BullMQ delayed job per email** with `addBulk` in chunks of 500, `delay = sendTime - now` and **`jobId = email id`**.
5. Indexes the emails in Elasticsearch.

No cron and no polling loop: Redis keeps the delayed set and BullMQ moves each job to *waiting* when its time comes.

### How persistence on restart works
- BullMQ jobs live in Redis, not in the Node process. Redis runs with **AOF** (`appendonly yes`), so delayed jobs survive a Redis restart too.
- MySQL is the source of truth. On every boot, `reconcile()` does two things:
  - It releases rows stuck in `sending` for more than 2 minutes (the process died mid-send).
  - It re-adds a job for every `scheduled` row. Because `jobId = email id`, BullMQ ignores jobs that already exist, so nothing is
    duplicated and nothing restarts from scratch. This only matters if Redis lost data or the process died between the MySQL insert and the enqueue.
- Emails whose time passed while the server was down are sent as soon as it is back. Future ones still go out at their planned time.

### Idempotency (protection against duplicate sends)
A worker first **claims** the row atomically:

```sql
UPDATE emails SET status='sending', claimed_at=NOW(3), attempts=attempts+1
 WHERE id=? AND (status='scheduled' OR (status='sending' AND claimed_at < NOW(3) - INTERVAL 2 MINUTE))
```

Only the worker that changes exactly one row may send. A row that is already `sent` is skipped. This makes retries, restarts,
reconcile and many parallel workers safe. The Message-ID is derived from the email id.

**The one window that remains (and how it is kept small).** Plain SMTP cannot give true exactly-once delivery: if the process dies
*after* the mail server accepted a message but *before* the row is marked `sent`, the same email could be claimed again after the
2-minute stale-claim wait. To keep this rare, SMTP connect/greeting/socket timeouts are 10 s / 10 s / 30 s, so a send always ends
well inside the 2-minute wait and a slow send is never picked up by a second worker. The row is marked `sent` straight after the
send returns. A provider with idempotency keys would close the last gap.

### How rate limiting and concurrency work

| Control | Setting | How it is enforced |
|---|---|---|
| Worker concurrency | `WORKER_CONCURRENCY` (default 5) | BullMQ `Worker({ concurrency })`. Several sends run in parallel and overlap slow SMTP calls. The DB claim and the Redis Lua scripts keep parallel jobs safe. |
| Minimum delay between sends | `MIN_DELAY_BETWEEN_EMAILS_MS` (**default 2000 = min 2 seconds between sends**) | BullMQ `limiter: { max: 1, duration }`. It is global for the queue and stored in Redis, so it holds across workers and instances. The compose form's "delay between emails" adds extra spacing on top. |
| Emails per hour | `MAX_EMAILS_PER_HOUR_PER_SENDER` (default 200), and the compose form's "Hourly limit" (can only be lower) | **Per sender, per clock-hour window**, with a Redis counter `rl:{senderId}:{windowStart}`. A Lua script does `GET → compare → INCR → PEXPIRE` atomically, so any number of workers or instances share one correct count. Nothing is held in memory. |

What happens when a sender's limit is reached:
1. The send that uses the **last slot** of the hour triggers the Slack alert.
2. A job that finds the window full is **not dropped or failed**:
   - The row goes back to `scheduled`.
   - The job takes a queue position from an atomic Redis counter (`rl-overflow:{sender}:{window}`).
   - It is moved with `job.moveToDelayed()` + `DelayedError` into **the next window that still has room**. The first *limit* overflow jobs fill the next hour, the next ones the hour after that, and so on.
   - Each job gets its own slot spaced by the minimum delay, so order is preserved and the jobs do not all wake up at once.
3. If a send fails, its slot is given back, so a failed attempt does not use up the quota. BullMQ retries 3 times with exponential backoff, then the email is marked `failed`.

Hour windows are UTC clock hours (`floor(now / 1h)`). For IST users a window therefore runs from hh:30 to hh:30.

### Slack notification
- **Connect Slack** starts the real OAuth v2 flow (`incoming-webhook` scope). The callback exchanges the code and stores the webhook URL, channel and team **per user** in MySQL.
- The worker posts to that webhook **the moment** a sender's hourly limit is reached. The call is live and visible in the channel.
- At most one message is sent per sender per hour window, using Redis `SET NX`.
- If the user has not connected Slack, nothing is sent and nothing crashes.
- The webhook is read from MySQL on every alert. Connecting, disconnecting or reconnecting works immediately, without a restart or redeploy.

### Outgoing webhooks
Besides Slack, a user can register their own URL (**Webhooks** link in the sidebar, or `/api/webhooks`) and get a signed JSON `POST` when something happens.

| Event | When |
|---|---|
| `email.sent` | an email was sent |
| `email.failed` | an email failed after all its retries |
| `sender.rate_limited` | a sender hit its hourly limit (once per sender per hour window) |
| `webhook.test` | the **Send test** button |

How it works:
- The worker calls `emitWebhookEvent()`, which writes one row per subscribed URL into `webhook_deliveries` and adds one job to a **separate** BullMQ queue (`webhook-deliver`). A slow or broken customer URL therefore never delays emails, and emitting never throws into the email worker.
- The delivery worker sends the JSON with an 8 s timeout. Any 2xx = delivered. Anything else (a non-2xx answer, a timeout, a network error) is retried with exponential backoff (10 s, 20 s, 40 s, 80 s, 160 s; 6 tries in all). After the last try the row is `failed`, and **Retry** in the delivery log sends it again.
- Delivery is **at-least-once**. Every request has the same `X-Outbox-Event-Id` on every try, so the receiver can ignore a repeat.
- **Signature:** `X-Outbox-Signature: t=<unix>,v1=<hex>` where `v1 = HMAC-SHA256(secret, "<t>.<raw body>")`. The time is inside the signed text and receivers should reject anything older than 5 minutes, which stops replays. The secret (`whsec_...`) is shown once when the URL is added. A copy-paste Node check is in the page and in `backend/src/webhookSign.ts` (`verifySignature`).
- **SSRF protection** (our server calls a URL the user typed): only `https://` URLs, no credentials in the URL, and no address that points inside our network (localhost, 10.x, 172.16-31.x, 192.168.x, 169.254.x cloud metadata, IPv6 private ranges). The host is resolved and checked again on **every attempt**, redirects are never followed, and the response body is ignored. Known limit: the HTTP client resolves the name again when it connects, so a very fast DNS switch between the two lookups could still get through. The real fix for that is an egress proxy or a network rule. For local testing only, `WEBHOOK_ALLOW_PRIVATE=true` allows `http://` and localhost.
- Each user can have at most 5 URLs (`WEBHOOK_MAX_ENDPOINTS_PER_USER`). Settings: `WEBHOOK_TIMEOUT_MS`, `WEBHOOK_RETRY_BASE_MS`, `WEBHOOK_ATTEMPTS`.

Sample payload (`email.sent`):

```json
{
  "id": "6f1c2a9e-...",
  "type": "email.sent",
  "created": "2026-11-22T06:10:00.000Z",
  "data": { "emailId": "...", "recipient": "a@example.com", "subject": "Hello", "senderEmail": "x@ethereal.email", "sentAt": "2026-11-22T06:10:00.000Z", "previewUrl": "https://ethereal.email/message/..." }
}
```

### Behaviour with 1000+ emails at the same time
- Scheduling is one validated request: bulk inserts and `addBulk` in chunks of 500. A 1000-row CSV schedules in well under a second.
- The planner spreads the emails over hour windows by sender limit and delay. The UI therefore shows real send times, and the worker almost never hits the limit at runtime.
- Delayed jobs cost nothing while they wait. When they fire, the limiter keeps at least 2 s between sends and the per-sender counter caps every hour.
- If several campaigns still collide on a sender at runtime, the overflow logic above pushes the extra jobs into ordered slots in later windows. Nothing is lost.
- Lists are paginated on the server (15 per page) and the dashboard refreshes every 5 s.

Use `samples/leads-1000.csv` to see this.

### Search (Elasticsearch)
Every email is indexed at schedule time. Its status, scheduled time and sent time are updated as it moves through the queue.
The search box uses a `multi_match` over subject, recipient and body, filtered by user and tab, with fuzzy matching.
Indexing is best effort: if Elasticsearch is down, scheduling and sending still work and search falls back to MySQL `LIKE`.

---

## 3. Features implemented

| Area | Feature | Where |
|---|---|---|
| Backend | Schedule API, MySQL storage | `routes/emails.ts`, `db.ts` |
| Backend | BullMQ delayed jobs, no cron | `queue.ts`, `worker.ts` |
| Backend | Multiple Ethereal senders (2 per user, choose one or rotate) | `routes/senders.ts`, `mailer.ts` |
| Backend | Persistence across restarts, reconcile on boot and every 5 min | `reconcile.ts`, MySQL (plus Redis AOF locally) |
| Backend | Idempotency (atomic DB claim + `jobId = email id`) | `worker.ts`, `queue.ts` |
| Backend | Configurable concurrency, 2 s min delay | `worker.ts`, `.env` |
| Backend | Hourly limit per sender with Redis counters, overflow to next free window | `redis.ts`, `timing.ts`, `worker.ts` |
| Backend | Slack OAuth + live alert on limit hit | `slack.ts` |
| Backend | Search: Elasticsearch locally, embedded ZincSearch (Elasticsearch API) on Azure, MySQL fallback | `search.ts`, `searchQuery.ts` |
| Backend | Bull Board live dashboard (login required) | `server.ts` → `/admin/queues` |
| Backend | Google OAuth with CSRF `state`, JWT session in an httpOnly cookie | `auth.ts` |
| Frontend | Google login page | `pages/Login.tsx` |
| Frontend | User name, email, avatar and logout | `components/Sidebar.tsx` |
| Frontend | Scheduled / Sent tabs with counts, Compose button | `components/Sidebar.tsx` |
| Frontend | Email lists with status, time, loading and empty states, pagination, search, 5 s live refresh | `pages/Dashboard.tsx`, `components/EmailList.tsx` |
| Frontend | Email detail view (sandboxed HTML body, Ethereal link) | `components/EmailDetail.tsx` |
| Frontend | Compose: From, To chips, CSV/TXT upload with detected count, subject, rich-text body, delay, hourly limit | `pages/Compose.tsx`, `components/RichEditor.tsx` |
| Frontend | Send Later: presets or custom start time → **Schedule** | `components/SendLaterDialog.tsx` |
| Frontend | Toasts for success and errors, Slack connect/disconnect, Bull Board link | `components/Toast.tsx`, `components/SlackConnect.tsx` |

---

## 4. Deploying (one URL)

The `Dockerfile` builds the frontend and serves it from Express. The UI, the API and Bull Board then share one origin, so there
are no cross-site cookie issues. Any Docker host that allows outbound SMTP (ports 587/465) works. The live demo runs on Azure Container Apps (see docs/DEPLOYMENT_AND_LESSONS.md). Many free hosts block those ports, so emails would hang there.

Two ways to run it. Both use the same image and only differ in environment variables:

| | **A. All-Azure (current live demo)** | **B. Separate services (first deployment)** |
|---|---|---|
| Web + worker | Azure Container Apps | Azure Container Apps |
| MySQL | Azure Database for MySQL (flexible server) | Aiven free MySQL (`MYSQL_SSL_CA` = Aiven CA) |
| Redis | Redis runs inside the same container: `EMBEDDED_REDIS=true` | Redis Cloud: `REDIS_URL=rediss://default:<pass>@<host>:<port>` |
| Search | ZincSearch inside the same container: `EMBEDDED_ZINC=true` (MySQL full-text fallback) | Elastic Cloud: `ES_URL`, `ES_API_KEY` |
| Outside services to watch | none | 3 (Aiven, Redis Cloud, Elastic Cloud) |

Set `BACKEND_URL` and `FRONTEND_URL` to the same public https URL. Set `SLACK_REDIRECT_URI` to `<url>/api/slack/callback`.
Add `<url>/auth/google/callback` to the Google client.

On a free plan that sleeps when idle, jobs wait in Redis and are sent as soon as the service wakes up.

---

## 4b. Production hardening (after the first deployment)

**What went wrong.** The first live version depended on five outside services. The free Aiven MySQL powered itself off after a
quiet period, and the app only opened its port after MySQL answered, so visitors saw a blank "App port is not ready" page.
Separately, the throw-away Ethereal mailbox of one sender was deleted by Ethereal, so every send for that sender failed with
`535 Authentication failed`.

**What changed (all on the `hardening` branch):**
- **Starts even when a dependency is down.** The web server opens its port first; `/health` answers `503 starting` while MySQL/Redis are
  not ready, and the boot loop retries every 10 s instead of crashing (`server.ts`).
- **Self-healing mailboxes.** On an SMTP `535`, the worker creates a new Ethereal mailbox, saves it on the sender and retries once
  (`worker.ts`, `mailer.ts`, tested in `test/mailer.test.ts`).
- **A real health check.** `/health` checks MySQL, Redis and the last 15 minutes of sends; it returns `503 degraded` when 3+ sends
  failed and none succeeded, so a monitor sees "up but not sending", not only "down".
- **Continuous monitoring.** UptimeRobot checks `/health` every 5 minutes and sends an email alert on failure.
- **Fewer moving parts.** MySQL moved to Azure (row counts verified equal before the switch: emails 1028, senders 8, users 4,
  slack_integrations 3). Redis now runs inside the app container (`docker-entrypoint.sh`, `EMBEDDED_REDIS=true`). Azure's Express
  plan allows only one container per app, so a sidecar was not possible. Search runs on **ZincSearch inside the same container** (`EMBEDDED_ZINC=true`): the app uses its normal Elasticsearch client code (`search.ts`) against it, proven by `test/es-compat.ts` in the `es-compat` workflow. Its data lives in the container, so on every boot the index is rebuilt from MySQL (`rebuildIndex`). If the engine is ever down, search falls back to a MySQL full-text index and then `LIKE`, and scheduling and sending are not affected. The search query was written in a form that both real Elasticsearch and ZincSearch run, and a status change re-indexes the whole document instead of a partial update (Zinc replaces the document on a partial update).
- **Automatic image builds.** A GitHub Action builds and pushes the Docker image on every push to `hardening`.

**Why embedded Redis is safe here.** Redis holds only the delayed-job timers and hourly counters. MySQL is the source of truth, and
`reconcile.ts` rebuilds every timer from MySQL on boot. After switching to a brand-new empty Redis, the scheduled emails were
re-queued by themselves and sent (verified on the live app). The trade-off: a restart loses the in-flight hourly counters, so the
per-sender limit window restarts.

**Scaling out (free).** One copy is enough for this app. To run several copies, they must share one Redis (hourly limits and job timers). Point `REDIS_URL` at any shared Redis (for example the Redis Cloud free tier) and leave `EMBEDDED_REDIS` off; no code change is needed. Duplicate sends are blocked by the MySQL claim in either case.

**Security checks (all run against the live app).** An OWASP ZAP baseline scan (`security-scan` workflow, runs weekly or by hand) passed 61 checks with 0 failures. Trivy on the final Docker image reports 1 medium finding (the `uuid` item below); Semgrep found no code issues. Manual probes confirmed: every API and queue-dashboard route returns 401 without a login, CORS only allows the app's own origin, no files leak through odd paths, all SQL uses placeholders, search text is sanitised, and email bodies render in a sandboxed frame under a strict Content-Security-Policy. After the scan, `Permissions-Policy` and `Cache-Control: no-store` (API, login, health) were added. Warnings left on purpose: *Cross-Origin-Embedder-Policy* (would block Google Fonts and profile pictures), *SRI on the Google Fonts stylesheet* (Google changes that file), and informational notes about caching of the static frontend files.

**Dependencies.** Known vulnerabilities went from 9 + 9 (several critical, all in test/build tools) to 2 moderate in the backend and 2 moderate in the frontend, checked with `npm audit`. The backend 2 are a `uuid` buffer-bounds issue inside Google's auth library; it only applies to a call form (`uuid(…, buf)`) the library does not use. The frontend 2 are in `react-router` 6.x; the fix is a major upgrade to 7.x, which is left out on purpose because it changes routing code and the app only uses plain client-side routes. `zod` was upgraded to 4.x (the real schema was re-tested: same error messages), and `vite`, `vitest` and `happy-dom` to versions that run on Node 20 and 22.

**Review round (other AI models + fixes).** The code was reviewed by ChatGPT, DeepSeek and Grok and every claim was checked against the code. Real findings fixed:
- *Stuck emails.* If Redis or MySQL failed right after an email was claimed, the retry skipped it and it stayed `sending`. The claim is now handed back on any failure before the send, and a safety-net reconcile also runs every 5 minutes (`RECONCILE_INTERVAL_MS`), not only at boot.
- *Storage abuse.* One request could store a 5 MB body once per recipient. Now: body at most 200,000 characters, at most 100 MB stored per request, at most 20,000 waiting emails per user, JSON requests at most 1 MB, start date within one year, subjects on one line.
- *Quota bypass.* A user could create unlimited sender mailboxes (each with its own hourly limit). Now 5 per user.
- *Login.* `DEV_LOGIN` makes the server refuse to start in production; Google accounts must have a verified email; JWT verification is pinned to HS256; the Slack link can only be finished by the account that started it; the session cookie is `Secure` whenever `NODE_ENV=production`.
- *Information leak.* `/health` returns only a generic status; details go to the server log.
- Smaller: the marking of an email as sent is retried (a database blip after delivery no longer causes a second send), `sent_at` is indexed, first-login races are handled, Node 22 replaces the end-of-life Node 20.
Claims checked and **rejected**: "Express 4 hangs on async errors" (the app is on Express 5) and "the last retry is skipped" (BullMQ 5 counts attempts from 0).

**Accepted risks (documented, not hidden).** Delivery is at-least-once: if the SMTP server accepts a mail and the database then stays down for several seconds, a retry can send it twice. Mailbox passwords and Slack webhooks are stored as plain text in MySQL (the database needs its password and TLS). Logout clears the cookie but does not revoke a copied token (7-day expiry). Email HTML is not sanitised before sending (fine for the Ethereal fake inbox; sanitise before using a real SMTP provider). The minimum gap between sends and the hourly counters are per service, not per tenant.

**Tests.** 26 backend and 6 frontend unit tests pass, `tsc --noEmit` is clean, and an end-to-end run (`backend/test/e2e.ts`) checks scheduling, the hourly limit, crash/restart with exactly-once sending, Slack alerts and login. Both deployment modes use the same code; only environment variables differ.

---

## 4c. Problems we hit, and where this stands against the assignment

**Problems met after the first deployment, and how each was solved**

| Problem | What happened | Fix |
|---|---|---|
| Five outside services | App, MySQL (Aiven), Redis (Redis Cloud), Elasticsearch and the mailbox service all had to be up. Aiven's free MySQL switched itself off and the app showed "App port is not ready". | Everything now runs in Azure: one Container App (web + worker + Redis + search) and Azure MySQL. Boot no longer waits for the database. |
| One container only | Azure's Express plan allows no sidecar containers. | Redis and ZincSearch are started inside the app container (`docker-entrypoint.sh`). Both are rebuilt from MySQL on boot. |
| Elasticsearch in Azure | A real Elasticsearch needs about 2 GB of memory all day; an outside one is a new dependency. | ZincSearch (Elasticsearch-compatible, about 130 MB) is embedded. The unchanged Elasticsearch client was tested against it (`es-compat` workflow); two incompatibilities were found and fixed. If it is down, search falls back to MySQL. |
| Dead mailbox | Ethereal deleted a sender's throw-away mailbox, so every send failed with `535`. | The worker creates a new mailbox and retries once. |
| Stuck emails | A failure right after an email was claimed left it in `sending` forever. | The claim is handed back on failure, and a safety-net reconcile runs every 5 minutes. |
| Abuse and cost | One request could store gigabytes; users could multiply their hourly limit. | Size, pending-email and sender caps (see "Review round" above). |
| Old dependencies | Dozens of alerts, mostly in test tools; Node 20 reached end of life. | Dependencies upgraded, Node 22, scans in CI. |

**Assignment checklist**

| Requirement | Status | Where |
|---|---|---|
| TypeScript, Express, BullMQ + Redis, MySQL, Ethereal | Done | `backend/src` |
| Schedule via API, stored in MySQL | Done | `routes/emails.ts`, `db.ts` |
| BullMQ delayed jobs, no cron | Done (the 5-minute reconcile only re-queues lost timers; all sending is BullMQ) | `queue.ts`, `worker.ts` |
| Multiple senders via Ethereal | Done | `routes/senders.ts`, `mailer.ts` |
| Searchable through Elasticsearch | Done: Elasticsearch locally, ZincSearch (Elasticsearch API) on Azure | `search.ts`, `test/es-compat.ts` |
| Live BullMQ dashboard | Done (Bull Board, login required) | `/admin/queues` |
| Survives restarts, no duplicates | Done, tested end to end (`backend/test/e2e.ts`) | `reconcile.ts`, `worker.ts` |
| Configurable concurrency | Done | `WORKER_CONCURRENCY` |
| Minimum delay between sends | Done, 2 s by default | `MIN_DELAY_BETWEEN_EMAILS_MS` |
| Hourly limit, safe across workers, no dropped jobs | Done: Redis counters, overflow to the next free hour in order | `redis.ts`, `timing.ts` |
| Slack OAuth and a live message on limit hit | Done, per user, works after connecting later | `slack.ts` |
| 1000+ emails at once | Handled by the same limit and overflow logic | section 2 |
| Idempotency | Done: atomic MySQL claim plus job id = email id | `worker.ts`, `queue.ts` |
| Google login, header with name/email/avatar, logout | Done | `auth.ts`, `Sidebar.tsx` |
| Dashboard with Scheduled and Sent tabs, Compose button | Done | `Dashboard.tsx` |
| Compose: subject, body, CSV upload with count, start time, delay, hourly limit | Done | `Compose.tsx` |
| Tables with loading and empty states; Sent shows sent time and sent/failed | Done | `EmailList.tsx` |
| Clean frontend structure, reusable components, TypeScript, toasts | Done | `frontend/src` |
| README, demo video, trade-offs, private repo with access granted | Done | this file |

**Known limits.** Mail goes to Ethereal (fake inbox); one running copy; plain-text mailbox secrets; at-least-once delivery. The full list is in section 4b and `docs/SECURITY_TESTING.md`.

---

## 5. Assumptions and trade-offs
- **Figma:** the UI follows the Figma: login, sidebar with user card, Compose, Scheduled/Sent, list rows, email detail, full-page compose and the Send Later popup.
  - The Figma shows name, email and avatar at the top of the sidebar, so that is the header.
  - The Figma login also has an email/password form. The form is drawn, but only Google login works (the brief asks for real Google OAuth), so submitting it shows a short "not enabled" message.
  - Attachments are not implemented. The paperclip in the compose header opens the recipient-list upload and shows how many lists were added.
  - Star is a per-session marker. Archive and delete in the email view show a "not available in this demo" message.
- **Delivery guarantee:** at-least-once with a DB claim. If a process dies after the SMTP server accepted a message but before the
  row is marked `sent`, the 2-minute stale-claim recovery can send that one email again. True exactly-once over SMTP needs
  provider-side idempotency keys.
- **Minimum delay:** the 2 s minimum delay is global for the queue (BullMQ limiter). That keeps it simple and safe across workers.
  A per-sender delay would allow more parallel throughput across senders.
- **Hourly limit:** the limit is per sender. When two campaigns with different limits share a sender, each email is checked against its own campaign's limit on the shared counter.
- **Bodies:** bodies are HTML from the editor. They are sent with a plain-text part and shown in a sandboxed iframe.
- **Times:** stored in UTC. The compose form uses the browser's local time.
- **Queue dashboard access:** the Bull Board shows every user's jobs. It needs a Google login and, in production (`NODE_ENV=production`), it is closed until `ADMIN_EMAILS` (comma-separated) names the operators who may open it. Outside production, with `ADMIN_EMAILS` empty, any logged-in user can (local use and demos).
- **Secrets at start-up:** in production the app refuses to start if `JWT_SECRET` is missing, is the example value, or is shorter than 16 characters.
- **Hosting and email ports:** some free web hosts block outbound SMTP ports (25/465/587), which Ethereal needs, so the live demo runs on a host that allows them. See `docs/DEPLOYMENT_AND_LESSONS.md`.
- **Test-only switches:** `MAIL_DRIVER=stub` and `DEV_LOGIN=true` exist only for automated tests. Both are off by default.
- **Basic abuse protection:** every route has a per-IP request limit (`API_RATE_LIMIT_PER_MIN`, default 600). This is separate from the email rate limit above. Login uses a `SameSite=Lax` httpOnly cookie and the API only accepts JSON, so a cross-site form cannot trigger a request with the cookie; a separate CSRF token was not added.
- **Dependency alerts we accepted:** `zod` (a memory warning about huge constrained arrays; request bodies are capped at 5 MB), `uuid` (only affects callers that pass their own buffer, which we do not) and `esbuild` (development server only, not in the production image). Upgrading `zod` is a breaking change that was not worth the risk. `nodemailer` was upgraded to the latest version and checked against a real SMTP round trip.

## 6. Quality, security and testing

Everything below was run, the results were read critically, and each finding was either fixed or consciously accepted with a
reason. The full log (what each tool found, what we changed, what we did not change and why) is in
[`docs/QUALITY_AND_TESTING.md`](docs/QUALITY_AND_TESTING.md).

| Layer | What | Where it runs |
|---|---|---|
| Unit tests | Hour windows, schedule planning, overflow slots, HTML to text, CSV email extraction (24 tests) | `npm test` in `backend/` and `frontend/` |
| End-to-end test | 16 checks on real Redis and MySQL: sending, concurrency, hourly cap, overflow, crash with `SIGKILL` and restart, no double send, live Slack message, Bearer auth, Bull Board login | `npx tsx test/e2e.ts`, and in CI |
| Continuous integration | Type checks, unit tests, frontend build, end-to-end test, secret scan of the whole git history, Docker image build | GitHub Actions, `.github/workflows/ci.yml` |
| Static analysis | CodeQL (code scanning), SonarCloud (quality gate), Semgrep | GitHub checks on every push and pull request; Semgrep by hand |
| Dependencies and secrets | Dependabot alerts and security updates, GitHub secret push protection, Gitleaks, Trivy, `npm audit` | GitHub settings; Gitleaks, Trivy by hand |
| Code review | CodeRabbit on a pull request, three independent AI reviewers given the assignment and the whole code | pull request, by hand |
| Live check | The deployed app on Azure: Google login, Slack connect, real sends, hourly limit with a real Slack alert, 1000-email list | see the log |
| Front end quality | Lighthouse (performance, accessibility, best practices, SEO) | by hand |

To repeat the checks yourself:

```bash
cd backend  && npm ci && npx tsc --noEmit && npm test
cd frontend && npm ci && npx tsc --noEmit && npm test && npm run build
docker compose up -d && cd backend && MYSQL_USER=root MYSQL_PASSWORD=root npx tsx test/e2e.ts   # needs Linux or macOS (uses pkill)
docker run --rm -v "$PWD:/repo" zricethezav/gitleaks:latest detect --source /repo -v
docker run --rm -v "$PWD:/src" aquasec/trivy:latest fs /src --scanners vuln,secret,misconfig
docker run --rm -v "$PWD:/src" semgrep/semgrep semgrep --config auto /src
```

