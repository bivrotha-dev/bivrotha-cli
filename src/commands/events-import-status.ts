import { CliError, EXIT } from "../args.ts";
import { type Client, client, errorText, exitFor, pin } from "../http.ts";
import { outputMode } from "../output.ts";
import type { Env } from "./env.ts";

/** What GET /v1/import/status answers (EV-Q3). */
export interface ImportStatus {
  queued: number;
  oldestQueuedAt: string | null;
  processedLastMinute: number;
  estimatedSecondsToDrain: number | null;
}

/** Times one chunk of `events import --backfill` is sent again after a 429 before the command fails. */
export const IMPORT_RETRIES = 10;

/** `events import-status`: the imported events still waiting for the engine and how fast they drain. */
export async function importStatus(e: Env): Promise<unknown> {
  const c = client(e.ctx(), e.fetch);
  const r = (await c.edge("GET", "v1/import/status")) as ImportStatus & { requestId?: string };
  return outputMode(e.args) === "table" ? [statusRow(r)] : r;
}

/** One table row: the estimate in words so a person reads it at a glance. */
export function statusRow(s: ImportStatus) {
  return {
    queued: s.queued,
    oldest: s.oldestQueuedAt ?? "-",
    processedLastMinute: s.processedLastMinute,
    drainsIn: s.estimatedSecondsToDrain === null ? "unknown" : `${s.estimatedSecondsToDrain}s`,
  };
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The tokens left and the refill per second of the events bucket in an import answer; undefined for any other bucket. */
export function eventsBucket(h: Headers): { remaining: number; rate: number } | undefined {
  if (!/(^|;)\s*scope=import_events\b/.test(h.get("ratelimit-policy") ?? "")) return undefined;
  const rate = Number(h.get("ratelimit-limit"));
  const remaining = Number(h.get("ratelimit-remaining"));
  return Number.isFinite(rate) && Number.isFinite(remaining) ? { remaining, rate } : undefined;
}

/** Seconds to wait before the next chunk of `n` events so the events bucket holds it; 0 when it does. */
export function waitFor(
  bucket: { remaining: number; rate: number } | undefined,
  n: number,
): number {
  if (!bucket || bucket.rate <= 0 || bucket.remaining >= n) return 0;
  return Math.ceil((n - bucket.remaining) / bucket.rate);
}

/** Retry-After of a 429 in seconds (at least 1): the header, else the body's retryAfter. */
export function retryAfterSeconds(h: Headers, text: string): number {
  const header = Number(h.get("retry-after"));
  if (Number.isFinite(header) && header > 0) return Math.ceil(header);
  try {
    const n = Number((JSON.parse(text) as { retryAfter?: unknown }).retryAfter);
    if (Number.isFinite(n) && n > 0) return Math.ceil(n);
  } catch {
    // no body to read: wait the minimum
  }
  return 1;
}

export interface ImportPacer {
  /** Waits (injected in tests). */
  sleep?: (ms: number) => Promise<void>;
  /** Told when the command waits, with the reason. */
  note?: (line: string) => void;
}

/**
 * POST /v1/import for one chunk, paced (EV-99): before it, waits until the events bucket the last
 * answer described holds the chunk; a 429 (rate_limited, scope import_events or import_backlog) is
 * waited out for its Retry-After and the same chunk, with the same event ids, is sent again, up to
 * IMPORT_RETRIES times. Any other error fails at once, as `c.edge` would.
 */
export function importPacer(c: Client, p: ImportPacer = {}) {
  const sleep = p.sleep ?? defaultSleep;
  let bucket: { remaining: number; rate: number } | undefined;
  return async function send(
    query: Record<string, string | number | undefined>,
    body: { events: unknown[] },
  ) {
    const { ctx } = c;
    if (!ctx.apiKey || !ctx.property)
      throw new CliError(
        "edge calls need BIVROTHA_PROPERTY_ID (or --property / --env) and BIVROTHA_API_KEY (bvk_ secret), or `bivrotha keys use <secret>`",
        EXIT.AUTH,
      );
    const wait = waitFor(bucket, body.events.length);
    if (wait > 0) {
      p.note?.(`waiting ${wait}s for the import rate limit\n`);
      await sleep(wait * 1000);
    }
    const qs = Object.entries(query)
      .filter(([, v]) => v !== undefined && v !== "")
      .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
      .join("&");
    const url = `${ctx.edgeUrl}/v1/import${qs ? `?${qs}` : ""}`;
    for (let attempt = 0; ; attempt++) {
      let r: Response;
      try {
        r = await c.fetch(url, {
          method: "POST",
          headers: {
            "user-agent": "bivrotha-cli",
            "content-type": "application/json",
            "x-bivrotha-property": ctx.property,
            "x-bivrotha-secret": ctx.apiKey,
            ...pin(ctx),
            ...(ctx.test ? { "x-bivrotha-test": "1" } : {}),
          },
          body: JSON.stringify(body),
        });
      } catch (err) {
        throw new CliError(
          `POST ${url}: ${err instanceof Error ? err.message : err}`,
          EXIT.UNAVAILABLE,
        );
      }
      const text = await r.text();
      if (r.status === 429 && attempt < IMPORT_RETRIES) {
        const secs = retryAfterSeconds(r.headers, text);
        p.note?.(`import rate limit reached; sending the same chunk again in ${secs}s\n`);
        await sleep(secs * 1000);
        continue;
      }
      if (!r.ok)
        throw new CliError(
          `POST ${url.split("?")[0]}: ${errorText(r.status, text)}`,
          exitFor(r.status),
        );
      bucket = eventsBucket(r.headers);
      return (text ? JSON.parse(text) : null) as unknown;
    }
  };
}
