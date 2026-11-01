import type { ButtonHTMLAttributes, InputHTMLAttributes } from "react";
import type { EmailStatus } from "../lib/types";
import { ClockIcon } from "./icons";

/** Animated loading ring. */
export function Spinner({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <span
      role="status"
      aria-label="Loading"
      className={`inline-block animate-spin rounded-full border-2 border-slate-300 border-t-brand-500 ${className}`}
    />
  );
}

type Variant = "primary" | "secondary" | "ghost";
const VARIANTS: Record<Variant, string> = {
  primary: "bg-brand-500 text-white hover:bg-brand-600 disabled:bg-brand-500/50",
  secondary: "border border-slate-300 bg-white text-slate-700 hover:bg-slate-50",
  ghost: "text-slate-600 hover:bg-slate-100",
};

/** Button with visual variants and a built-in busy state. */
export function Button({
  variant = "primary",
  loading = false,
  className = "",
  children,
  disabled,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; loading?: boolean }) {
  return (
    <button
      {...rest}
      disabled={disabled || loading}
      className={`inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition disabled:cursor-not-allowed ${VARIANTS[variant]} ${className}`}
    >
      {loading && <Spinner className="h-4 w-4" />}
      {children}
    </button>
  );
}

const FIELD =
  "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20";

/** Styled text input; accepts every normal input attribute. */
export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={`${FIELD} ${props.className ?? ""}`} />;
}

const BADGES: Record<EmailStatus, string> = {
  scheduled: "border border-orange-200 bg-orange-50 text-orange-700",
  sending: "border border-sky-200 bg-sky-50 text-sky-700",
  sent: "bg-slate-100 text-slate-600",
  failed: "bg-red-50 text-red-700",
};

/** "Tue 9:15:12 AM" - the compact time shown inside the Scheduled pill (full date in the tooltip). */
/** Short label for a scheduled time shown inside a status badge. */
export function pillTime(iso: string): string {
  return new Date(iso)
    .toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit", second: "2-digit" })
    .replace(",", "");
}

/** Status pill used in the lists and the detail view. Scheduled emails show their send time. */
/** Coloured pill for scheduled / sending / sent / failed. */
export function StatusBadge({ status, scheduledAt }: { status: EmailStatus; scheduledAt?: string }) {
  const scheduled = status === "scheduled" && scheduledAt;
  const label = scheduled
    ? pillTime(scheduledAt)
    : status === "sending"
      ? "Sending…"
      : status[0].toUpperCase() + status.slice(1);
  return (
    <span
      title={scheduled ? `Scheduled for ${new Date(scheduledAt).toLocaleString()}` : undefined}
      className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1 text-[13px] font-medium ${BADGES[status]}`}
    >
      {scheduled && <ClockIcon size={14} />}
      {label}
    </span>
  );
}

/** Profile picture, or the first letter of the name when there is none. */
export function Avatar({ name, src, className = "h-10 w-10" }: { name: string; src: string | null; className?: string }) {
  if (src) return <img src={src} alt={name} referrerPolicy="no-referrer" className={`${className} shrink-0 rounded-full object-cover`} />;
  return (
    <span className={`${className} flex shrink-0 items-center justify-center rounded-full bg-brand-500 text-base font-semibold text-white`}>
      {name.slice(0, 1).toUpperCase()}
    </span>
  );
}

/** Friendly message shown when a list has nothing to show. */
export function EmptyState({ title, hint }: { title: string; hint: string }) {
  return (
    <div className="flex flex-col items-center gap-1 py-16 text-center">
      <span className="text-3xl">📭</span>
      <p className="font-medium text-slate-700">{title}</p>
      <p className="text-sm text-slate-500">{hint}</p>
    </div>
  );
}
