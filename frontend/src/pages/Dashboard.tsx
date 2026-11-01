import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import type { Counts, EmailItem, View } from "../lib/types";
import { Button } from "../components/ui";
import { RefreshIcon, SearchIcon } from "../components/icons";
import { Sidebar } from "../components/Sidebar";
import { EmailList } from "../components/EmailList";
import { EmailDetail } from "../components/EmailDetail";
import { useToast } from "../components/Toast";

/** How often the lists and counts refresh themselves, in milliseconds. */
const POLL_MS = 5000;

/** Dashboard: Scheduled/Sent tabs, search, pagination and the detail view; polls the API. */
export default function Dashboard() {
  const toast = useToast();
  const [view, setView] = useState<View>("scheduled");
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<EmailItem[]>([]);
  const [total, setTotal] = useState(0);
  const [pageSize, setPageSize] = useState(15);
  const [counts, setCounts] = useState<Counts | null>(null);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<EmailItem | null>(null);
  const failedOnce = useRef(false);

  const load = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const [list, c] = await Promise.all([
          query.trim() ? api.searchEmails(view, query.trim()) : api.listEmails(view, page),
          api.counts(),
        ]);
        setItems(list.items);
        if ("total" in list) {
          setTotal(list.total);
          setPageSize(list.pageSize);
        } else setTotal(list.items.length);
        setCounts(c);
        failedOnce.current = false;
      } catch (err) {
        if (!failedOnce.current) toast("error", (err as Error).message);
        failedOnce.current = true;
      } finally {
        setLoading(false);
      }
    },
    [view, page, query, toast]
  );

  useEffect(() => {
    const t = setTimeout(() => load(), query ? 300 : 0);
    return () => clearTimeout(t);
  }, [load, query]);
  useEffect(() => {
    const id = setInterval(() => load(true), POLL_MS);
    return () => clearInterval(id);
  }, [load]);

  const pages = Math.max(1, Math.ceil(total / pageSize));
  const switchView = (v: View) => {
    setView(v);
    setPage(1);
    setOpen(null);
  };

  // Figma shows the opened email as a full page (no sidebar).
  if (open) return <EmailDetail email={open} onBack={() => setOpen(null)} />;

  return (
    <div className="flex min-h-screen flex-col bg-white md:flex-row">
      <Sidebar view={view} counts={counts} onView={switchView} />
      <main className="min-w-0 flex-1">
        <div className="flex items-center gap-3 px-6 py-4">
          <div className="relative w-full max-w-3xl">
            <SearchIcon size={18} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              placeholder="Search"
              aria-label="Search emails"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setPage(1);
              }}
              className="h-11 w-full rounded-full bg-[#f1f3f3] pl-11 pr-4 text-[15px] outline-none placeholder:text-slate-500 focus:ring-2 focus:ring-brand-500/30"
            />
          </div>
          <button onClick={() => load()} title="Refresh" aria-label="Refresh" className="rounded-full p-2.5 text-slate-500 hover:bg-slate-100">
            <RefreshIcon size={20} />
          </button>
        </div>
        <EmailList view={view} items={items} loading={loading} searching={!!query.trim()} onOpen={setOpen} />
        {!query.trim() && total > pageSize && (
          <div className="flex items-center justify-between border-t border-slate-100 px-4 py-3 text-sm">
            <span className="text-slate-500">
              Page {page} of {pages} · {total} emails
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
      </main>
    </div>
  );
}
