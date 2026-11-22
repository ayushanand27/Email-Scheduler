import type { DeliveryStatus } from "./types";

/** Words shown in the delivery log for each state. */
export function deliveryLabel(status: DeliveryStatus, attempts: number): string {
  if (status === "delivered") return "Delivered";
  if (status === "failed") return "Failed";
  return attempts > 1 ? `Retrying (try ${attempts})` : "Sending…";
}

/** Short example a customer can paste to check our signature on their server. */
export const VERIFY_SNIPPET = `// Node.js: verify a request from Outbox
import { createHmac, timingSafeEqual } from "node:crypto";

function isFromOutbox(secret, header, rawBody) {
  const p = Object.fromEntries(header.split(",").map((x) => x.split("=")));
  if (Math.abs(Date.now() / 1000 - Number(p.t)) > 300) return false; // too old
  const mac = createHmac("sha256", secret).update(p.t + "." + rawBody).digest("hex");
  return mac.length === p.v1.length && timingSafeEqual(Buffer.from(mac), Buffer.from(p.v1));
}
// header = request.headers["x-outbox-signature"]  ->  "t=1700000000,v1=<hex>"`;
