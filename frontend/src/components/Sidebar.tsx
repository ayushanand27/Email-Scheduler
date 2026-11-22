import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../App";
import type { Counts, View } from "../lib/types";
import { Avatar } from "./ui";
import { SlackConnect } from "./SlackConnect";
import { ChevronDownIcon, ClockIcon, SendIcon } from "./icons";
import { api } from "../lib/api";

/** Left navigation: tab switch with live counts, Slack connect, queue dashboard link and account menu. */
export function Sidebar({
  view,
  counts,
  onView,
}: {
  view: View;
  counts: Counts | null;
  onView: (v: View) => void;
}) {
  const { user, logout } = useAuth();
  const [menu, setMenu] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenu(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);

  if (!user) return null;
  const tab = (v: View, label: string, icon: ReactNode) => (
    <button
      role="tab"
      aria-selected={view === v}
      onClick={() => onView(v)}
      className={`flex w-full items-center gap-3 rounded-xl px-4 py-3 text-[15px] transition ${
        view === v ? "bg-[#e6f6ec] font-semibold text-slate-900" : "text-slate-600 hover:bg-slate-50"
      }`}
    >
      {icon}
      <span className="flex-1 text-left">{label}</span>
      <span className="text-sm font-normal text-slate-500">{counts ? counts[v] : "–"}</span>
    </button>
  );

  return (
    <aside className="flex w-full shrink-0 flex-col gap-5 bg-white p-5 md:min-h-screen md:w-[272px]">
      <div className="text-[28px] font-extrabold leading-none tracking-tight">ONB</div>

      <div ref={menuRef} className="relative">
        <button
          onClick={() => setMenu((m) => !m)}
          aria-haspopup="menu"
          aria-expanded={menu}
          className="flex w-full items-center gap-3 rounded-2xl bg-[#f1f3f3] p-3 text-left hover:bg-[#eaeded]"
        >
          <Avatar name={user.name} src={user.avatar} className="h-11 w-11" />
          <div className="min-w-0 flex-1 leading-tight">
            <div className="truncate text-[15px] font-medium">{user.name}</div>
            <div className="truncate text-xs text-slate-500" title={user.email}>
              {user.email}
            </div>
          </div>
          <ChevronDownIcon size={18} className="shrink-0 text-slate-500" />
        </button>
        {menu && (
          <div role="menu" className="absolute left-0 right-0 top-full z-20 mt-1 rounded-xl border border-slate-200 bg-white p-1 shadow-lg">
            <button role="menuitem" onClick={logout} className="w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-slate-50">
              Logout
            </button>
          </div>
        )}
      </div>

      <Link
        to="/compose"
        className="rounded-full border border-brand-500 px-4 py-2.5 text-center text-base font-medium text-brand-600 transition hover:bg-brand-50"
      >
        Compose
      </Link>

      <div>
        <div className="mb-2 px-1 text-xs font-medium uppercase tracking-wide text-slate-400">Core</div>
        <div role="tablist" className="space-y-1">
          {tab("scheduled", "Scheduled", <ClockIcon size={20} />)}
          {tab("sent", "Sent", <SendIcon size={20} />)}
        </div>
      </div>

      <div className="mt-auto flex flex-col gap-2">
        <SlackConnect />
        <Link to="/webhooks" className="px-1 text-sm text-brand-600 hover:underline">
          Webhooks
        </Link>
        <a href={api.queueDashboardUrl()} target="_blank" rel="noreferrer" className="px-1 text-sm text-brand-600 hover:underline">
          Queue dashboard ↗
        </a>
      </div>
    </aside>
  );
}
