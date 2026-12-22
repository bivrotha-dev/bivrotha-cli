import { readFileSync } from "node:fs";
import { parseYaml } from "./apply/yaml.ts";
import { type Args, CliError, EXIT, has, need, str, usage } from "./args.ts";
import type { Client } from "./http.ts";
import { outputMode, streamLine } from "./output.ts";
import type { Resource, Verb } from "./resources/_types.ts";
import { RESOURCES } from "./resources/index.generated.ts";

// Verb and Resource are declared in resources/_types.ts (resource files import them from there).
export type { Resource, Verb } from "./resources/_types.ts";

export { RESOURCES };

export function findResource(name: string): Resource | undefined {
  return RESOURCES.find((r) => r.name === name || r.aliases?.includes(name));
}

/** --data '<json>' | --data @file | --file file(.json|.yaml), plus --name shortcut. */
/** REC-3: open a replace session, PUT the items in chunks of 1000, commit; abort on any failure. */
/** Items of --file: a JSON array, or one JSON object per line for .ndjson/.jsonl. */
function readItems(f: string): unknown[] {
  const t = readFileSync(f, "utf8");
  const items: unknown = /\.(ndjson|jsonl)$/.test(f)
    ? t
        .split("\n")
        .filter((l) => l.trim())
        .map((l) => JSON.parse(l))
    : JSON.parse(t);
  if (!Array.isArray(items) || items.length === 0)
    throw new CliError("--file must hold a non-empty JSON array or ndjson file", EXIT.USAGE);
  return items;
}

/** `catalog-items create|update --file items.ndjson`: upserts the file's items, 1000 a call. */
async function upsertFile(c: Client, f: string, catalog: string, kind?: string): Promise<unknown> {
  const items = readItems(f);
  let upserted = 0;
  for (let i = 0; i < items.length; i += 1000) {
    const r = (await c.mgmt("PUT", "catalogs/items", {
      body: { catalog, ...(kind ? { kind } : {}), mode: "upsert", items: items.slice(i, i + 1000) },
    })) as { upserted?: number };
    upserted += r?.upserted ?? 0;
  }
  return { catalog, upserted };
}

async function replaceCatalog(c: Client, a: Args, catalog: string): Promise<unknown> {
  const f = str(a, "--file");
  if (!f)
    throw usage("bivrotha catalog-items replace --catalog <name> --file items.json (a JSON array)");
  const items = readItems(f);
  const owner = str(a, "--owner");
  const { replaceId } = (await c.mgmt("POST", "catalogs/items/replace", {
    body: {
      catalog,
      ...(owner ? { owner } : {}),
      ...(has(a, "--takeover") ? { takeover: true } : {}),
    },
  })) as {
    replaceId: string;
  };
  try {
    let upserted = 0;
    for (let i = 0; i < items.length; i += 1000) {
      const r = (await c.mgmt("PUT", "catalogs/items", {
        body: { catalog, mode: "replace", replaceId, items: items.slice(i, i + 1000) },
      })) as { upserted?: number };
      upserted += r?.upserted ?? 0;
    }
    const done = (await c.mgmt("POST", "catalogs/items/replace/commit", {
      body: {
        catalog,
        replaceId,
        ...(has(a, "--force") ? { force: true } : {}),
        ...(has(a, "--purge-signals") ? { purgeSignals: true } : {}),
      },
    })) as {
      deleted?: number;
      purged?: unknown;
    };
    return {
      catalog,
      replaceId,
      upserted,
      deleted: done?.deleted ?? 0,
      ...(done?.purged ? { purged: done.purged } : {}),
    };
  } catch (e) {
    await c
      .mgmt("DELETE", "catalogs/items/replace", { query: { replaceId } })
      .catch(() => undefined);
    throw e;
  }
}

export function readBody(a: Args): Record<string, unknown> {
  const d = str(a, "--data");
  const f = str(a, "--file") ?? (d?.startsWith("@") ? d.slice(1) : undefined);
  let body: unknown = {};
  if (f) {
    const t = readFileSync(f, "utf8");
    body = /\.ya?ml$/.test(f) ? parseYaml(t) : JSON.parse(t);
  } else if (d) {
    try {
      body = JSON.parse(d);
    } catch {
      throw new CliError("--data must be JSON (or @file)", EXIT.USAGE);
    }
  }
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw new CliError("request body must be a JSON object", EXIT.USAGE);
  const name = str(a, "--name");
  return name ? { ...(body as Record<string, unknown>), name } : (body as Record<string, unknown>);
}

/** The body fields set by a resource's `--flag on|off` switches (`--test-mode on` -> testMode: true). */
export function onOffBody(a: Args, r: Resource): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const [flag, field] of Object.entries(r.onOffFlags ?? {})) {
    const v = str(a, flag);
    if (v === undefined) {
      if (has(a, flag)) throw usage(`${flag} on|off`);
      continue;
    }
    if (v !== "on" && v !== "off") throw usage(`${flag} on|off`);
    out[field] = v === "on";
  }
  return out;
}

