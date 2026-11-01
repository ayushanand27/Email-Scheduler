# How to test this project (all free)

Test your **own** copy. Attack scans (anything "active") go against a local copy (`docker compose up`), never against a site you do not own. The live demo may only get the passive scan and the light load test below.

## 1. What has already been tested
| Check | Result | Where |
|---|---|---|
| 26 unit tests (timing, mailer, search query, text) + 6 frontend tests | pass | `npm test` in `backend/` and `frontend/` |
| OWASP ZAP baseline (passive) on the live app | 61 passed, 0 failed | Actions > `security-scan` |
| CodeQL, secret scan, Sonar | in CI | `.github/workflows/ci.yml` |
| Semgrep (OWASP, Node, TypeScript, secrets, Dockerfile rules), 67 files | 0 code findings; 13 notes about pinning GitHub Actions by tag | run locally |
| Trivy on the repo | 3 medium (known `uuid` and `react-router`), 0 Dockerfile issues, 0 secrets | Actions > `trivy-scan` |
| Trivy on the Docker image `v8` | 1 medium (known `uuid`). `v7` had 19 OS + 37 npm-tool findings; fixed by upgrading OS packages and removing npm from the final image | Actions > `trivy-scan` |
| `npm audit` | 2 moderate backend, 2 moderate frontend (explained in README) | |
| Login required on every API/queue route, CORS locked, no path leaks, SQL parameterised, sandboxed email view | pass | manual probes |
| Real compose: schedule, send, Slack alert, search | pass | live app |

## 2. Free tools you can run yourself
```bash
# Dependencies and secrets
npm audit                                  # in backend/ and frontend/
docker run --rm -v "$PWD:/repo" zricethezav/gitleaks detect -s /repo

# Whole-repo static analysis (finds injection, XSS, bad crypto)
docker run --rm -v "$PWD:/src" semgrep/semgrep semgrep --config auto /src

# The Docker image (OS packages + libraries)
docker run --rm aquasec/trivy image ayushanand144/outbox-scheduler:v7

# Known-vulnerability / misconfiguration templates against the site
docker run --rm projectdiscovery/nuclei -u https://<app-url> -severity medium,high,critical

# ZAP: passive on live, ACTIVE only on your local copy
docker run --rm -t ghcr.io/zaproxy/zaproxy:stable zap-baseline.py -t https://<app-url>
docker run --rm -t ghcr.io/zaproxy/zaproxy:stable zap-full-scan.py -t http://host.docker.internal:4000   # local only

# Load: 20 virtual users for 2 minutes
k6 run -e TARGET=https://<app-url> docs/loadtest/k6-health.js
```

## 3. Manual attack checklist (log in first)
1. **Auth:** call every `/api/*` route without the cookie: expect 401. Tamper with the cookie: expect 401.
2. **Two users:** log in as user A and user B. B must never see A's emails, senders, search results or Slack link.
3. **Injection:** put `' OR 1=1 --`, `"><script>alert(1)</script>`, `{{7*7}}`, `%0d%0aBcc:x@y.z` in subject, body, recipient and search. Nothing should run, and no extra headers/recipients should appear.
4. **Abuse:** schedule 5001 recipients (rejected), a limit of 0 (rejected), a date in the past, a 5 MB body.
5. **Rate limit:** send 700 quick requests from one IP: expect 429 after 600 per minute.
6. **Resilience:** stop MySQL: `/health` says 503 and the app comes back by itself. Delete a sender's Ethereal mailbox: the next send creates a new one.

## 4. Having other AI models review the code
This app has no AI features, so prompt injection does not apply. Models can still review the code. Paste `backend/src` (and `docs/`) into a model with:

> You are a senior application-security reviewer. Review this Express + MySQL + BullMQ app. List concrete vulnerabilities with file, line, exploit steps and a fix. Cover auth/session, injection, XSS, SSRF, IDOR, rate limiting, race conditions in the send claim, secrets, and denial of service. Say "not found" for categories with nothing.

Treat every claim as a lead: reproduce it before changing code.

## 5. Known limits (honest list)
- The database firewall allows "Azure services". Azure Container Apps on this plan has no fixed outbound address, so it can not be narrowed to the app without a paid network feature. The database still needs its password and a TLS connection.
- GitHub Actions are pinned by version tag, not by commit hash (a supply-chain hardening step left for later).
- One copy only while Redis is embedded. For several copies set `REDIS_URL` to a shared Redis.
- Mail goes to Ethereal (fake inbox), so nothing is delivered to real people.
- Anyone with a Google account can log in. Limits per user: 20,000 waiting emails, 5 sender mailboxes, 200,000-character bodies; there is no daily send cap or unsubscribe handling yet.
- Delivery is at-least-once (a rare duplicate is possible if the database fails right after delivery); there is no session revocation; mailbox and Slack secrets are stored unencrypted in MySQL; email HTML is not sanitised.
