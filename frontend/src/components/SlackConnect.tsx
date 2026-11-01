import { useCallback, useEffect, useState } from "react";
import { api } from "../lib/api";
import type { SlackStatus } from "../lib/types";
import { Button } from "./ui";
import { useToast } from "./Toast";

/** "Connect Slack" runs the real Slack OAuth flow; the backend stores the webhook for this user. */
/** Shows whether Slack is connected and starts the Slack OAuth flow for failure alerts. */
export function SlackConnect() {
  const toast = useToast();
  const [status, setStatus] = useState<SlackStatus | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api.slackStatus().then(setStatus).catch(() => setStatus(null)), []);
  useEffect(() => {
    load();
    const flag = new URLSearchParams(window.location.search).get("slack");
    if (flag) {
      toast(flag === "connected" ? "success" : "error", flag === "connected" ? "Slack connected." : "Slack connection did not complete.");
      window.history.replaceState({}, "", window.location.pathname);
    }
  }, [load, toast]);

  async function connect() {
    setBusy(true);
    try {
      const url = await api.slackConnectUrl();
      if (!url.startsWith("https://slack.com/")) throw new Error("Unexpected Slack address, not redirecting.");
      window.location.href = url;
    } catch (err) {
      toast("error", (err as Error).message);
      setBusy(false);
    }
  }

  async function disconnect() {
    await api.slackDisconnect();
    toast("info", "Slack disconnected.");
    load();
  }

  if (!status) return null;
  return status.connected ? (
    <Button variant="secondary" onClick={disconnect} title="Click to disconnect">
      ✅ Slack{status.channel ? ` ${status.channel}` : ""} · Disconnect
    </Button>
  ) : (
    <Button variant="secondary" onClick={connect} loading={busy} disabled={!status.configured} title={status.configured ? "" : "Slack is not configured on the server"}>
      Connect Slack
    </Button>
  );
}
