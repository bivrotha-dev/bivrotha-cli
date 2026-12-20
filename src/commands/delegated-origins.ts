import { readFileSync } from "node:fs";
import { CliError, EXIT, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

const USE = `bivrotha properties origins delegate --target <host> --file <domains.txt> [--property <id>]
bivrotha properties origins delegate list [--property <id>]
bivrotha properties origins delegate remove <domain>... [--property <id>]
  Delegated origins: customer-operated domains (a seller's own shop site) that CNAME to <host>, a
  name under one of the property's verified domains. --file has one domain per line (blank lines
  and # comments skipped; at most 500 per call). Each domain's CNAME is checked now and again every
  day; one that stops pointing at <host> is removed after two failed checks. Prints one
  {domain, status, seen?} per domain.`;

/** `properties origins delegate ...` on /properties/{id}/origins/delegated. */
async function delegate(e: Env): Promise<unknown> {
  const a = e.args;
  const ctx = e.ctx();
  const id = str(a, "--property") ?? ctx.property;
  if (!id) throw usage(`${USE}\n  (no property: pass --property, or set BIVROTHA_PROPERTY_ID)`);
  if (!ctx.org)
    throw new CliError("an organization is needed: --org or `bivrotha login`", EXIT.USAGE);
  const path = `properties/${encodeURIComponent(id)}/origins/delegated`;
  const c = client(ctx, e.fetch);
  const sub = a.pos[3];
  if (sub === "list" || sub === "ls") {
    const out: unknown[] = [];
    let cursor: string | null = null;
    do {
      const page = (await c.mgmt("GET", path, {
        query: { orgId: ctx.org, limit: "500", ...(cursor ? { cursor } : {}) },
      })) as { origins: unknown[]; nextCursor: string | null };
      out.push(...page.origins);
      cursor = page.nextCursor;
    } while (cursor);
    return out;
  }
  if (sub === "remove" || sub === "rm") {
    const domains = a.pos.slice(4);
    if (!domains.length) throw usage(USE);
    return c.mgmt(
      "DELETE",
      `${path}?orgId=${encodeURIComponent(ctx.org)}&${domains
        .map((d) => `domain=${encodeURIComponent(d)}`)
        .join("&")}`,
    );
  }
  const target = str(a, "--target");
  const file = str(a, "--file");
  if (!target || !file) throw usage(USE);
  const domains = readFileSync(file, "utf8")
    .split(/\r?\n/)
    .map((l) => l.replace(/#.*/, "").trim())
    .filter(Boolean);
  if (!domains.length) throw new CliError(`${file} holds no domains`, EXIT.USAGE);
  const out: unknown[] = [];
  for (let i = 0; i < domains.length; i += 500) {
    const r = (await c.mgmt("POST", path, {
      body: { orgId: ctx.org, target, domains: domains.slice(i, i + 500) },
    })) as { results?: unknown[] };
    out.push(...(r.results ?? []));
  }
  return out;
}

export const command: Command = {
  names: ["properties", "property"],
  when: (a) => a.pos[1] === "origins" && a.pos[2] === "delegate",
  run: delegate,
  summary: "properties origins delegate  register customer domains that CNAME to your verified one",
  help: { delegate: USE },
  complete: { properties: ["origins"] },
};
