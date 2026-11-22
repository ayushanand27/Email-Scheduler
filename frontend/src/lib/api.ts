import type {
  AppConfig,
  EmailItem,
  EmailPage,
  ScheduleRequest,
  ScheduleResult,
  Sender,
  Counts,
  SlackStatus,
  User,
  View,
  DeliveryPage,
  WebhookEndpoint,
  WebhookEvent,
} from "./types";

const BASE = (import.meta.env.VITE_API_URL as string | undefined) ?? "";

/** Error thrown for a non-2xx API answer; carries the HTTP status. */
export class ApiError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

/** fetch wrapper: sends the session cookie, parses JSON and turns failures into ApiError. */
async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    ...init,
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) throw new ApiError(data.error ?? `Request failed (${res.status})`, res.status);
  return data;
}

/** Every backend call the UI makes, in one place. */
export const api = {
  me: () => request<{ user: User }>("/api/me").then((r) => r.user),
  logout: () => request<{ ok: boolean }>("/auth/logout", { method: "POST" }),
  googleLoginUrl: () => `${BASE}/auth/google`,
  queueDashboardUrl: () => `${BASE}/admin/queues`,

  listEmails: (view: View, page: number) =>
    request<EmailPage>(`/api/emails?view=${view}&page=${page}&pageSize=15`),
  searchEmails: (view: View, q: string) =>
    request<{ items: EmailItem[]; engine: string | null }>(
      `/api/emails/search?view=${view}&q=${encodeURIComponent(q)}`
    ),
  config: () => request<AppConfig>("/api/config"),
  counts: () => request<Counts>("/api/emails/counts"),
  senders: () => request<{ senders: Sender[] }>("/api/senders").then((r) => r.senders),
  schedule: (body: ScheduleRequest) =>
    request<ScheduleResult>("/api/emails/schedule", { method: "POST", body: JSON.stringify(body) }),

  slackStatus: () => request<SlackStatus>("/api/slack/status"),
  slackConnectUrl: () => request<{ url: string }>("/api/slack/connect").then((r) => r.url),
  slackDisconnect: () => request<{ ok: boolean }>("/api/slack/disconnect", { method: "DELETE" }),

  webhooks: () =>
    request<{ endpoints: WebhookEndpoint[]; eventTypes: WebhookEvent[] }>("/api/webhooks"),
  createWebhook: (url: string, events: WebhookEvent[]) =>
    request<{ endpoint: WebhookEndpoint; secret: string }>("/api/webhooks", {
      method: "POST",
      body: JSON.stringify({ url, events }),
    }),
  deleteWebhook: (id: string) => request<{ ok: boolean }>(`/api/webhooks/${id}`, { method: "DELETE" }),
  testWebhook: (id: string) => request<{ deliveryId: string }>(`/api/webhooks/${id}/test`, { method: "POST" }),
  webhookDeliveries: (page: number) => request<DeliveryPage>(`/api/webhooks/deliveries?page=${page}`),
  retryDelivery: (id: string) =>
    request<{ ok: boolean }>(`/api/webhooks/deliveries/${id}/retry`, { method: "POST" }),
};