/** Encode each segment, so composite ids like `<connector>/<sourceKey>` keep their slash. */
const idPath = (id: string) => id.split("/").map(encodeURIComponent).join("/");

const rowsOf = (j: unknown): Record<string, unknown>[] =>
  (Array.isArray(j) ? j : ((j as { items?: unknown[] })?.items ?? [])) as Record<string, unknown>[];

type Query = Record<string, string | number | undefined>;
const PAGE_KEYS = ["items", "rows", "members", "nodes"];

/** Every item of a keyset-paged management list: same query (and sort), plus nextCursor, until it is null. */
export async function* pages(c: Client, path: string, query: Query = {}): AsyncGenerator<unknown> {
  let cursor: string | undefined;
  do {
    const j = (await c.mgmt("GET", path, {
      query: cursor ? { ...query, cursor } : query,
      list: true,
    })) as Record<string, unknown> | unknown[] | null;
    const list = Array.isArray(j) ? j : (PAGE_KEYS.map((k) => j?.[k]).find(Array.isArray) ?? []);
    yield* list as unknown[];
    cursor = Array.isArray(j) ? undefined : ((j?.nextCursor as string | null) ?? undefined);
  } while (cursor);
}

/** Global list flags (docs/api/conventions.md "Lists"). */
export const listQuery = (a: Args): Query => ({
  sort: str(a, "--sort"),
  limit: str(a, "--limit"),
  cursor: str(a, "--cursor"),
  search: str(a, "--search"),
});

/**
 * `list --all`: json/yaml/csv stream each item as it arrives (NDJSON, `---` docs, CSV rows);
 * a table needs every row for its column widths, so it is returned whole.
 */
export async function listAll(
  c: Client,
  path: string,
  query: Query,
  a: Args,
  out?: (s: string) => void,
): Promise<unknown> {
  const mode = outputMode(a);
  const items: unknown[] = [];
  let n = 0;
  for await (const x of pages(c, path, query)) {
    if (mode === "table" || !out) items.push(x);
    else {
      const row = x && typeof x === "object" ? (x as Record<string, unknown>) : { value: x };
      out(streamLine(row, mode, n++ === 0));
    }
  }
  return mode === "table" || !out ? { items } : undefined;
}

/** Short forms of the verbs every resource takes: `bv audiences ls`, `bv keys rm <id>`. A verb the resource defines itself wins. */
export const VERB_ALIASES: Record<string, Verb> = {
  ls: "list",
  show: "get",
  rm: "delete",
  remove: "delete",
  new: "create",
  add: "create",
  edit: "update",
};

