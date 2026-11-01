# Deployment, and what we learned doing it

> **Note:** this page records the *first* deployment (Aiven MySQL, Redis Cloud, Elastic Cloud) and the lessons from it. The current deployment keeps everything inside Azure; see sections 4b and 4c of the main README.


This is the honest story of putting the app on the internet: what we chose, what failed, why,
and what we changed. No passwords or keys appear here (they live only in environment variables).

## The final setup

| Part                | Service used                         | Why                                              |
|---------------------|--------------------------------------|--------------------------------------------------|
| App (API + worker + built frontend) | Azure Container Apps, one container | Always on, free HTTPS address, outbound SMTP allowed |
| Container image     | Docker Hub (private repo)            | Azure pulls the image from here                  |
| Database            | Aiven MySQL (managed, TLS)           | Free tier, real MySQL                            |
| Queue / counters    | Redis Cloud (free 30 MB)             | Real Redis for BullMQ; eviction set to `noeviction` so jobs are never silently deleted |
| Search              | Elastic Cloud (serverless)           | Real Elasticsearch; the app falls back to MySQL search if it is unreachable |

Set `ADMIN_EMAILS` (the operators allowed to open the Bull Board) and a private `JWT_SECRET` in the production environment: the app refuses to
start without the secret and keeps the Bull Board closed without the admin list.

The container runs exactly **one** replica (min 1, max 1). Several workers would also be safe
(locks and counters live in Redis/MySQL), but one is enough for this project.

## How to redeploy after a code change

```
docker build -t <dockerhub-user>/outbox-scheduler:v2 .
docker push  <dockerhub-user>/outbox-scheduler:v2
az containerapp update -n outbox-scheduler -g <resource-group> --image docker.io/<dockerhub-user>/outbox-scheduler:v2
```
Always use a **new tag** each time. Re-pushing the same tag makes the platform keep the old image.
README and docs changes need no redeploy.

## Things that went wrong, and the fix (the useful part)

1. **Free web hosting blocks email ports.**
   We first deployed on Render's free plan. The app started, login worked, but every email sat in
   "Sending..." and the logs showed `Connection timeout`. Render's own changelog explains why:
   free services cannot connect out on SMTP ports 25, 465 and 587, and Ethereal only offers those.
   *Fix:* move to a host that allows outbound SMTP (Azure Container Apps).
   *Lesson:* test the real "send" path on the target host early, not just the login page.

2. **The cloud account only allowed some regions.**
   Creating resources in Central India failed with `RequestDisallowedByAzure`. A student
   subscription can be limited to a short list of regions. We found an allowed one by looking at
   where an existing resource of the account lived (East Asia) and used that.
   *Lesson:* read the policy error, then copy a region that already works.

3. **A resource group cannot change region.**
   The first failed attempt had already created the resource group in the wrong region, so retrying
   with a new region said "resource group already exists in centralindia". *Fix:* use a new
   resource group name. *Lesson:* a failed script can leave half-made things behind; make scripts
   safe to re-run.

4. **The app still redirected Google login to `localhost`.**
   Google's login redirect is built from `BACKEND_URL`. The public address is only known after the
   first deploy, so the first start used the default `http://localhost:4000`. *Fix:* after the first
   deploy set `BACKEND_URL`, `FRONTEND_URL` and `SLACK_REDIRECT_URI` to the real https address.
   *Quick check:* open `/auth/google` and confirm the `redirect_uri` in the redirect is the public address.

5. **Both Google and Slack must know the public address.**
   Add `https://<address>/auth/google/callback` (and the origin) in Google Cloud Console, and
   `https://<address>/api/slack/callback` in the Slack app's Redirect URLs. Slack only accepts https.

6. **Managed MySQL needs TLS.**
   The app supports `MYSQL_SSL=true` and `MYSQL_SSL_CA` (the provider's CA certificate pasted as one
   line with `\n` for line breaks).

7. **Free tiers go to sleep.**
   Some free services stop when idle (and the Aiven free MySQL powers off after inactivity). Check
   that they are running before a demo. Free web hosts that sleep also stop the worker, which is why
   an always-on container is used.

8. **Two deployments sharing one Redis and one MySQL steal each other's jobs.**
   After moving from the first host to Azure, the old host was still running with the same Redis and
   database. Its worker took jobs, could not reach the SMTP port, and left emails stuck on "Sending...".
   When you move hosts, stop the old one (or give each deployment its own Redis and database).

9. **On Azure Container Apps "Express", changed environment variables did not reach the running copy.**
   Updating `BACKEND_URL` left the old value in use (Google login kept redirecting to `localhost`), and a
   revision restart was not available. The reliable fix was to delete the app and create it again with the
   right variables from the start (the deploy script does this in one go). Set the public address
   variables at creation time.

## What we think is right

- MySQL is the source of truth, Redis only holds timers, so losing Redis cannot lose emails.
- One atomic "claim" before sending, so parallel workers cannot double-send.
- Rate limits live in Redis (atomic Lua), so they hold across many workers.
- Full hour -> reschedule to the next window, never drop and never fail.
- Slack, Elasticsearch and mail failures never stop the scheduler (best effort).

## Known trade-offs

See "Honest limits" in `docs/START_HERE.md` and section 5 of the README.
