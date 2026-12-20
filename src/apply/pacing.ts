/**
 * `bivrotha apply` and the management API's rate limit (OP-61). The limit is per credential in a fixed
 * 60 second window (RateLimit-Remaining, RateLimit-Reset); a batch of N costs N + 1. Every answer tells
 * what is left, so before the next call the apply waits for the window to end when the call would not
 * fit, and a 429 with `Retry-After` is waited out and sent again (a refused call ran nothing, so
 * sending it again repeats nothing).
 */

/** The part of a response the pacing reads; a fetch Response has it. */
export interface Headers {
  get(name: string): string | null;
}

interface Window {
  remaining: number;
  /** Epoch ms at which the window ends. */
  resetAt: number;
}

/** Clock and sleep, replaceable in a test. */
export const clock = {
  now: (): number => Date.now(),
  sleep: (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms)),
};

/** The longest one wait lasts: one window. */
export const MAX_WAIT_MS = 60_000;
/** How many times a 429 is waited out and sent again. */
export const MAX_RETRIES = 2;

/** What each transport has been told about its credential's window (the Api objects are copied, the transport is shared). */
const windows = new WeakMap<object, Window>();

/** The requests a call takes from the window: one, or for `batch` one plus each request in it. */
export function costOf(path: string, body: unknown): number {
  if (path.split("?")[0] !== "batch") return 1;
  const n = (body as { requests?: unknown[] } | undefined)?.requests?.length;
  return 1 + (typeof n === "number" ? n : 0);
}

/** Waits for the end of the window when the last answer said fewer than `cost` requests are left. */
export async function waitForRoom(transport: object, cost: number): Promise<void> {
  const w = windows.get(transport);
  if (!w) return;
  const left = w.resetAt - clock.now();
  if (left <= 0) windows.delete(transport);
  else if (w.remaining < cost) {
    await clock.sleep(Math.min(left, MAX_WAIT_MS));
    windows.delete(transport);
  }
}

const seconds = (h: Headers, name: string): number | undefined => {
  const v = h.get(name);
  const n = v === null ? Number.NaN : Number(v);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
};

/** Remembers the window an answer reported; an answer without the headers changes nothing. */
export function noteWindow(transport: object, headers: Headers | undefined): void {
  if (!headers) return;
  const remaining = seconds(headers, "ratelimit-remaining");
  const reset = seconds(headers, "ratelimit-reset");
  if (remaining === undefined || reset === undefined) return;
  windows.set(transport, { remaining, resetAt: clock.now() + reset * 1000 });
}

/** How long a 429 asks to wait, in ms (Retry-After, else RateLimit-Reset); undefined when it says nothing. */
export function retryAfterMs(headers: Headers | undefined): number | undefined {
  if (!headers) return undefined;
  const s = seconds(headers, "retry-after") ?? seconds(headers, "ratelimit-reset");
  return s === undefined ? undefined : Math.min(Math.max(s, 1) * 1000, MAX_WAIT_MS);
}