/** Run `<resource> <verb> [id]`. Returns the API's JSON. */
export async function runResource(
  c: Client,
  r: Resource,
  a: Args,
  out?: (s: string) => void,
): Promise<unknown> {
  const asked = a.pos[1] ?? "list";
  const own = (r.verbs as string[]).includes(asked) || !!r.actions?.[asked] || !!r.custom?.[asked];
  const verb = own ? asked : (VERB_ALIASES[asked] ?? asked);
  const fq: Record<string, string> = {};
  for (const [flag, param] of Object.entries(r.flagQuery ?? {})) {
    const v = str(a, flag);
    if (v !== undefined) fq[param] = v;
  }
  for (const [flag, param] of Object.entries(r.switchQuery ?? {}))
    if (has(a, flag)) fq[param] = "1";
  const pq = { ...(r.property && c.ctx.property ? { propertyId: c.ctx.property } : {}), ...fq };
  // Bulk routes take the item inside a list; their flag params belong in the body on writes.
  const wrap = (body: Record<string, unknown>) => (r.bulk ? { ...fq, [r.bulk]: [body] } : body);
  if (r.path === "catalogs/items" && verb === "replace")
    return replaceCatalog(c, a, fq.catalog ?? "default");
  const file = str(a, "--file");
  if (
    r.path === "catalogs/items" &&
    (verb === "create" || verb === "update") &&
    file &&
    /\.(ndjson|jsonl)$/.test(file)
  )
    return upsertFile(c, file, fq.catalog ?? "default", fq.kind);
  const custom = r.custom?.[verb];
  if (custom) return custom(c, a);
  const action = r.actions?.[verb];
  if (action) {
    const id = need(a, 2, `bivrotha ${r.name} ${verb} <id>`);
    const [m, sub] = action;
    const q: Record<string, string> = { ...pq };
    for (const [flag, param] of Object.entries(r.actionFlags?.[verb] ?? {})) {
      const v = str(a, flag);
      if (v !== undefined) q[param] = v;
    }
    if (r.actionBody?.includes(verb)) {
      const body: Record<string, unknown> = { orgId: c.ctx.org, ...readBody(a) };
      for (const [, field] of Object.entries(r.actionFlags?.[verb] ?? {}))
        if (field in q) {
          body[field] = q[field];
          delete q[field];
        }
      for (const [flag, field] of Object.entries(r.actionSwitches?.[verb] ?? {}))
        if (has(a, flag)) body[field] = true;
      return c.mgmt(m, [r.path, idPath(id), sub].filter(Boolean).join("/"), { query: q, body });
    }
    if (r.key === "path")
      return c.mgmt(m, [r.path, idPath(id), sub].filter(Boolean).join("/"), { query: q });
    return c.mgmt(m, [r.path, sub].filter(Boolean).join("/"), { query: { ...q, [r.key]: id } });
  }
  if (!(r.verbs as string[]).includes(verb)) {
    const all = [
      ...new Set([...r.verbs, ...Object.keys(r.actions ?? {}), ...Object.keys(r.custom ?? {})]),
    ].join(", ");
    const why = r.why?.[verb as Verb];
    throw usage(
      `bivrotha ${r.name} ${all.replace(/, /g, "|")} (no "${verb}" for ${r.name}${why ? `: ${why}` : ""})`,
    );
  }
  switch (verb as Verb) {
    case "list": {
      const q = { ...listQuery(a), ...pq };
      return has(a, "--all")
        ? listAll(c, r.path, q, a, out)
        : c.mgmt("GET", r.path, { query: q, list: true });
    }
    case "get": {
      if (r.singleton && !a.pos[2]) return c.mgmt("GET", r.path, { query: pq });
      const id = need(a, 2, `bivrotha ${r.name} get <id>`);
      if (r.singleton && r.key !== "path" && !r.getById)
        return c.mgmt("GET", r.path, { query: { ...pq, [r.key]: id } });
      if (r.getById) return c.mgmt("GET", `${r.path}/${idPath(id)}`, { query: pq });
      if (r.getQuery) return c.mgmt("GET", r.path, { query: { ...pq, [r.key]: id } });
      const hit = rowsOf(await c.mgmt("GET", r.path, { query: pq, list: true })).find((x) =>
        [x.id, x.name, x.key, x.eventName, x.slug, x[r.key]].includes(id),
      );
      if (!hit) throw new CliError(`${r.name} "${id}" not found`, EXIT.NOT_FOUND);
      return hit;
    }
    case "create":
      if (r.singleton && r.update === "PUT-collection")
        return runResource(c, r, { ...a, pos: [a.pos[0] ?? r.name, "update", ...a.pos.slice(2)] });
      return c.mgmt(r.create ?? "POST", r.path, {
        query: pq,
        body: wrap({
          ...(c.ctx.org && (r.orgBody || r.path === "properties") ? { orgId: c.ctx.org } : {}),
          ...readBody(a),
          ...r.flagBody?.(a),
        }),
      });
    case "update": {
      const body = {
        ...(r.orgBody && c.ctx.org ? { orgId: c.ctx.org } : {}),
        ...readBody(a),
        ...r.flagBody?.(a),
        ...onOffBody(a, r),
      };
      if (r.update === "PUT-collection") {
        const id = a.pos[2];
        return c.mgmt("PUT", r.path, {
          query: pq,
          body: wrap(id ? { [r.key === "event" ? "eventName" : r.key]: id, ...body } : body),
        });
      }
      const id = need(a, 2, `bivrotha ${r.name} update <id> --data '{...}'`);
      if (r.key !== "path" && !r.getById)
        return c.mgmt(r.update ?? "PUT", r.path, { query: { ...pq, [r.key]: id }, body });
      return c.mgmt(r.update ?? "PUT", `${r.path}/${idPath(id)}`, { query: pq, body });
    }
    case "delete": {
      if (r.singleton && !r.deleteAs)
        return c.mgmt("DELETE", r.path, {
          query: a.pos[2] && r.key !== "path" ? { ...pq, [r.key]: a.pos[2] } : pq,
        });
      const id =
        r.singleton && r.key === "path" ? "" : need(a, 2, `bivrotha ${r.name} delete <id>`);
      if (r.deleteAs) {
        const d = r.deleteAs(id || (c.ctx.property ?? ""), c.ctx.org);
        return c.mgmt("PUT", r.path, { query: { ...pq, ...d.query }, body: d.body });
      }
      if (r.key === "path") return c.mgmt("DELETE", `${r.path}/${idPath(id)}`, { query: pq });
      if (r.bulk) return c.mgmt("DELETE", r.path, { body: { ...fq, ids: [id] } });
      return c.mgmt("DELETE", r.path, { query: { ...pq, [r.key]: id } });
    }
  }
}
