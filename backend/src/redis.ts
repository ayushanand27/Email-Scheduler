/**
 * redis.ts - Redis connection and the small atomic counters used for rate limiting.
 *
 * "Atomic" means Redis runs the whole step in one go, so two workers can never both take the
 * last slot of an hour. That is why the hourly limit stays correct with many workers, which
 * an in-memory counter could not do.
 */
import { Redis } from "ioredis";
import { config } from "./config";

/** BullMQ requires maxRetriesPerRequest = null on its connections. */
export function createRedis(): Redis {
  return new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
}

export const redis = createRedis();

// Atomic "take one slot in this window if the limit allows it".
// Returns the new count, or -1 when the window is already full.
// Doing GET+INCR in one Lua script is what makes the limit safe across many workers.
redis.defineCommand("takeSlot", {
  numberOfKeys: 1,
  lua: `
    local current = tonumber(redis.call('GET', KEYS[1]) or '0')
    if current >= tonumber(ARGV[1]) then return -1 end
    current = redis.call('INCR', KEYS[1])
    if current == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[2]) end
    return current
  `,
});

// Atomic INCR that also sets an expiry on first use (used for the overflow queue position).
redis.defineCommand("incrWithTtl", {
  numberOfKeys: 1,
  lua: `
    local n = redis.call('INCR', KEYS[1])
    if n == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
    return n
  `,
});

// Give a slot back (send failed), never going below zero.
redis.defineCommand("releaseSlot", {
  numberOfKeys: 1,
  lua: `
    local current = tonumber(redis.call('GET', KEYS[1]) or '0')
    if current > 0 then return redis.call('DECR', KEYS[1]) end
    return 0
  `,
});

type Scripted = {
  takeSlot: (key: string, limit: number, ttlMs: number) => Promise<number>;
  incrWithTtl: (key: string, ttlMs: number) => Promise<number>;
  releaseSlot: (key: string) => Promise<number>;
};
const scripted = redis as unknown as Scripted;

export const takeSlot = (key: string, limit: number, ttlMs: number) =>
  scripted.takeSlot(key, limit, ttlMs);
export const incrWithTtl = (key: string, ttlMs: number) => scripted.incrWithTtl(key, ttlMs);
export const releaseSlot = (key: string) => scripted.releaseSlot(key);

/** How many slots each key has used (missing key = 0). */
export async function usedSlots(keys: string[]): Promise<number[]> {
  if (keys.length === 0) return [];
  const values = await redis.mget(...keys);
  return values.map((v) => Number(v ?? 0));
}
