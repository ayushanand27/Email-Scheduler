import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { api } from "../lib/api";
import type { DeliveryPage, DeliveryStatus, WebhookEndpoint, WebhookEvent } from "../lib/types";
import { deliveryLabel, VERIFY_SNIPPET } from "../lib/webhookText";
import { Button, EmptyState, Input, Spinner } from "../components/ui";
import { useToast } from "../components/Toast";

const POLL_MS = 4000;
const ALL_EVENTS: WebhookEvent[] = ["email.sent", "email.failed", "sender.rate_limited"];
const EVENT_HELP: Record<WebhookEvent, string> = {
  "email.sent": "an email was sent",
  "email.failed": "an email failed after all retries",
  "sender.rate_limited": "a sender hit its hourly limit",
};

const PILL: Record<DeliveryStatus, string> = {
  delivered: "bg-emerald-50 text-emerald-700",
  failed: "bg-red-50 text-red-700",
  pending: "border border-orange-200 bg-orange-50 text-orange-700",
};

/** Webhooks: add a URL, see its secret once, send a test, and read the delivery log (with Retry). */
export default function Webhooks() {
  const toast = useToast();
  const [endpoints, setEndpoints] = useState<WebhookEndpoint[] | null>(null);
  const [log, setLog] = useState<DeliveryPage | null>(null);
  const [page, setPage] = useState(1);
  const [url, setUrl] = useState("");
  const [events, setEvents] = useState<WebhookEvent[]>(ALL_EVENTS);
  const [busy, setBusy] = useState(false);
  const [newSecret, setNewSecret] = useState<{ url: string; secret: string } | null>(null);
  const [showCode, setShowCode] = useState(false);

  const load = useCallback(async () => {
    try {
      const [e, l] = await Promise.all([api.webhooks(), api.webhookDeliveries(page)]);
      setEndpoints(e.endpoints);
      setLog(l);
    } catch (err) {
      toast("error", (err as Error).message);
    }
  }, [page, toast]);

  useEffect(() => {
    load();
    const id = setInterval(load, POLL_MS);
    return () => clearInterval(id);
  }, [load]);

  async function add(e: FormEvent) {
    e.preventDefault();
    if (events.length === 0) return toast("error", "Pick at least one event");
    setBusy(true);
    try {
      const r = await api.createWebhook(url.trim(), events);
      setNewSecret({ url: r.endpoint.url, secret: r.secret });
      setUrl("");
      load();
    } catch (err) {
      toast("error", (err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const run = (fn: () => Promise<unknown>, ok: string) => async () => {
    try {
      await fn();
      toast("success", ok);
      load();
    } catch (err) {
      toast("error", (err as Error).message);
    }
  };

  const toggle = (ev: WebhookEvent) =>
    setEvents((cur) => (cur.includes(ev) ? cur.filter((x) => x !== ev) : [...cur, ev]));
  const pages = log ? Math.max(1, Math.ceil(log.total / log.pageSize)) : 1;

  return (
    <div className="min-h-screen bg-white">
      <div className="mx-auto max-w-4xl px-6 py-8">
        <Link to="/dashboard" className="text-sm text-brand-600 hover:underline">
          ← Back to dashboard
        </Link>
        <h1 className="mt-3 text-2xl font-bold">Webhooks</h1>
        <p className="mt-1 text-sm text-slate-600">
          We send a signed POST to your server when something happens. Failed calls are retried with growing waits, and every
          attempt is listed below.
        </p>

        <form onSubmit={add} className="mt-6 space-y-3 rounded-xl border border-slate-200 p-4">
          <label className="block text-sm font-medium" htmlFor="wh-url">
            Your URL
          </label>
          <Input id="wh-url" type="url" required placeholder="https://example.com/outbox-webhook" value={url} onChange={(e) => setUrl(e.target.value)} />
          <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
            {ALL_EVENTS.map((ev) => (
              <div key={ev} className="flex items-center gap-2">
                <input id={`wh-ev-${ev}`} type="checkbox" checked={events.includes(ev)} onChange={() => toggle(ev)} />
                <label htmlFor={`wh-ev-${ev}`} className="rounded bg-slate-100 px-1 font-mono">
                  {ev}
                </label>
                <span className="text-slate-500">{EVENT_HELP[ev]}</span>
              </div>
            ))}
          </div>
          <Button type="submit" loading={busy}>
            Add webhook
          </Button>
        </form>

        {newSecret && (
          <div role="status" className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm">
            <p className="font-medium">Copy this signing secret now. It is shown only once.</p>
            <p className="mt-1 break-all text-slate-600">{newSecret.url}</p>
            <code className="mt-2 block break-all rounded bg-white p-2 text-[13px]">{newSecret.secret}</code>
            <div className="mt-3 flex gap-2">
              <Button
                variant="secondary"
                onClick={() => navigator.clipboard.writeText(newSecret.secret).then(() => toast("success", "Secret copied"))}
              >
                Copy
              </Button>
              <Button variant="ghost" onClick={() => setNewSecret(null)}>
                I saved it
              </Button>
            </div>
          </div>
        )}

        <h2 className="mt-8 text-lg font-semibold">Your URLs</h2>
        {!endpoints ? (
          <div className="py-8">
            <Spinner />
          </div>
        ) : endpoints.length === 0 ? (
          <EmptyState title="No webhooks yet" hint="Add a URL above to start receiving events." />
        ) : (
          <ul className="mt-2 divide-y divide-slate-100 rounded-xl border border-slate-200">
            {endpoints.map((e) => (
              <li key={e.id} className="flex flex-wrap items-center gap-3 p-3">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium" title={e.url}>
                    {e.url}
                  </div>
                  <div className="text-xs text-slate-500">{e.events.join(", ")}</div>
                </div>
                <Button variant="secondary" onClick={run(() => api.testWebhook(e.id), "Test event queued")}>
                  Send test
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => {
                    if (window.confirm("Delete this webhook URL? Pending deliveries to it will not be sent.")) {
                      void run(() => api.deleteWebhook(e.id), "Webhook deleted")();
                    }
                  }}
                >
                  Delete
                </Button>
              </li>
            ))}
          </ul>
        )}

        <h2 className="mt-8 text-lg font-semibold">Delivery log</h2>
        {!log ? (
          <div className="py-8">
            <Spinner />
          </div>
        ) : log.items.length === 0 ? (
          <EmptyState title="Nothing delivered yet" hint="Send a test event, or schedule an email." />
        ) : (
          <div className="mt-2 overflow-x-auto rounded-xl border border-slate-200">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-3 py-2">Event</th>
                  <th className="px-3 py-2">URL</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">HTTP</th>
                  <th className="px-3 py-2">Tries</th>
                  <th className="px-3 py-2">When</th>
                  <th className="px-3 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {log.items.map((d) => (
                  <tr key={d.id} className="align-top">
                    <td className="px-3 py-2 font-mono text-[13px]">{d.eventType}</td>
                    <td className="max-w-[220px] truncate px-3 py-2" title={d.url ?? "deleted"}>
                      {d.url ?? <span className="text-slate-400">deleted</span>}
                    </td>
                    <td className="px-3 py-2">
                      <span className={`inline-block whitespace-nowrap rounded-full px-2.5 py-0.5 text-[13px] font-medium ${PILL[d.status]}`}>
                        {deliveryLabel(d.status, d.attempts)}
                      </span>
                      {d.error && d.status !== "delivered" && <div className="mt-1 max-w-[260px] text-xs text-red-600">{d.error}</div>}
                    </td>
                    <td className="px-3 py-2">{d.responseStatus ?? "–"}</td>
                    <td className="px-3 py-2">{d.attempts}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-slate-500">{new Date(d.createdAt).toLocaleString()}</td>
                    <td className="px-3 py-2">
                      {d.status !== "pending" && (
                        <Button variant="ghost" className="px-2 py-1" onClick={run(() => api.retryDelivery(d.id), "Retry queued")}>
                          Retry
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {log && log.total > log.pageSize && (
          <div className="mt-3 flex items-center justify-between text-sm">
            <span className="text-slate-500">
              Page {page} of {pages}
            </span>
            <div className="flex gap-2">
              <Button variant="secondary" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                Previous
              </Button>
              <Button variant="secondary" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
                Next
              </Button>
            </div>
          </div>
        )}

        <button onClick={() => setShowCode((s) => !s)} className="mt-8 text-sm text-brand-600 hover:underline">
          {showCode ? "Hide" : "Show"} how to check the signature on your server
        </button>
        {showCode && <pre className="mt-2 overflow-x-auto rounded-xl bg-slate-900 p-4 text-[13px] text-slate-100">{VERIFY_SNIPPET}</pre>}
      </div>
    </div>
  );
}
