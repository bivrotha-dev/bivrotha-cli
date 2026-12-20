import { CliError, EXIT, has, need, str, usage } from "../args.ts";
import { adapters, type Ctx, type Item, type Kind, rowsOf } from "../apply/kinds.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

export const RESTORE_HELP = `bivrotha trash ls [--kind <kind>] [--limit n]
bivrotha trash get <id>
bivrotha restore <id> [--dry-run]            (also: bivrotha trash restore <id>)
bivrotha events deletions [--limit n]
bivrotha events restore <deletionId> [--dry-run]
  Undo for 7 days after a delete (OP-72).
  trash ls         configuration deleted in the last 7 days: audiences, flags, schemas, destinations,
                   experiments, ... with the day the entry ends
  trash get        one entry as the config file writes the resource
  restore <id>     creates the resource again from its last state, through the create path of its
                   config-as-code kind (the same call 'apply' makes), then takes the entry out of the
                   trash. A resource that exists again under that name is refused. The new resource
                   has a new id; anything that refers to it by id must be applied again. Values the
                   resource's GET never showed (secrets) are not kept and must be set again.
  events deletions the event deletions that can still be undone, newest first
  events restore   puts the events of one deletion back with their ids and times; counters and
                   audiences are rebuilt within seconds. --dry-run counts what would come back.
  A point-in-time restore of the whole organisation is a support request: see docs/restore.md.`;

interface Entry {
  id: string;
  kind: string;
  name: string;
  body: Record<string, unknown>;
}

/** The apply Ctx of a CLI client: every adapter call is one management API call with its own query. */
export function applyCtx(e: Env): Ctx {
  const c = client(e.ctx(), e.fetch);
  return {
    org: c.ctx.org,
    props: new Map(),
    confirmEnv: str(e.args, "--confirm-env"),
    call: (method, path, body, headers) => {
      const [p = "", q = ""] = path.split("?");
      return c.mgmt(method, p, {
        query: Object.fromEntries(new URLSearchParams(q)),
        ...(body === undefined ? {} : { body }),
        ...(headers ? { headers } : {}),
      });
    },
  };
}

/** Names of properties and their domains to ids, for items that name their property. */
async function loadProps(ctx: Ctx) {
  for (const p of rowsOf(await ctx.call("GET", "properties"))) {
    if (!p.id) continue;
    for (const r of [p.name, ...(Array.isArray(p.domains) ? p.domains : [])])
      if (typeof r === "string" && r) ctx.props.set(r, String(p.id));
  }
}

/**
 * `restore <id>`: reads the trash entry (GET /trash/{id}), creates the resource with the adapter of its
 * kind (the config file's create path, so there is no second create implementation on the server),
 * then takes the entry out of the trash (DELETE /trash/{id}). `--dry-run` creates nothing.
 */
export async function restoreResource(e: Env, id: string): Promise<unknown> {
  const c = client(e.ctx(), e.fetch);
  const entry = (await c.mgmt("GET", `trash/${encodeURIComponent(id)}`)) as Entry;
  const adapter = (adapters as Record<string, (typeof adapters)[Kind]>)[entry.kind];
  if (!adapter)
    throw new CliError(
      `${entry.kind} ${entry.name}: this kind is not part of the config file, so the CLI cannot create it again; ` +
        `its last state is in 'bivrotha trash get ${id}'`,
      EXIT.INVALID,
    );
  const ctx = applyCtx(e);
  const item = entry.body as Item;
  if (typeof item.property === "string") await loadProps(ctx);
  const same = (await adapter.list(ctx, [item])).find((l) => adapter.key(l) === adapter.key(item));
  if (same)
    throw new CliError(
      `${entry.kind} ${entry.name} exists again: nothing to restore (drop the entry with DELETE /trash/${id})`,
      EXIT.INVALID,
    );
  if (c.ctx.dryRun) return { dryRun: true, kind: entry.kind, name: entry.name, wouldCreate: item };
  await adapter.create(ctx, item);
  await c.mgmt("DELETE", `trash/${encodeURIComponent(id)}`);
  return { restored: { id, kind: entry.kind, name: entry.name } };
}

function trash(e: Env, sub: string | undefined, rest: string[]): Promise<unknown> | unknown {
  const a = e.args;
  const c = client(e.ctx(), e.fetch);
  if (sub === undefined || sub === "ls" || sub === "list")
    return c.mgmt("GET", "trash", { query: { kind: str(a, "--kind"), limit: str(a, "--limit") } });
  const id = rest[0];
  if (sub === "get") {
    if (!id) throw usage("bivrotha trash get <id>");
    return c.mgmt("GET", `trash/${encodeURIComponent(id)}`);
  }
  if (sub === "restore") {
    if (!id) throw usage("bivrotha trash restore <id>");
    return restoreResource(e, id);
  }
  throw usage(RESTORE_HELP);
}

/** `events deletions`: GET /events/deletions. */
export const eventDeletions = (e: Env) =>
  client(e.ctx(), e.fetch).mgmt("GET", "events/deletions", {
    query: { limit: str(e.args, "--limit") },
  });

/** `events restore <deletionId>`: POST /events/restore (`--dry-run` counts only). */
export function restoreEvents(e: Env) {
  const id = need(e.args, 2, "bivrotha events restore <deletionId> [--dry-run]");
  return client(e.ctx(), e.fetch).mgmt("POST", "events/restore", {
    body: { deletionId: id, ...(has(e.args, "--dry-run") ? { dryRun: true } : {}) },
  });
}

export const command: Command[] = [
  {
    names: ["restore"],
    run: (e) => {
      const id = e.args.pos[1];
      if (!id) throw usage("bivrotha restore <id> [--dry-run]  (ids: bivrotha trash ls)");
      return restoreResource(e, id);
    },
    summary: "restore <id>: create a resource deleted in the last 7 days again (OP-72)",
    help: { restore: RESTORE_HELP },
  },
  {
    names: ["trash"],
    run: (e) => trash(e, e.args.pos[1], e.args.pos.slice(2)),
    summary: "trash ls|get|restore: configuration deleted in the last 7 days (OP-72)",
    help: { trash: RESTORE_HELP },
    complete: { trash: ["ls", "get", "restore"] },
  },
];
