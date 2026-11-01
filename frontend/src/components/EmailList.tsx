import { useState } from "react";
import type { EmailItem, View } from "../lib/types";
import { htmlToPreview } from "../lib/text";
import { EmptyState, Spinner, StatusBadge } from "./ui";
import { StarIcon } from "./icons";

/** List of email rows for the current tab, with loading and empty states. */
export function EmailList({
  view,
  items,
  loading,
  searching,
  onOpen,
}: {
  view: View;
  items: EmailItem[];
  loading: boolean;
  searching: boolean;
  onOpen: (e: EmailItem) => void;
}) {
  // Stars are a per-session visual marker (the design has them); nothing is stored on the server.
  const [starred, setStarred] = useState<Set<string>>(new Set());
  const toggleStar = (id: string) =>
    setStarred((cur) => {
      const next = new Set(cur);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  if (loading) {
    return (
      <div className="flex justify-center py-20">
        <Spinner className="h-7 w-7" />
      </div>
    );
  }
  if (items.length === 0) {
    return searching ? (
      <EmptyState title="No matches" hint="Try a different search term." />
    ) : view === "scheduled" ? (
      <EmptyState title="No scheduled emails" hint='Click "Compose" to schedule your first batch.' />
    ) : (
      <EmptyState title="No sent emails yet" hint="Emails show up here as soon as they are sent." />
    );
  }
  return (
    <ul className="divide-y divide-slate-100 px-2">
      {items.map((e) => (
        <li key={e.id} className="flex items-center gap-2 hover:bg-slate-50">
          <button onClick={() => onOpen(e)} className="flex min-w-0 flex-1 items-center gap-4 px-4 py-[18px] text-left">
            <span className="w-40 shrink-0 truncate text-[15px] font-medium sm:w-60">To: {e.recipient}</span>
            <StatusBadge status={e.status} scheduledAt={e.scheduledAt} />
            <span className="min-w-0 flex-1 truncate text-[15px]">
              <span className="font-medium">{e.subject}</span>
              <span className="text-slate-400"> - {htmlToPreview(e.body)}</span>
            </span>
            {view === "sent" && (
              <span className="hidden w-36 shrink-0 text-right text-[13px] text-slate-500 md:block" title="Sent time">
                {e.sentAt ? new Date(e.sentAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "-"}
              </span>
            )}
          </button>
          <button
            onClick={() => toggleStar(e.id)}
            aria-label={starred.has(e.id) ? "Unstar" : "Star"}
            aria-pressed={starred.has(e.id)}
            className={`mr-3 rounded p-1.5 ${starred.has(e.id) ? "text-amber-400" : "text-slate-300 hover:text-slate-500"}`}
          >
            <StarIcon size={20} filled={starred.has(e.id)} />
          </button>
        </li>
      ))}
    </ul>
  );
}
