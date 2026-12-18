import { readFileSync } from "node:fs";
import { parseYaml } from "./apply/yaml.ts";
import { type Args, CliError, EXIT, need, str, usage } from "./args.ts";
import type { Client } from "./http.ts";

export type Verb = "list" | "get" | "create" | "update" | "delete";

/**
 * One row per management resource (CLI-4). `key` is how a single item is addressed:
 * "path" -> /{path}/{id}; any other string -> /{path}?{key}={id} (collection-style routes).
 * Verbs without a route are left out, and `get` falls back to list + filter when there is no item route.
 */
export interface Resource {
  name: string;
  aliases?: string[];
  path: string;
  verbs: Verb[];
  key: string;
  /** Item route exists for GET. */
  getById?: boolean;
  update?: "PUT" | "PATCH" | "PUT-collection";
  /** Send ?propertyId= from --property / --env. */
  property?: boolean;
  /** Extra verbs: name -> [method, subpath] relative to the item. */
  actions?: Record<string, [string, string]>;
  /** Per action: --flag -> query parameter it is sent as (body field for `actionBody`). */
  actionFlags?: Record<string, Record<string, string>>;
  /** Bodies of create/update carry the context org as orgId. */
  orgBody?: boolean;
  /** Actions that send a JSON body: orgId plus --data/--file plus their actionFlags. */
  actionBody?: string[];
  note?: string;
}

export const RESOURCES: Resource[] = [
  {
    name: "orgs",
    aliases: ["org"],
    path: "orgs",
    verbs: ["list", "get", "create", "update"],
    key: "path",
    getById: true,
    update: "PATCH",
  },
  {
    name: "properties",
    aliases: ["property", "props"],
    path: "properties",
    verbs: ["list", "get", "create", "update", "delete"],
    key: "path",
    getById: true,
    update: "PUT",
    actions: { verify: ["POST", "verify"] },
  },
  {
    name: "keys",
    aliases: ["key"],
    path: "keys",
    verbs: ["list", "get", "create", "update", "delete"],
    key: "path",
    getById: true,
    update: "PATCH",
    property: true,
    actions: { rotate: ["POST", "rotate"], revoke: ["DELETE", ""] },
    actionFlags: { rotate: { "--overlap-hours": "overlapHours" } },
    note:
      "delete and revoke are the same call; rotate --overlap-hours <n> keeps the old key valid " +
      "for n hours (overlapHours, default 24, 0 = revoke now)",
  },
  {
    name: "tokens",
    aliases: ["token"],
    path: "tokens",
    verbs: ["list", "get", "create", "delete"],
    key: "path",
    getById: true,
    actions: { revoke: ["DELETE", ""] },
  },
  {
    name: "sources",
    aliases: ["source"],
    path: "sources",
    verbs: ["list", "get", "create", "update", "delete"],
    key: "path",
    update: "PUT",
  },
  {
    name: "schemas",
    aliases: ["schema"],
    path: "schemas",
    verbs: ["list", "get", "create", "update", "delete"],
    key: "event",
    update: "PUT-collection",
  },
  {
    name: "audiences",
    aliases: ["audience"],
    path: "audiences",
    verbs: ["list", "get", "create", "update", "delete"],
    key: "path",
    getById: true,
    update: "PUT",
  },
  {
    name: "flags",
    aliases: ["flag", "experiments"],
    path: "flags",
    verbs: ["list", "get", "create", "update", "delete"],
    key: "key",
    update: "PUT-collection",
    property: true,
  },
  {
    name: "journeys",
    aliases: ["journey"],
    path: "journeys",
    verbs: ["list", "get", "create"],
    key: "path",
    getById: true,
    actions: {
      run: ["POST", ""],
      publish: ["POST", "publish"],
      status: ["POST", "status"],
      stats: ["GET", "stats"],
    },
    actionBody: ["run", "publish", "status"],
    actionFlags: { status: { "--status": "status" } },
    note:
      "publish <id> --data '{\"definition\":{...}}' ships the next version; " +
      "status <id> --status draft|live|paused",
  },
  {
    name: "predictions",
    aliases: ["prediction"],
    path: "predictions",
    verbs: ["list", "get", "create", "update", "delete"],
    key: "name",
    getById: true,
    update: "PUT",
  },
  {
    name: "destinations",
    aliases: ["destination", "dest"],
    path: "destinations",
    verbs: ["list", "get", "create", "update", "delete"],
    key: "path",
    getById: true,
    update: "PUT",
    actions: { test: ["POST", "test"] },
  },
  {
    name: "connectors",
    aliases: ["connector"],
    path: "connectors",
    verbs: ["list", "get", "create", "delete"],
    key: "path",
    note: "address one connection as <connector>/<sourceKey>",
  },
  {
    name: "transformations",
    aliases: ["transformation", "tx"],
    path: "transformations",
    verbs: ["list", "get", "create", "update", "delete"],
    key: "path",
    update: "PUT",
  },
  {
    name: "models",
    aliases: ["warehouse", "warehouse-models", "model"],
    path: "warehouse/models",
    verbs: ["list", "get", "create", "update", "delete"],
    key: "path",
    getById: true,
    update: "PUT",
    actions: { run: ["POST", "run"] },
  },
  {
    name: "warehouse-connections",
    aliases: ["warehouse-connection", "wh-connections"],
    path: "warehouse/connections",
    verbs: ["list", "get", "create", "update", "delete"],
    key: "path",
    getById: true,
    update: "PUT",
    note: "update replaces the secrets only; secret values are never listed back",
  },
  {
    name: "preference-definitions",
    aliases: ["preferences", "prefs"],
    path: "preferences/definitions",
    verbs: ["list", "update", "delete"],
    key: "key",
    update: "PUT-collection",
    note: "update <key> --data '{\"type\":...}' upserts; list shows standard and custom keys",
  },
  {
    name: "catalog",
    path: "audiences/catalog",
    verbs: ["list", "get", "update"],
    key: "id",
    update: "PUT-collection",
  },
  {
    name: "rules",
    aliases: ["identity-rules", "identity"],
    path: "identity/rules",
    verbs: ["list", "get", "create"],
    key: "id",
  },
  {
    name: "users",
    aliases: ["user", "members"],
    path: "users",
    verbs: ["list", "get", "create", "update", "delete"],
    key: "path",
    getById: true,
    update: "PATCH",
    orgBody: true,
    note:
      "update <userId> --data '{\"role\":\"admin\"}' changes the role; " +
      "delete removes the member",
  },
  {
    name: "consent-settings",
    aliases: ["consent-config"],
    path: "consent/settings",
    verbs: ["list", "update"],
    key: "path",
    update: "PUT-collection",
    note: "list shows the org's consent settings; update --data '{...}' replaces them",
  },
  {
    name: "member-policy",
    aliases: ["member-policies"],
    path: "consent/member-policy",
    verbs: ["list", "update"],
    key: "path",
    update: "PUT-collection",
    note:
      "list shows the purposes the org may process at all; " +
      "update --data '{\"allowedPurposes\":[\"analytics\"]}' replaces them",
  },
  {
    name: "preference-centre",
    aliases: ["preference-center"],
    path: "consent/preference-centre",
    verbs: ["list", "update"],
    key: "path",
    update: "PUT-collection",
    note:
      "branding of the hosted preference centre; " +
      "update --data '{\"accent\":\"#4f46e5\",\"frameAncestors\":[\"https://shop.example\"]}'",
  },
  {
    name: "billing",
    path: "billing",
    verbs: ["list"],
    key: "path",
    note: "plan, usage against quota and the month-end forecast",
  },
  {
    name: "invoices",
    aliases: ["invoice"],
    path: "billing/invoices",
    verbs: ["list"],
    key: "path",
  },
];

