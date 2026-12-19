import { type Args, CliError, EXIT, has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import { findResource, listAll, listQuery, runResource } from "../resources.ts";
import type { Env } from "./env.ts";

export const ASPECTS_HELP = `bivrotha aspects list [--search q] [--domain d1,d2] [--sensitivity s] [--sort f] [--limit n] [--all]
bivrotha aspects search <q> [--all]
bivrotha aspects domains
bivrotha aspects show <key> [--depth 1|2]   includes filledBy: sent, derived (from) or counted (event, agg)
bivrotha aspects relations <key> [--depth 1|2]   incoming and outgoing relations
bivrotha aspects version   the release number of the standard map
bivrotha aspects changes [--since n] [--change a,b] [--affected] [--limit n] [--all]
  what each release changed (added, removed, merged, retyped, reclassified, purposes_changed, ...);
  --since is the release you last saw, --affected keeps what touches this org
bivrotha aspects override set <key> [--disabled] [--label l] [--purposes a,b] [--explicit-consent true|false]
bivrotha aspects override clear <key>
  The standard aspect map with this org's overrides (docs/aspects.md).`;

const enc = encodeURIComponent;

/** PUT /aspects/{key}/override body from flags. */
export function overrideBody(a: Args): Record<string, unknown> {
  const b: Record<string, unknown> = {};
  if (has(a, "--disabled")) b.disabled = true;
  const label = str(a, "--label");
  if (label !== undefined) b.label = label || null;
  const p = str(a, "--purposes");
  if (p !== undefined)
    b.purposes = p
      ? p
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : null;
  const ec = str(a, "--explicit-consent");
  if (ec !== undefined) {
    if (ec !== "true" && ec !== "false") throw usage("--explicit-consent true|false");
    b.explicitConsent = ec === "true";
  }
  return b;
}

type Rel = {
  relations?: { out?: { type: string; to: string }[]; in?: { type: string; from: string }[] };
};

export async function aspects(e: Env): Promise<unknown> {
  const a = e.args;
  const c = client(e.ctx(), e.fetch);
  const sub = a.pos[1] ?? "list";
  const depth = str(a, "--depth");
  if (sub === "list" || sub === "ls" || sub === "search") {
    const q = {
      ...listQuery(a),
      domain: str(a, "--domain"),
      sensitivity: str(a, "--sensitivity"),
      ...(sub === "search" ? { search: need(a, 2, "bivrotha aspects search <q>") } : {}),
    };
    return has(a, "--all")
      ? listAll(c, "aspects", q, a, e.io.out)
      : c.mgmt("GET", "aspects", { query: q });
  }
  if (sub === "domains") return c.mgmt("GET", "aspects/domains");
  if (sub === "version") {
    const j = (await c.mgmt("GET", "aspects", { query: { limit: "1" } })) as { version?: number };
    return { version: j?.version ?? 0 };
  }
  if (sub === "changes") {
    const q = {
      since: str(a, "--since"),
      change: str(a, "--change"),
      affected: has(a, "--affected") ? "true" : undefined,
      limit: str(a, "--limit"),
      cursor: str(a, "--cursor"),
    };
    return has(a, "--all")
      ? listAll(c, "aspects/changes", q, a, e.io.out)
      : c.mgmt("GET", "aspects/changes", { query: q });
  }
  if (sub === "show" || sub === "get") {
    const key = need(a, 2, "bivrotha aspects show <key> [--depth 1|2]");
    return c.mgmt("GET", `aspects/${enc(key)}`, { query: { depth } });
  }
  if (sub === "relations") {
    const key = need(a, 2, "bivrotha aspects relations <key>");
    const j = (await c.mgmt("GET", `aspects/${enc(key)}`, { query: { depth } })) as Rel;
    return {
      items: [
        ...(j?.relations?.out ?? []).map((r) => ({ direction: "out", type: r.type, aspect: r.to })),
        ...(j?.relations?.in ?? []).map((r) => ({ direction: "in", type: r.type, aspect: r.from })),
      ],
    };
  }
  if (sub === "override" && (a.pos[2] === "set" || a.pos[2] === "clear")) {
    const key = need(a, 3, `bivrotha aspects override ${a.pos[2]} <key>`);
    if (a.pos[2] === "clear") return c.mgmt("DELETE", `aspects/${enc(key)}/override`);
    const body = overrideBody(a);
    if (!Object.keys(body).length)
      throw usage(
        "bivrotha aspects override set <key> --disabled | --label l | --purposes a,b | --explicit-consent true|false",
      );
    return c.mgmt("PUT", `aspects/${enc(key)}/override`, { body });
  }
  // Older forms: `override <key> --data '{..}'`, `clear-override <key>`.
  const r = findResource("aspects");
  if (!r) throw new CliError("aspects resource missing", EXIT.ERROR);
  return runResource(c, r, a, e.io.out);
}

export const command: Command = { names: ["aspects", "aspect"], run: aspects };
