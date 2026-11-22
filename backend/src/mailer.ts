/**
 * mailer.ts - sending mail through SMTP.
 *
 * Uses Ethereal (a fake SMTP service): mail is accepted and shown on a preview page but never
 * delivered to a real inbox. createEtherealAccount() makes a throw-away mailbox; sendMail()
 * sends through it and returns the preview link shown in the dashboard.
 * Set MAIL_DRIVER=stub to skip the network (used in automated tests).
 * Note: some free hosts block outbound SMTP ports (25/465/587); see docs/DEPLOYMENT_AND_LESSONS.md.
 */
import nodemailer, { type Transporter } from "nodemailer";
import { config } from "./config";
import { htmlToText } from "./text";

export interface SmtpAccount {
  email: string;
  host: string;
  port: number;
  user: string;
  pass: string;
}

/** Create a throw-away Ethereal inbox (fake SMTP). Each one acts as a separate sender. */
export async function createEtherealAccount(): Promise<SmtpAccount> {
  if (config.MAIL_DRIVER === "stub") {
    const n = Math.random().toString(36).slice(2, 8);
    return { email: `stub-${n}@example.test`, host: "stub", port: 0, user: n, pass: n };
  }
  const acc = await nodemailer.createTestAccount();
  return {
    email: acc.user,
    host: acc.smtp.host,
    port: acc.smtp.port,
    user: acc.user,
    pass: acc.pass,
  };
}

/**
 * True when the SMTP server rejected our login (535 / EAUTH). For Ethereal this means the
 * throw-away mailbox was deleted, so the stored password is dead and a new mailbox is needed.
 */
export function isAuthFailure(err: unknown): boolean {
  const e = err as { code?: string; responseCode?: number; message?: string } | null;
  if (!e) return false;
  return e.code === "EAUTH" || e.responseCode === 535 || /\b535\b/.test(e.message ?? "");
}

const transports = new Map<string, Transporter>();

function transportFor(acc: SmtpAccount): Transporter {
  const key = `${acc.host}:${acc.user}`;
  let t = transports.get(key);
  if (!t) {
    t =
      config.MAIL_DRIVER === "stub"
        ? nodemailer.createTransport({ jsonTransport: true })
        : nodemailer.createTransport({
            host: acc.host,
            port: acc.port,
            secure: acc.port === 465, // port 465 = TLS from the first byte; 587 upgrades with STARTTLS
            auth: { user: acc.user, pass: acc.pass },
            pool: true,
            // A send must finish or fail quickly, well inside the 2-minute stale-claim window
            // (otherwise a slow send could be picked up by a second worker).
            connectionTimeout: 10_000,
            greetingTimeout: 10_000,
            socketTimeout: 30_000,
          });
    transports.set(key, t);
  }
  return t;
}

export async function sendMail(
  acc: SmtpAccount,
  msg: { id: string; to: string; subject: string; html: string }
): Promise<{ previewUrl: string | null }> {
  // Test-only: the stub driver rejects addresses that start with "fail-", so tests can see the failure path.
  if (config.MAIL_DRIVER === "stub" && msg.to.startsWith("fail-")) throw new Error("stub: simulated SMTP failure");
  const info = await transportFor(acc).sendMail({
    from: acc.email,
    to: msg.to,
    subject: msg.subject,
    text: htmlToText(msg.html),
    html: msg.html,
    // Our own email id as Message-ID makes every send traceable and unique.
    messageId: `<${msg.id}@email-scheduler.local>`,
  });
  const preview = config.MAIL_DRIVER === "stub" ? false : nodemailer.getTestMessageUrl(info);
  return { previewUrl: preview || null };
}