export function findResource(name: string): Resource | undefined {
  return RESOURCES.find((r) => r.name === name || r.aliases?.includes(name));
}

/** --data '<json>' | --data @file | --file file(.json|.yaml), plus --name shortcut. */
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

/** Encode each segment, so composite ids like `<connector>/<sourceKey>` keep their slash. */
const idPath = (id: string) => id.split("/").map(encodeURIComponent).join("/");

const rowsOf = (j: unknown): Record<string, unknown>[] =>
  (Array.isArray(j) ? j : ((j as { items?: unknown[] })?.items ?? [])) as Record<string, unknown>[];

/** Run `<resource> <verb> [id]`. Returns the API's JSON. */
export async function runResource(c: Client, r: Resource, a: Args): Promise<unknown> {
  const verb = a.pos[1] ?? "list";
  const pq = r.property && c.ctx.property ? { propertyId: c.ctx.property } : {};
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
      return c.mgmt(m, [r.path, idPath(id), sub].filter(Boolean).join("/"), { query: q, body });
    }
    if (r.key === "path")
      return c.mgmt(m, [r.path, idPath(id), sub].filter(Boolean).join("/"), { query: q });
    return c.mgmt(m, r.path, { query: { ...q, [r.key]: id } });
  }
  if (!(r.verbs as string[]).includes(verb)) {
    const all = [...r.verbs, ...Object.keys(r.actions ?? {})].join(", ");
    throw usage(`bivrotha ${r.name} ${all.replace(/, /g, "|")} (no "${verb}" for ${r.name})`);
  }
  switch (verb as Verb) {
    case "list":
      return c.mgmt("GET", r.path, { query: pq });
    case "get": {
      const id = need(a, 2, `bivrotha ${r.name} get <id>`);
      if (r.getById) return c.mgmt("GET", `${r.path}/${idPath(id)}`, { query: pq });
      const hit = rowsOf(await c.mgmt("GET", r.path, { query: pq })).find((x) =>
        [x.id, x.name, x.key, x.eventName, x.slug].includes(id),
      );
      if (!hit) throw new CliError(`${r.name} "${id}" not found`, EXIT.NOT_FOUND);
      return hit;
    }
    case "create":
      return c.mgmt("POST", r.path, {
        query: pq,
        body: {
          ...(c.ctx.org && (r.orgBody || r.path === "properties") ? { orgId: c.ctx.org } : {}),
          ...readBody(a),
        },
      });
    case "update": {
      const body = { ...(r.orgBody && c.ctx.org ? { orgId: c.ctx.org } : {}), ...readBody(a) };
      if (r.update === "PUT-collection") {
        const id = a.pos[2];
        return c.mgmt("PUT", r.path, {
          query: pq,
          body: id ? { [r.key === "event" ? "eventName" : r.key]: id, ...body } : body,
        });
      }
      const id = need(a, 2, `bivrotha ${r.name} update <id> --data '{...}'`);
      return c.mgmt(r.update ?? "PUT", `${r.path}/${idPath(id)}`, { query: pq, body });
    }
    case "delete": {
      const id = need(a, 2, `bivrotha ${r.name} delete <id>`);
      if (r.key === "path")
        return c.mgmt("DELETE", `${r.path}/${idPath(id)}`, { query: pq });
      return c.mgmt("DELETE", r.path, { query: { ...pq, [r.key]: id } });
    }
  }
}
