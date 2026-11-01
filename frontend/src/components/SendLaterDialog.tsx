import { useState } from "react";
import { CalendarIcon } from "./icons";

/** Tomorrow at the given time (or the current time of day when no hour is given). */
function tomorrowAt(h?: number, m = 0): Date {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  if (h !== undefined) d.setHours(h, m, 0, 0);
  else d.setSeconds(0, 0);
  return d;
}

/** Format a Date for a datetime-local input (local time, minute precision). */
function inputValue(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Quick choices shown in the dialog (tomorrow, 10:00 AM, 11:00 AM, 3:00 PM). */
export const PRESETS: { label: string; at: () => Date }[] = [
  { label: "Tomorrow", at: () => tomorrowAt() },
  { label: "Tomorrow, 10:00 AM", at: () => tomorrowAt(10) },
  { label: "Tomorrow, 11:00 AM", at: () => tomorrowAt(11) },
  { label: "Tomorrow, 3:00 PM", at: () => tomorrowAt(15) },
];

/** Popover from the Figma: custom date/time + presets. Done hands back the chosen start time. */
/** Dialog to pick when the emails should start going out: a preset or a custom date and time. */
export function SendLaterDialog({
  initial,
  onCancel,
  onDone,
}: {
  initial: Date | null;
  onCancel: () => void;
  onDone: (at: Date, label: string) => void;
}) {
  const [custom, setCustom] = useState(initial ? inputValue(initial) : "");
  const [picked, setPicked] = useState<number | "custom" | null>(initial ? "custom" : null);

  const valid = picked === "custom" ? custom !== "" && !Number.isNaN(new Date(custom).getTime()) : picked !== null;
  const finish = () => {
    if (picked === null || !valid) return;
    if (picked === "custom") {
      const d = new Date(custom);
      onDone(d, d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }));
    } else onDone(PRESETS[picked].at(), PRESETS[picked].label);
  };

  return (
    <div role="dialog" aria-label="Send later" className="absolute right-0 top-full z-30 mt-3 w-[380px] max-w-[92vw] rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
      <h3 className="text-lg font-semibold">Send Later</h3>

      <label className="relative mt-5 block border-b border-slate-300 pb-2 focus-within:border-brand-500">
        <span className="sr-only">Pick date &amp; time</span>
        <input
          type="datetime-local"
          value={custom}
          onChange={(e) => {
            setCustom(e.target.value);
            setPicked("custom");
          }}
          className={`w-full bg-transparent text-[15px] outline-none ${custom ? "text-slate-900" : "text-slate-500"}`}
        />
        <CalendarIcon size={18} className="pointer-events-none absolute right-0 top-0.5 bg-white text-slate-500" />
      </label>

      <ul className="mt-4 space-y-0.5">
        {PRESETS.map((p, i) => (
          <li key={p.label}>
            <button
              type="button"
              onClick={() => {
                setPicked(i);
                setCustom(inputValue(p.at()));
              }}
              className={`w-full rounded-lg px-2 py-2.5 text-left text-[15px] hover:bg-slate-50 ${picked === i ? "bg-[#e6f6ec] font-medium" : ""}`}
            >
              {p.label}
            </button>
          </li>
        ))}
      </ul>

      <div className="mt-6 flex items-center justify-end gap-3">
        <button type="button" onClick={onCancel} className="rounded-full px-5 py-2 text-[15px] font-medium hover:bg-slate-50">
          Cancel
        </button>
        <button
          type="button"
          disabled={!valid}
          onClick={finish}
          className="rounded-full border border-brand-500 px-6 py-2 text-[15px] font-medium text-brand-600 hover:bg-brand-50 disabled:cursor-not-allowed disabled:opacity-40"
        >
          Done
        </button>
      </div>
    </div>
  );
}
