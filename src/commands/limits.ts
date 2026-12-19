import { CliError, EXIT } from "../args.ts";
import type { Command } from "../command.ts";
import { errorText, exitFor } from "../http.ts";

const USAGE = `bivrotha limits
  The edge's rate-limit buckets as it enforces them now (GET /v1/limits on the edge; needs no login):
  scope, what a bucket is kept per, requests per second, burst and which calls it counts.
  A 429 names the bucket that refused in its \`scope\`. Counts are kept per edge replica.
  -o json prints the whole rateLimits object next to the buckets.`;

interface Bucket {
  scope: string;
  keyedBy: string;
  ratePerSecond: number;
  burst: number;
  appliesTo: string;
}

/** `limits`: the edge's live rate-limit buckets. */
export const command: Command = {
  names: ["limits"],
  summary: "the edge's rate-limit buckets (scope, rate, burst, what each counts)",
  help: { limits: USAGE },
  async run(e) {
    const url = `${e.ctx().edgeUrl}/v1/limits`;
    let res: Awaited<ReturnType<typeof e.fetch>>;
    try {
      res = await e.fetch(url, { headers: { "user-agent": "bivrotha-cli" } });
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      throw new CliError(`GET ${url}: ${why}`, EXIT.UNAVAILABLE);
    }
    const text = await res.text();
    if (!res.ok) {
      throw new CliError(`GET ${url}: ${errorText(res.status, text)}`, exitFor(res.status));
    }
    const body = JSON.parse(text) as { rateLimits?: { buckets?: Bucket[] } };
    const buckets = body.rateLimits?.buckets;
    if (!buckets) {
      throw new CliError(`GET ${url}: the edge lists no rate-limit buckets`, EXIT.UNAVAILABLE);
    }
    return { items: buckets, rateLimits: body.rateLimits };
  },
};
