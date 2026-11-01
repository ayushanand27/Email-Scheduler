/**
 * slack.ts - Slack connection and the rate-limit alert.
 *
 * Flow: user clicks "Connect Slack" -> Slack's real OAuth page -> Slack calls /api/slack/callback
 * -> we store the incoming-webhook URL for that user. When a sender reaches its hourly limit,
 * notifyRateLimitHit() posts a real message to that channel. If Slack is not connected, nothing
 * is sent and nothing breaks; connecting later starts the alerts without a redeploy.
 * The OAuth "state" is a random one-time code kept in Redis for 10 minutes (it cannot be replayed),
 * and the alert is sent once per sender per hour.
 */
import { Router } from "express";
import { randomBytes } from "node:crypto";
import type { RowDataPacket } from "mysql2";
import { config } from "./config";
import { pool } from "./db";
import { redis } from "./redis";
import { requireAuth, sessionUser } from "./auth";

export const slackRouter = Router();

const redirectUri = () => config.SLACK_REDIRECT_URI || `${config.BACKEND_URL}/api/slack/callback`;

/** Step 1: send the logged-in user to Slack's real authorize screen. */
slackRouter.get("/connect", requireAuth, async (req, res) => {
  if (!config.SLACK_CLIENT_ID) {
    return res.status(501).json({ error: "Slack is not configured on the server" });
  }
  const state = randomBytes(24).toString("hex");
  await redis.set(`slack-state:${state}`, req.user!.id, "EX", 600);
  const url = new URL("https://slack.com/oauth/v2/authorize");
  url.searchParams.set("client_id", config.SLACK_CLIENT_ID);
  url.searchParams.set("scope", "incoming-webhook");
  url.searchParams.set("redirect_uri", redirectUri());
  url.searchParams.set("state", state);
  res.json({ url: url.toString() });
});

/** Step 2: Slack redirects back here with a code; we exchange it and store the webhook per user. */
slackRouter.get("/callback", async (req, res) => {
  const { code, state, error } = req.query as Record<string, string | undefined>;
  const back = (flag: string) => res.redirect(`${config.FRONTEND_URL}/dashboard?slack=${flag}`);
  if (error || !code || !state) return back("denied");
  try {
    // One-time: the state is deleted as it is read, so the same link cannot be used twice.
    const uid = await redis.getdel(`slack-state:${state}`);
    if (!uid) return back("failed");
    // The person who approves must be the one who started the flow, otherwise a forwarded link would
    // attach someone else's Slack channel to this account.
    if (sessionUser(req)?.id !== uid) return back("failed");
    const resp = await fetch("https://slack.com/api/oauth.v2.access", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: config.SLACK_CLIENT_ID,
        client_secret: config.SLACK_CLIENT_SECRET,
        redirect_uri: redirectUri(),
      }),
    });
    const data = (await resp.json()) as {
      ok: boolean;
      incoming_webhook?: { url: string; channel?: string };
      team?: { name?: string };
    };
    if (!data.ok || !data.incoming_webhook?.url) return back("failed");
    // Never store (and later POST to) anything that is not a Slack webhook.
    if (!data.incoming_webhook.url.startsWith("https://hooks.slack.com/")) return back("failed");
    await pool.query(
      `INSERT INTO slack_integrations (user_id, webhook_url, channel, team)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE webhook_url = VALUES(webhook_url),
         channel = VALUES(channel), team = VALUES(team)`,
      [uid, data.incoming_webhook.url, data.incoming_webhook.channel ?? null, data.team?.name ?? null]
    );
    return back("connected");
  } catch (err) {
    console.error("[slack] callback failed:", (err as Error).message);
    return back("failed");
  }
});

slackRouter.get("/status", requireAuth, async (req, res) => {
  const [rows] = await pool.query<RowDataPacket[]>(
    "SELECT channel, team FROM slack_integrations WHERE user_id = ?",
    [req.user!.id]
  );
  const row = rows[0];
  res.json({
    configured: Boolean(config.SLACK_CLIENT_ID),
    connected: Boolean(row),
    channel: row?.channel ?? null,
    team: row?.team ?? null,
  });
});

slackRouter.delete("/disconnect", requireAuth, async (req, res) => {
  await pool.query("DELETE FROM slack_integrations WHERE user_id = ?", [req.user!.id]);
  res.json({ ok: true });
});

/**
 * Called by the worker the moment a sender's hourly limit is reached.
 * - Not connected: silently does nothing (no crash).
 * - Connected later: works immediately, nothing to redeploy (we read the DB every time).
 * - At most one message per sender per hour window (Redis SET NX) so we don't spam.
 */
export async function notifyRateLimitHit(args: {
  userId: string;
  senderEmail: string;
  limit: number;
  windowStartMs: number;
  resumeAtMs: number;
  senderId: string;
}): Promise<void> {
  try {
    const [rows] = await pool.query<RowDataPacket[]>(
      "SELECT webhook_url FROM slack_integrations WHERE user_id = ?",
      [args.userId]
    );
    const webhook = rows[0]?.webhook_url as string | undefined;
    if (!webhook) return;

    const first = await redis.set(
      `slack-notified:${args.senderId}:${args.windowStartMs}`,
      "1",
      "PX",
      2 * 60 * 60 * 1000,
      "NX"
    );
    if (first !== "OK") return;

    // <!date^...> makes Slack show the time in each reader's own time zone.
    const unix = Math.floor(args.resumeAtMs / 1000);
    const resume = `<!date^${unix}^{date_short_pretty} at {time}|${new Date(args.resumeAtMs).toUTCString()}>`;
    const resp = await fetch(webhook, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(5000),
      body: JSON.stringify({
        text:
          `:warning: Hourly email limit reached for *${args.senderEmail}* (${args.limit} emails/hour).\n` +
          `Further emails from this sender are paused until ${resume}. They are rescheduled, not dropped.`,
      }),
    });
    if (!resp.ok) console.error("[slack] webhook returned", resp.status);
  } catch (err) {
    console.error("[slack] notify failed:", (err as Error).message);
  }
}
