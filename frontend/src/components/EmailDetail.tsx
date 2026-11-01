import { useRef, useState } from "react";
import type { EmailItem } from "../lib/types";
import { Avatar, StatusBadge } from "./ui";
import { useAuth } from "../App";
import { useToast } from "./Toast";
import { ArchiveIcon, ArrowLeftIcon, ChevronDownIcon, StarIcon, TrashIcon } from "./icons";

const when = (iso: string) =>
  new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** Full view of one email: recipient, subject, status, error text, preview link and the rendered body. */
export function EmailDetail({ email, onBack }: { email: EmailItem; onBack: () => void }) {
  const { user } = useAuth();
  const toast = useToast();
  const frame = useRef<HTMLIFrameElement>(null);
  const [starred, setStarred] = useState(false);
  const [showTo, setShowTo] = useState(false);
  const [height, setHeight] = useState(320);
  const unsupported = () => toast("info", "Not available in this demo.");

  const stamp = email.status === "failed" ? `Failed ${when(email.sentAt ?? email.scheduledAt)}` : email.sentAt ? when(email.sentAt) : `Scheduled for ${when(email.scheduledAt)}`;
  const iconBtn = "rounded-full p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-700";

  return (
    <div className="px-6 py-6 md:px-10">
      <header className="flex items-center gap-4">
        <button onClick={onBack} aria-label="Back" className="rounded-full p-2 text-slate-700 hover:bg-slate-100">
          <ArrowLeftIcon size={26} />
        </button>
        <h2 className="min-w-0 flex-1 truncate text-3xl font-normal tracking-tight">{email.subject}</h2>
        <button onClick={() => setStarred((s) => !s)} aria-label="Star" aria-pressed={starred} className={`${iconBtn} ${starred ? "!text-amber-400" : ""}`}>
          <StarIcon size={22} filled={starred} />
        </button>
        <button onClick={unsupported} aria-label="Archive" className={iconBtn}>
          <ArchiveIcon size={22} />
        </button>
        <button onClick={unsupported} aria-label="Delete" className={iconBtn}>
          <TrashIcon size={22} />
        </button>
        {user && <Avatar name={user.name} src={user.avatar} className="ml-2 h-11 w-11 border-l border-slate-200 pl-0" />}
      </header>

      <div className="mx-auto mt-8 max-w-4xl">
        <div className="flex items-start gap-4">
          <Avatar name={email.sender} src={null} className="h-12 w-12" />
          <div className="min-w-0 flex-1 leading-snug">
            <div className="truncate text-base">
              <span className="font-semibold">{email.sender.split("@")[0]}</span>{" "}
              <span className="text-slate-500">&lt;{email.sender}&gt;</span>
            </div>
            <button onClick={() => setShowTo((s) => !s)} className="mt-0.5 flex items-center gap-1 text-sm text-slate-500">
              to {showTo ? email.recipient : "me"} <ChevronDownIcon size={14} />
            </button>
          </div>
          <div className="flex items-center gap-3 text-sm text-slate-500">
            <StatusBadge status={email.status} scheduledAt={email.scheduledAt} />
            <span>{stamp}</span>
          </div>
        </div>

        {/* sandboxed iframe: scripts can never run; same-origin is allowed only so we can size it */}
        <iframe
          ref={frame}
          title="Email body"
          sandbox="allow-same-origin"
          onLoad={() => {
            // body (not <html>) height, so the frame can shrink as well as grow
            const h = frame.current?.contentDocument?.body?.scrollHeight;
            if (h) setHeight(Math.max(80, h + 8));
          }}
          srcDoc={`<base target="_blank"><body style="font:16px/1.6 Inter,system-ui,sans-serif;margin:0;padding:24px 0 8px 64px;color:#0f172a">${email.body}</body>`}
          style={{ height }}
          className="mt-2 w-full border-0"
        />

        {email.status === "failed" && email.error && <p className="mt-3 text-sm text-red-600">Failed: {email.error}</p>}
        {email.previewUrl && (
          <a href={email.previewUrl} target="_blank" rel="noreferrer" className="ml-16 mt-3 inline-block text-sm text-brand-600 hover:underline">
            Open the delivered message on Ethereal ↗
          </a>
        )}
      </div>
    </div>
  );
}
