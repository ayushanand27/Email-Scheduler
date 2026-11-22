/**
 * webhookSign.ts - the pure helpers behind outgoing webhooks (no database, no network).
 *
 * Signing: every request carries  X-Outbox-Signature: t=<unix seconds>,v1=<hex hmac>
 * where hmac = HMAC-SHA256(secret, "<t>.<raw body>"). The receiver recomputes it with the same secret.
 * Putting the time inside the signed text stops an attacker from replaying an old request later.
 *
 * Safety: a user gives us a URL and our server will call it, so we refuse addresses that point
 * inside our own network (localhost, 10.x, 192.168.x, cloud metadata 169.254.x ...). That is SSRF protection.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import net from "node:net";

export const WEBHOOK_EVENT_TYPES = ["email.sent", "email.failed", "sender.rate_limited"] as const;
export type WebhookEventType = (typeof WEBHOOK_EVENT_TYPES)[number];
/** "webhook.test" is only sent by the Send test button, so it is not something a user subscribes to. */
export type AnyWebhookEvent = WebhookEventType | "webhook.test";

/** The signature header value for one request body. */
export function signPayload(secret: string, timestampSec: number, body: string): string {
  const mac = createHmac("sha256", secret).update(`${timestampSec}.${body}`).digest("hex");
  return `t=${timestampSec},v1=${mac}`;
}

/**
 * Receiver-side check (also used in our tests, and a good example to give users).
 * Returns false for a wrong secret, a changed body, a malformed header or a request older than the tolerance.
 */
export function verifySignature(
  secret: string,
  header: string,
  body: string,
  opts: { toleranceSec?: number; nowSec?: number } = {}
): boolean {
  const { toleranceSec = 300, nowSec = Math.floor(Date.now() / 1000) } = opts;
  const parts = Object.fromEntries(
    header.split(",").map((p) => {
      const i = p.indexOf("=");
      return [p.slice(0, i).trim(), p.slice(i + 1).trim()];
    })
  );
  const t = Number(parts.t);
  const given = parts.v1;
  if (!Number.isInteger(t) || typeof given !== "string") return false;
  if (Math.abs(nowSec - t) > toleranceSec) return false;
  const expected = signPayload(secret, t, body).split("v1=")[1];
  const a = Buffer.from(given, "hex");
  const b = Buffer.from(expected, "hex");
  // timingSafeEqual needs equal lengths; comparing in constant time avoids leaking how many characters matched.
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
}

/** True for any address that is not a normal public internet address. */
export function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
      (a === 169 && b === 254) || // link-local, includes the cloud metadata address 169.254.169.254
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224 // multicast and reserved
    );
  }
  if (net.isIPv6(ip)) {
    const x = ip.toLowerCase();
    if (x === "::" || x === "::1") return true;
    if (x.startsWith("fc") || x.startsWith("fd")) return true; // unique local
    if (x.startsWith("fe8") || x.startsWith("fe9") || x.startsWith("fea") || x.startsWith("feb")) return true; // link-local
    const mapped = x.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/); // IPv4 hidden inside IPv6
    if (mapped) return isPrivateIp(mapped[1]);
    return false;
  }
  return true; // not an IP at all: refuse
}

/** Quick check of a URL the user typed, before any network call. Returns an error text or null. */
export function checkWebhookUrl(raw: string, allowPrivate: boolean): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return "That is not a valid URL";
  }
  if (u.username || u.password) return "The URL must not contain a username or password";
  if (u.protocol !== "https:" && !(allowPrivate && u.protocol === "http:")) {
    return "The URL must start with https://";
  }
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (!allowPrivate) {
    if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal")) {
      return "That address points inside our network and is not allowed";
    }
    if (net.isIP(host) && isPrivateIp(host)) return "That address points inside our network and is not allowed";
  }
  return null;
}
