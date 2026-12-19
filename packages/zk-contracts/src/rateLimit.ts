/** Sliding-window rate limiter keyed by farmer address (doc 03 §10:
 *  proof-server DoS control — 5 claim attempts per hour per farmer). */

export class RateLimiter {
  private attempts = new Map<string, number[]>();

  constructor(private maxPerWindow: number, private windowMs = 3_600_000) {}

  /** Records an attempt; returns true when the caller is over the limit. */
  isLimited(key: string): boolean {
    const now = Date.now();
    const windowStart = now - this.windowMs;
    const history = (this.attempts.get(key) ?? []).filter((t) => t >= windowStart);
    if (history.length >= this.maxPerWindow) {
      this.attempts.set(key, history);
      return true;
    }
    history.push(now);
    this.attempts.set(key, history);
    return false;
  }
}
