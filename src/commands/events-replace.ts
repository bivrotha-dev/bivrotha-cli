import { CliError, EXIT, str, usage } from "../args.ts";
import { client } from "../http.ts";
import { readBody } from "../resources.ts";
import type { Env } from "./env.ts";

const USE = `bivrotha events replace <eventId> --file event.json [--property <id>]
  Corrects one stored event in place under the same id (PUT /events/{eventId}). The file holds the
  whole corrected event: {"eventName": "...", "subject": {"propertyIdScoped": "..."},
  "attributes": {...}} and optionally "occurredAt" and "purposes". The property is the --property
  flag or the file's "propertyId". Counters, audiences and rollups are rebuilt as if the corrected
  event had arrived first; refunds stay attached. Sending the same correction again changes nothing.`;

/** The PUT body of `events replace`: the file's event, with the property from --property when set. */
export function replaceBody(
  file: Record<string, unknown>,
  property: string | undefined,
): Record<string, unknown> {
  const body: Record<string, unknown> = { ...file, ...(property ? { propertyId: property } : {}) };
  if (!body.propertyId)
    throw usage(`needs a property (--property or "propertyId" in the file)\n${USE}`);
  if (typeof body.eventName !== "string" || !body.subject)
    throw new CliError(`the event needs "eventName" and "subject"\n${USE}`, EXIT.USAGE);
  return body;
}

/** `events replace <eventId> --file event.json`: PUT /events/{eventId} on the management API. */
export function replaceEvent(e: Env): Promise<unknown> {
  const a = e.args;
  const c = client(e.ctx(), e.fetch);
  const id = a.pos[2];
  if (!id) throw usage(USE);
  const body = replaceBody(readBody(a), str(a, "--property") ?? c.ctx.property);
  return c.mgmt("PUT", `events/${encodeURIComponent(id)}`, { body });
}
