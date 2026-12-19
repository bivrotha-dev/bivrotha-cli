import { need, str, usage } from "../args.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

const USE = `bivrotha consent tombstone get <subject>
bivrotha consent tombstone lift <subject> --reason <text>
  get: whether the subject was erased, by what, and whether that still applies.
  lift: its events are accepted again; the reason (3 to 500 characters) is kept in the audit log.`;

/**
 * `consent tombstone get|lift <subject>` on the management API (GET/DELETE /consent/tombstones).
 * Not a command of its own: `consent` (lookup.ts) passes the sub-command here.
 */
export function tombstone(e: Env): Promise<unknown> {
  const a = e.args;
  const sub = need(a, 2, USE);
  const query = { subject: need(a, 3, USE) };
  const c = client(e.ctx(), e.fetch);
  if (sub === "get") return c.mgmt("GET", "consent/tombstones", { query });
  if (sub !== "lift") throw usage(USE);
  const reason = str(a, "--reason");
  if (!reason) throw usage(USE);
  return c.mgmt("DELETE", "consent/tombstones", { query, body: { reason } });
}
