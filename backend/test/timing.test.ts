import { describe, expect, it } from "vitest";
import {
  HOUR_MS,
  hourWindowStart,
  nextHourWindowStart,
  overflowResumeAt,
  planSchedule,
  rateKey,
} from "../src/timing";

const T = Date.UTC(2026, 9, 29, 10, 25, 30); // 10:25:30 UTC
const W = hourWindowStart(T);

describe("hour windows", () => {
  it("floors to the start of the hour", () => {
    expect(W).toBe(Date.UTC(2026, 9, 29, 10, 0, 0));
  });
  it("next window is exactly one hour later", () => {
    expect(nextHourWindowStart(T)).toBe(W + HOUR_MS);
  });
  it("a time exactly on the boundary belongs to the new window", () => {
    const edge = W + HOUR_MS;
    expect(hourWindowStart(edge)).toBe(edge);
  });
});

describe("planSchedule", () => {
  const base = { senderCount: 1, nowMs: T, hourlyLimit: 1000 };

  it("spaces emails by the delay", () => {
    const p = planSchedule({ ...base, count: 3, startMs: T + 1000, delayMs: 2000 });
    expect(p.map((x) => x.at)).toEqual([T + 1000, T + 3000, T + 5000]);
  });

  it("a start time in the past means start now", () => {
    const p = planSchedule({ ...base, count: 2, startMs: T - 99999, delayMs: 500 });
    expect(p.map((x) => x.at)).toEqual([T, T + 500]);
  });

  it("rotates across senders", () => {
    const p = planSchedule({ ...base, senderCount: 2, count: 4, startMs: T, delayMs: 0 });
    expect(p.map((x) => x.senderIndex)).toEqual([0, 1, 0, 1]);
  });

  it("moves emails past the hourly limit to the next window, keeping order", () => {
    const p = planSchedule({ ...base, hourlyLimit: 2, count: 5, startMs: T, delayMs: 1000 });
    expect(p.map((x) => x.at)).toEqual([T, T + 1000, W + HOUR_MS, W + HOUR_MS + 1000, W + 2 * HOUR_MS]);
    for (let i = 1; i < p.length; i++) expect(p[i].at).toBeGreaterThanOrEqual(p[i - 1].at);
  });

  it("counts slots already used this hour by other campaigns", () => {
    const p = planSchedule({ ...base, hourlyLimit: 3, alreadyUsed: [2], count: 2, startMs: T, delayMs: 0 });
    expect(p.map((x) => x.at)).toEqual([T, W + HOUR_MS]);
  });

  it("handles 1000+ emails without breaking the per-sender limit", () => {
    const p = planSchedule({ ...base, senderCount: 2, hourlyLimit: 200, count: 1500, startMs: T, delayMs: 2000 });
    expect(p).toHaveLength(1500);
    const perWindow = new Map<string, number>();
    for (const x of p) {
      const k = `${x.senderIndex}:${hourWindowStart(x.at)}`;
      perWindow.set(k, (perWindow.get(k) ?? 0) + 1);
    }
    expect(Math.max(...perWindow.values())).toBeLessThanOrEqual(200);
  });
});

describe("overflowResumeAt", () => {
  it("first overflow job goes to the start of the next window", () => {
    expect(overflowResumeAt(T, 1, 3, 2000)).toBe(W + HOUR_MS);
  });
  it("keeps order and spaces jobs inside the window", () => {
    expect(overflowResumeAt(T, 2, 3, 2000)).toBe(W + HOUR_MS + 2000);
    expect(overflowResumeAt(T, 3, 3, 2000)).toBe(W + HOUR_MS + 4000);
  });
  it("spills into the window after next once the next window is full", () => {
    expect(overflowResumeAt(T, 4, 3, 2000)).toBe(W + 2 * HOUR_MS);
  });
  it("never leaves its target window", () => {
    const at = overflowResumeAt(T, 1000, 1000, 10 * 60 * 1000);
    expect(hourWindowStart(at)).toBe(W + HOUR_MS);
  });
});

describe("rateKey", () => {
  it("is unique per sender and window", () => {
    expect(rateKey("s1", 1)).not.toBe(rateKey("s2", 1));
    expect(rateKey("s1", 1)).not.toBe(rateKey("s1", 2));
  });
});
