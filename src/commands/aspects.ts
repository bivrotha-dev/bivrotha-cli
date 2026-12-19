import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { type Args, CliError, EXIT, has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client, errorText, exitFor } from "../http.ts";
import { findResource, listAll, listQuery, runResource } from "../resources.ts";
import type { Env } from "./env.ts";

export const ASPECTS_HELP = `bivrotha aspects list [--search q] [--domain d1,d2] [--sensitivity s1,s2] [--sort f] [--limit n] [--all]
  [--type enum,multi_enum] [--sources declared] [--purposes advertising] [--pii none,indirect]
  [--explicit-consent true|false] [--overridden true|false] [--enabled true|false]
  [--fields key,type,values] [--relations]
  Filters (comma = any of; the answer keeps the aspects that match all filters). --purposes reads the
  purposes this org has after its overrides. --search is a substring over key, label, description,
  aliases, synonyms and enum values; --fields keeps only those fields of each item; --relations adds
  each aspect's relations. --sort takes key, domain, label, type, cardinality, pii, sensitivity,
  category, halfLifeDays (- for descending).
bivrotha aspects search <q> [--limit n] [--domain d1,d2] [--sensitivity s]
  Ranked search over the map: <q> is a word, a phrase or a sentence. Each hit has a score (0 to 1) and
  a reason (which fields matched which words). Use "aspects list --search" for a plain substring filter.
bivrotha aspects export [--index] [--no-relations] [--out file]
  The whole standard map, no login: NDJSON (a _map header line, then one aspect per line with its
  relations) or, with --index, [key, label, type, sensitivity] per aspect. With --out the file is
  written and its ETag kept in <file>.etag, so the next run sends If-None-Match and answers
  "changed: false" without downloading when the map has not changed.
bivrotha aspects domains
bivrotha aspects show <key> [--depth 1|2]   includes filledBy: sent, derived (from) or counted (event, agg)
bivrotha aspects relations <key> [--depth 1|2]   incoming and outgoing relations
bivrotha aspects version   the release number of the standard map
bivrotha aspects changes [--since n] [--change a,b] [--affected] [--limit n] [--all]
  what each release changed (added, removed, merged, retyped, reclassified, purposes_changed, ...);
  --since is the release you last saw, --affected keeps what touches this org
bivrotha aspects override set <key> [--disabled] [--label l] [--purposes a,b] [--explicit-consent true|false]
  [--half-life-days n] [--extra-values a,b] [--value-alias FROM=to ...] [--inferable true|false]
bivrotha aspects override clear <key>
  The standard aspect map with this org's overrides (docs/aspects.md). override set replaces the
  whole override: a flag you leave out goes back to the standard. --half-life-days is 1 to 3650,
  --extra-values adds enum members (a-z, 0-9, _), --value-alias maps your spelling to a value
  (repeat it; case-insensitive), --inferable false keeps the value out of interest inference.`;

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
  const h = str(a, "--half-life-days");
  if (h !== undefined) {
    const n = Number(h);
    if (!/^\d+$/.test(h) || n < 1 || n > 3650) throw usage("--half-life-days 1..3650");
    b.halfLifeDays = n;
  }
  const ev = str(a, "--extra-values");
  if (ev !== undefined)
    b.extraValues = ev
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  const aliases = a.all.get("--value-alias");
  if (aliases?.length) {
    const m: Record<string, string> = {};
    for (const x of aliases) {
      const i = x.indexOf("=");
      if (i < 1 || i === x.length - 1) throw usage("--value-alias FROM=to");
      m[x.slice(0, i).trim()] = x.slice(i + 1).trim();
    }
    b.valueAliases = m;
  }
  const inf = str(a, "--inferable");
  if (inf !== undefined) {
    if (inf !== "true" && inf !== "false") throw usage("--inferable true|false");
    b.inferable = inf === "true";
  }
  return b;
}

