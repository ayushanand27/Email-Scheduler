# Start here (no tech background needed)

This page explains the project to someone seeing it for the first time.
If you only read one file, read this one.

## What is this?

A small web app where you write one email, upload a list of people, and say
**"send this to all of them, starting at 6 PM, one every 2 seconds, no more than 200 per hour."**
The app then sends the emails by itself at the right times, even if the server is switched
off and on in between. You see two lists: **Scheduled** (waiting) and **Sent** (done).

Think of a **post office with a token counter**:

| In the app            | In everyday life                                                        |
|-----------------------|--------------------------------------------------------------------------|
| Email                 | A letter                                                                 |
| Queue (BullMQ+Redis)  | The tray where letters wait, each with a "do not post before" sticker    |
| Worker                | The clerk who picks up a letter when its sticker time arrives            |
| Hourly limit          | "This clerk posts at most 200 letters per hour"                          |
| MySQL                 | The register book that records every letter and what happened to it      |
| Ethereal              | A practice post box: it accepts mail and shows a receipt, nothing is delivered |
| Slack alert           | The clerk shouting "I have hit my limit for this hour!"                  |

## How one email travels

1. You click **Schedule** on the dashboard (React frontend).
2. The backend saves one row per recipient in MySQL with status `scheduled`.
3. For each row it adds a **delayed job** to Redis (the sticker with the send time).
4. At that time a **worker** wakes up and:
   - **claims** the row (`scheduled -> sending`). If another worker already did, it stops.
     This is what prevents the same email from being sent twice.
   - checks this sender's **hourly counter** in Redis. If the hour is full, the email is moved
     to the next hour (never dropped, never failed) and a **Slack message** is sent once.
   - sends the email through SMTP and marks the row `sent` (or `failed` after 3 tries).
5. The dashboard shows the new status. Search uses Elasticsearch.

## What happens if the server restarts?

- Redis keeps the sleeping jobs, so a normal restart loses nothing.
- If Redis ever loses data, on start-up the app compares MySQL with the queue and
  **re-adds any missing job** (`backend/src/reconcile.ts`). Existing jobs are not duplicated
  because each job's id is the email's id.
- An email stuck in `sending` for over 2 minutes (a crash mid-send) is released and retried.

## Words you will meet

- **Idempotent**: doing it twice has the same effect as doing it once (like pressing a lift button twice).
- **Delayed job**: a task that Redis holds back until a chosen time. No cron is used.
- **Hour window**: the clock hour (for example 14:00-15:00 UTC). Limits are counted per sender per window.
  Windows are in UTC, so in India they start at :30 past the hour.
- **Concurrency**: how many emails one worker may process at the same time.
- **OAuth**: "log in with Google / connect Slack" without ever giving us a password.

## Where to look in the code

| I want to see...                         | Open this file                       |
|------------------------------------------|--------------------------------------|
| How an email is sent safely              | `backend/src/worker.ts`              |
| How send times and the hourly limit are planned | `backend/src/timing.ts`       |
| How restarts are survived                | `backend/src/reconcile.ts`           |
| The API the dashboard calls              | `backend/src/routes/emails.ts`       |
| Google login                             | `backend/src/auth.ts`                |
| Slack connect and alerts                 | `backend/src/slack.ts`               |
| Search                                   | `backend/src/search.ts`              |
| The screens                              | `frontend/src/pages/` and `components/` |
| Tests                                    | `backend/test/`, `frontend/src/lib/*.test.ts` |

Each backend file starts with a short plain-language comment saying what it is for.

## Run it

See the main `README.md` (section 1). In short: `docker compose up -d`, then `npm run dev`
in `backend/` and in `frontend/`, and open http://localhost:5173.

## Honest limits (also listed in the README)

- Delivery is "at least once": if the server dies exactly after SMTP accepted a mail but before
  we recorded it, that one mail could be sent again. Real providers need an idempotency key for
  full exactly-once; Ethereal has none.
- The planner only knows the current hour's usage of each sender; the worker's Redis check is the
  real guard at send time.
- Emails pushed out of a full hour keep the minimum gap, not the campaign's custom delay.
