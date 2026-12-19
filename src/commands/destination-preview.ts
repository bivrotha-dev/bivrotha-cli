import { readFileSync } from "node:fs";
import { CliError, EXIT, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

export const DEST_PREVIEW_HELP = `bivrotha destinations preview <id> [--event event.json]
  Shows the request(s) a destination would send for a sample event, without sending or logging anything:
  the event filter, sensitive-field policy, event_map, fieldMap rules and the driver or the template run as for a
  real send. Secrets are masked. --event is a file (or inline JSON) holding the event, {"name": ..., "attributes": {...},
  "context": {...}, "subject": ...}, or {"event": {...}}; without it the synthetic bivrotha.test event is used.
  The answer lists requests {method, url, headers, body}, warnings (fieldMap rules that produced no field) and
  skipped (why nothing would be sent).`;

/** The sample event of --event: a file path or inline JSON, as the event or as {event}. */
export function sampleEvent(raw: string): Record<string, unknown> {
  const text = /^\s*[{[]/.test(raw) ? raw : readFileSync(raw, "utf8");
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw new CliError("--event must be a JSON file or JSON text", EXIT.USAGE);
  }
  const o = v as { event?: unknown };
  const ev = o && typeof o === "object" && o.event && typeof o.event === "object" ? o.event : v;
  const name = (ev as { name?: unknown } | null)?.name;
  if (!ev || typeof ev !== "object" || Array.isArray(ev) || typeof name !== "string")
    throw new CliError('--event needs an object with a "name"', EXIT.USAGE);
  return ev as Record<string, unknown>;
}

/** `destinations preview <id> [--event event.json]` (IN-24). */
export function destinationPreview(e: Env): Promise<unknown> {
  const a = e.args;
  const id = encodeURIComponent(need(a, 2, DEST_PREVIEW_HELP));
  const raw = str(a, "--event");
  if (a.flags.has("--event") && raw === undefined) throw usage("--event <file|json>");
  const c = client(e.ctx(), e.fetch);
  return c.mgmt("POST", `destinations/${id}/preview`, {
    body: raw ? { event: sampleEvent(raw) } : {},
  });
}

export const command: Command = {
  names: ["destinations", "destination", "dest"],
  when: (a) => a.pos[1] === "preview",
  run: destinationPreview,
  summary: "preview: the request a destination would send for a sample event",
  help: { destinations: DEST_PREVIEW_HELP },
  complete: { destinations: ["preview"] },
};
