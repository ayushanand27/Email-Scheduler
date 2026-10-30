/** Pure helpers for hour windows and send-time planning (unit tested, no I/O). */

export const HOUR_MS = 60 * 60 * 1000;

export function hourWindowStart(nowMs: number): number {
  return Math.floor(nowMs / HOUR_MS) * HOUR_MS;
}

export function nextHourWindowStart(nowMs: number): number {
  return hourWindowStart(nowMs) + HOUR_MS;
}

export function rateKey(senderId: string, windowStartMs: number): string {
  return `rl:${senderId}:${windowStartMs}`;
}

/** Counter of jobs pushed out of a full window, used to give each one a slot in a later window. */
export function overflowKey(senderId: string, fromWindowStartMs: number): string {
  return `rl-overflow:${senderId}:${fromWindowStartMs}`;
}

export interface PlannedSend {
  at: number;
  senderIndex: number;
}

/**
 * Plan a send time (and sender) for every recipient of one campaign.
 *  - Emails go round-robin across the chosen senders.
 *  - Each email is at least `delayMs` after the previous one, starting at max(start, now).
 *  - A sender never gets more than `hourlyLimit` emails in one clock-hour window. When its
 *    window is full the email moves to the start of the next window, so order is kept.
 *  - `alreadyUsed` = slots each sender has already used in the current window (from Redis),
 *    so a second campaign in the same hour does not over-book a sender.
 * The worker still checks the limit atomically in Redis at send time; this plan just makes the
 * times shown in the UI realistic and avoids a burst of over-limit jobs.
 */
export function planSchedule(opts: {
  count: number;
  senderCount: number;
  startMs: number;
  delayMs: number;
  nowMs: number;
  hourlyLimit: number;
  alreadyUsed?: number[];
}): PlannedSend[] {
  const { count, senderCount, delayMs, hourlyLimit } = opts;
  const used = new Map<string, number>();
  const currentWindow = hourWindowStart(opts.nowMs);
  opts.alreadyUsed?.forEach((n, s) => used.set(`${s}:${currentWindow}`, n));

  const out: PlannedSend[] = [];
  let t = Math.max(opts.startMs, opts.nowMs);
  for (let i = 0; i < count; i++) {
    const s = i % senderCount;
    if (i > 0) t += delayMs;
    for (;;) {
      const key = `${s}:${hourWindowStart(t)}`;
      const n = used.get(key) ?? 0;
      if (n < hourlyLimit) {
        used.set(key, n + 1);
        break;
      }
      t = nextHourWindowStart(t);
    }
    out.push({ at: t, senderIndex: s });
  }
  return out;
}

/**
 * Where a job goes when its sender's window is full at send time.
 * `overflowIndex` is 1 for the first job pushed out of this window, 2 for the next, ...
 * (an atomic Redis INCR, so it is correct across workers). The first `hourlyLimit` overflow
 * jobs fill the next window, the next ones the window after that, and so on: each job lands
 * in the next window that still has room, in the order it was pushed out, spaced by `gapMs`
 * so they do not all wake up at the same millisecond.
 */
export function overflowResumeAt(
  nowMs: number,
  overflowIndex: number,
  hourlyLimit: number,
  gapMs: number
): number {
  const i = Math.max(0, overflowIndex - 1);
  const windowsAhead = 1 + Math.floor(i / hourlyLimit);
  const posInWindow = i % hourlyLimit;
  const offset = Math.min(posInWindow * Math.max(gapMs, 1), HOUR_MS - 1);
  return hourWindowStart(nowMs) + windowsAhead * HOUR_MS + offset;
}
