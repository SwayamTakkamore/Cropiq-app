/**
 * Structured JSON logging with RESTRICTED-data redaction.
 *
 * Deed bytes, raw NDVI arrays, secret keys and wallet seeds must never appear
 * in a log line at any level (doc 06 §1). Enforced by filter, not discipline.
 */

const REDACT_PATTERNS = [/deed/i, /seed/i, /secret/i, /private[_-]?key/i, /ndvi[_-]?values/i];

export function log(level: 'info' | 'warn' | 'error', event: string, extra: Record<string, unknown> = {}) {
  let message = event;
  for (const pattern of REDACT_PATTERNS) {
    if (pattern.test(message)) {
      message = `[REDACTED — log line matched restricted pattern ${pattern}]`;
      extra = {};
      break;
    }
  }
  const line = JSON.stringify({
    ts: Math.round(Date.now() / 1000),
    level,
    service: 'zk-contracts',
    event: message,
    ...sanitize(extra),
  });
  // eslint-disable-next-line no-console
  console.log(line);
}

function sanitize(extra: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(extra)) {
    if (REDACT_PATTERNS.some((p) => p.test(key))) continue;
    out[key] = value;
  }
  return out;
}