type Rel = {
  relations?: { out?: { type: string; to: string }[]; in?: { type: string; from: string }[] };
};

/**
 * `aspects export`: the public copy of the map (GET /aspects.ndjson or /aspects/index), no token.
 * With `--out file` the ETag is kept in `<file>.etag` and sent back as If-None-Match, so an unchanged
 * map is a 304 and the file is left alone.
 */
async function exportMap(e: Env): Promise<unknown> {
  const a = e.args;
  const index = has(a, "--index");
  const path = index ? "aspects/index" : `aspects.ndjson${has(a, "--no-relations") ? "?relations=0" : ""}`;
  const url = `${e.ctx().apiUrl}/api/v1/${path}`;
  const file = str(a, "--out");
  const tagFile = file ? `${file}.etag` : null;
  const known = file && tagFile && existsSync(file) && existsSync(tagFile);
  const headers: Record<string, string> = { "user-agent": "bivrotha-cli" };
  if (known && tagFile) headers["if-none-match"] = readFileSync(tagFile, "utf8").trim();
  let res: Awaited<ReturnType<typeof e.fetch>>;
  try {
    res = await e.fetch(url, { headers });
  } catch (err) {
    throw new CliError(`GET ${url}: ${err instanceof Error ? err.message : String(err)}`, EXIT.UNAVAILABLE);
  }
  if (res.status === 304) return { file, etag: headers["if-none-match"], changed: false };
  const text = await res.text();
  if (!res.ok) throw new CliError(`GET ${url}: ${errorText(res.status, text)}`, exitFor(res.status));
  if (!file || !tagFile) {
    e.io.out(text);
    return EXIT.OK;
  }
  writeFileSync(file, text);
  const etag = res.headers.get("etag");
  if (etag) writeFileSync(tagFile, `${etag}\n`);
  return { file, etag, bytes: Buffer.byteLength(text), changed: true };
}

export async function aspects(e: Env): Promise<unknown> {
  const a = e.args;
  const c = client(e.ctx(), e.fetch);
  const sub = a.pos[1] ?? "list";
  const depth = str(a, "--depth");
  if (sub === "search") {
    const q = need(a, 2, "bivrotha aspects search <q> [--limit n] [--domain d] [--sensitivity s]");
    return c.mgmt("GET", "aspects/search", {
      query: {
        q,
        limit: str(a, "--limit"),
        domain: str(a, "--domain"),
        sensitivity: str(a, "--sensitivity"),
      },
    });
  }
  if (sub === "list" || sub === "ls") {
    const q = {
      ...listQuery(a),
      domain: str(a, "--domain"),
      sensitivity: str(a, "--sensitivity"),
      type: str(a, "--type"),
      sources: str(a, "--sources"),
      purposes: str(a, "--purposes"),
      pii: str(a, "--pii"),
      explicitConsent: str(a, "--explicit-consent"),
      overridden: str(a, "--overridden"),
      enabled: str(a, "--enabled"),
      fields: str(a, "--fields"),
      relations: has(a, "--relations") ? "1" : undefined,
    };
    return has(a, "--all")
      ? listAll(c, "aspects", q, a, e.io.out)
      : c.mgmt("GET", "aspects", { query: q });
  }
  if (sub === "export") return exportMap(e);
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
        "bivrotha aspects override set <key> --disabled | --label l | --purposes a,b | --explicit-consent true|false | --half-life-days n | --extra-values a,b | --value-alias FROM=to | --inferable true|false",
      );
    return c.mgmt("PUT", `aspects/${enc(key)}/override`, { body });
  }
  // Older forms: `override <key> --data '{..}'`, `clear-override <key>`.
  const r = findResource("aspects");
  if (!r) throw new CliError("aspects resource missing", EXIT.ERROR);
  return runResource(c, r, a, e.io.out);
}

export const command: Command = { names: ["aspects", "aspect"], run: aspects };
