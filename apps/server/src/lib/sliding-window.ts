import { slidingWindow } from "@leeroy/core";

/**
 * Counts events per key in memory over a sliding window. Nothing about who caused them is kept
 * beyond the key, and a restart resets everything (by design: the intake never stores addresses).
 */
export class SlidingWindowLimiter {
  readonly #events = new Map<string, number[]>();
  readonly #windowMs: number;
  readonly #limit: number;
  readonly #maxKeys: number;

  constructor(options: { windowMs: number; limit: number; maxKeys?: number }) {
    this.#windowMs = options.windowMs;
    this.#limit = options.limit;
    this.#maxKeys = options.maxKeys ?? 50_000;
  }

  /** Whether another event is allowed now, and when it would be if not. Doesn't count. */
  check(key: string, now = Date.now()) {
    const result = slidingWindow(this.#events.get(key) ?? [], now, this.#windowMs, this.#limit);
    return { allowed: result.allowed, retryAfterMs: result.retryAfterMs };
  }

  /** Counts an event when allowed; returns whether it was. */
  tryAcquire(key: string, now = Date.now()) {
    const result = slidingWindow(this.#events.get(key) ?? [], now, this.#windowMs, this.#limit);
    if (!result.allowed) return { allowed: false, retryAfterMs: result.retryAfterMs };
    this.#events.delete(key);
    this.#events.set(key, [...result.kept, now]);
    this.#prune(now);
    return { allowed: true, retryAfterMs: 0 };
  }

  /** Forgets the keys that start with `prefix` (a new link resets the counters of its intake). */
  reset(prefix: string) {
    for (const key of this.#events.keys()) if (key.startsWith(prefix)) this.#events.delete(key);
  }

  #prune(now: number) {
    if (this.#events.size <= this.#maxKeys) return;
    for (const [key, times] of this.#events)
      if (times.every((t) => now - t >= this.#windowMs)) this.#events.delete(key);
    // Still too many: drop the oldest keys (insertion order) so memory stays bounded.
    for (const key of this.#events.keys()) {
      if (this.#events.size <= this.#maxKeys) break;
      this.#events.delete(key);
    }
  }
}
