import { useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../lib/api";
import { extractEmails } from "../lib/csv";
import type { Sender } from "../lib/types";
import { ArrowLeftIcon, ClockIcon, PaperclipIcon, UploadIcon } from "../components/icons";
import { RichEditor } from "../components/RichEditor";
import { SendLaterDialog } from "../components/SendLaterDialog";
import { useToast } from "../components/Toast";

/** Select value meaning "rotate through all my sender mailboxes". */
const ALL = "__all__";

/**
 * Compose page: recipients (typed or CSV upload), subject, rich body, delay and hourly limit,
 * then schedules the emails with the API. Validation of the limits is repeated on the server.
 */
export default function Compose() {
  const nav = useNavigate();
  const toast = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [senders, setSenders] = useState<Sender[]>([]);
  const [senderId, setSenderId] = useState(ALL);
  const [recipients, setRecipients] = useState<string[]>([]);
  const [typed, setTyped] = useState("");
  const [uploaded, setUploaded] = useState<{ name: string; count: number } | null>(null);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [delay, setDelay] = useState("2");
  const [hourly, setHourly] = useState("50");
  const [maxHourly, setMaxHourly] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  const [when, setWhen] = useState<{ at: Date; label: string } | null>(null);
  const [files, setFiles] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    api.config().then((c) => {
      setMaxHourly(c.maxEmailsPerHourPerSender);
      setHourly((h) => String(Math.min(Number(h), c.maxEmailsPerHourPerSender)));
    }).catch(() => {});
    api.senders().then((s) => {
      setSenders(s);
      if (s[0]) setSenderId(s[0].id);
    }).catch(() => {});
  }, []);

  const addEmails = (found: string[]) =>
    setRecipients((cur) => Array.from(new Set([...cur, ...found])));

  function commitTyped() {
    const found = extractEmails(typed);
    if (found.length) addEmails(found);
    setTyped("");
  }
  function onTypedKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter" || e.key === "," || e.key === " ") {
      e.preventDefault();
      commitTyped();
    } else if (e.key === "Backspace" && !typed) {
      setRecipients((cur) => cur.slice(0, -1));
    }
  }
  async function onFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const found = extractEmails(await file.text());
    addEmails(found);
    setUploaded({ name: file.name, count: found.length });
    setFiles((n) => n + 1);
    if (found.length === 0) toast("error", "No email addresses found in that file.");
    e.target.value = "";
  }

  async function schedule(at: Date) {
    setError("");
    const plain = (new DOMParser().parseFromString(body, "text/html").body.textContent ?? "").trim();
    const all = typed ? Array.from(new Set([...recipients, ...extractEmails(typed)])) : recipients;
    if (all.length === 0) return fail("Add at least one recipient (type emails or upload a list).");
    if (!subject.trim()) return fail("Subject is required.");
    if (!plain) return fail("Write something in the body.");
    if (Number.isNaN(at.getTime())) return fail("Pick a valid date and time.");
    const delayNum = Number(delay);
    const hourlyNum = Number(hourly);
    if (delay.trim() === "" || !Number.isFinite(delayNum) || delayNum < 0) return fail("Delay between emails must be 0 or more seconds.");
    if (hourly.trim() === "" || !Number.isInteger(hourlyNum) || hourlyNum < 1) return fail("Hourly limit must be a whole number of at least 1.");

    setBusy(true);
    try {
      const res = await api.schedule({
        subject,
        body,
        recipients: all,
        startTime: at.toISOString(),
        delayBetweenSeconds: delayNum,
        hourlyLimit: hourlyNum,
        senderId: senderId === ALL ? undefined : senderId,
      });
      const last = new Date(res.lastSendAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
      toast(
        "success",
        `Scheduled ${res.scheduled} email${res.scheduled === 1 ? "" : "s"}${res.skipped ? ` (${res.skipped} invalid/duplicate skipped)` : ""}. Last one goes out ${last}.`
      );
      nav("/dashboard");
    } catch (err) {
      fail((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function fail(msg: string) {
    setError(msg);
    setOpen(false);
    toast("error", msg);
  }

  const shown = recipients.slice(0, 3);
  const more = recipients.length - shown.length;
  const row = "flex items-center gap-4 border-b border-slate-200 py-3";
  const label = "w-[88px] shrink-0 text-[15px] text-slate-700";
  const numBox =
    "h-12 w-[72px] rounded-lg border border-slate-200 bg-white px-3 text-center text-[15px] outline-none placeholder:text-slate-300 focus:border-brand-500";
  const iconBtn = "relative rounded-full p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-600";

  return (
    <div className="min-h-screen bg-white">
      <header className="flex items-center justify-between px-6 py-5">
        <button onClick={() => nav("/dashboard")} className="flex items-center gap-4 text-2xl font-medium tracking-tight">
          <ArrowLeftIcon size={26} /> Compose New Email
        </button>
        <div className="relative flex items-center gap-3">
          {when && <span className="hidden text-sm text-slate-500 sm:block">Starts {when.label}</span>}
          <button onClick={() => fileRef.current?.click()} title="Upload recipient list" aria-label="Upload recipient list" className={`${iconBtn} ${files ? "!text-brand-500" : ""}`}>
            <PaperclipIcon size={22} />
            {files > 0 && <span className="absolute -bottom-0.5 right-0 text-[10px] font-medium text-slate-500">{files}</span>}
          </button>
          <button onClick={() => setOpen((o) => !o)} title="Send later" aria-label="Send later" aria-expanded={open} className={`${iconBtn} ${when ? "!text-brand-500" : ""}`}>
            <ClockIcon size={22} />
          </button>
          <button
            onClick={() => schedule(when ? when.at : new Date())}
            disabled={busy}
            className="rounded-full border border-brand-500 px-7 py-2 text-base font-medium text-brand-600 transition hover:bg-brand-50 disabled:opacity-50"
          >
            {busy ? "Scheduling…" : when ? "Send Later" : "Send"}
          </button>
          {open && (
            <SendLaterDialog
              initial={when?.at ?? null}
              onCancel={() => setOpen(false)}
              onDone={(at, lbl) => {
                setWhen({ at, label: lbl });
                setOpen(false);
              }}
            />
          )}
        </div>
      </header>

      <div className="mx-auto max-w-[1060px] px-6 pb-10">
        <div className={row}>
          <span className={label}>From</span>
          <select
            value={senderId}
            onChange={(e) => setSenderId(e.target.value)}
            className="max-w-xs cursor-pointer rounded-xl bg-[#f1f3f3] px-4 py-3 text-base outline-none"
            aria-label="From"
          >
            {senders.map((s) => (
              <option key={s.id} value={s.id}>
                {s.email}
              </option>
            ))}
            {senders.length > 1 && <option value={ALL}>Rotate across all senders</option>}
          </select>
        </div>

        <div className={row}>
          <span className={label}>To</span>
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            {shown.map((r) => (
              <span key={r} className="flex items-center gap-1.5 rounded-full border border-brand-500 px-3 py-1 text-sm text-slate-800">
                {r}
                <button aria-label={`Remove ${r}`} onClick={() => setRecipients((c) => c.filter((x) => x !== r))} className="text-slate-400 hover:text-slate-700">×</button>
              </span>
            ))}
            {more > 0 && (
              <button
                title="Clear the extra recipients"
                onClick={() => setRecipients((c) => c.slice(0, 3))}
                className="rounded-full border border-brand-500 px-3 py-1 text-sm text-slate-800"
              >
                +{more}
              </button>
            )}
            <input
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              onKeyDown={onTypedKey}
              onBlur={commitTyped}
              placeholder={recipients.length ? "" : "recipient@example.com"}
              aria-label="Recipients"
              className="min-w-[10rem] flex-1 bg-transparent py-1 text-base outline-none placeholder:text-slate-400"
            />
          </div>
          <input ref={fileRef} type="file" accept=".csv,.txt,text/csv,text/plain" onChange={onFile} className="hidden" />
          <button onClick={() => fileRef.current?.click()} className="flex shrink-0 items-center gap-2 text-base font-medium text-brand-600 hover:underline">
            <UploadIcon size={20} /> Upload List
          </button>
        </div>
        {(uploaded || recipients.length > 0) && (
          <p className="border-b border-slate-100 py-1.5 pl-[104px] text-xs text-brand-700">
            {uploaded && <>{uploaded.count} emails detected in {uploaded.name} · </>}
            {recipients.length} recipient{recipients.length === 1 ? "" : "s"} total
          </p>
        )}

        <div className={row}>
          <span className={label}>Subject</span>
          <input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Subject" aria-label="Subject" className="flex-1 bg-transparent py-1 text-base outline-none placeholder:text-slate-400" />
        </div>

        <div className="flex flex-wrap items-center gap-x-8 gap-y-3 py-5">
          <label className="flex items-center gap-4 text-[15px] text-slate-700">
            Delay between 2 emails
            <input
              type="number" min={0} max={3600} value={delay} placeholder="00" title="Seconds between two emails"
              onChange={(e) => setDelay(e.target.value)} className={numBox}
            />
          </label>
          <label className="flex items-center gap-4 text-[15px] text-slate-700">
            Hourly Limit
            <input
              type="number" min={1} max={maxHourly ?? undefined} value={hourly} placeholder="00"
              title={`Emails per hour, per sender${maxHourly ? ` (max ${maxHourly})` : ""}`}
              onChange={(e) => setHourly(e.target.value)} className={numBox}
            />
          </label>
        </div>

        <RichEditor onChange={setBody} />
        {error && <p role="alert" className="mt-3 text-sm text-red-600">{error}</p>}
      </div>
    </div>
  );
}
