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
  /** `get <id>` sends ?{key}=<id> to the collection route (no item route, no list filter). */
  getQuery?: boolean;
  /** `create` method when the collection upserts with PUT instead of POST. */
  create?: "PUT";
  /** --flag -> query parameter sent on every verb (and into the body of bulk writes). */
  flagQuery?: Record<string, string>;
  /** Bulk route: writes send {...flagQuery, [bulk]: [body]}, delete sends {..., ids: [id]}. */
  bulk?: string;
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
    aliases: ["flag"],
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
    name: "experiments",
    aliases: ["experiment"],
    path: "experiments",
    verbs: ["list", "get", "create", "update", "delete"],
    key: "path",
    getById: true,
    update: "PATCH",
    property: true,
    actions: {
      start: ["POST", "start"],
      stop: ["POST", "stop"],
      results: ["GET", "results"],
    },
    actionBody: ["stop"],
    actionFlags: { stop: { "--ship": "ship" } },
    note:
      'create --data \'{"propertyId":..,"flagKey":..,"name":..,"primaryMetric":..}\'; ' +
      "design fields change only while draft",
  },
  {
    name: "audience-catalog",
    aliases: ["audiences-catalog"],
    path: "audiences/catalog",
    verbs: ["list", "get", "update"],
    key: "id",
    update: "PUT-collection",
    note: "the audience template catalog (was `catalog`, which now means recommendation catalogs)",
  },
  {
    name: "catalogs",
    aliases: ["catalog", "recommendation-catalogs"],
    path: "catalogs",
    verbs: ["list", "get", "create", "update", "delete"],
    key: "name",
    create: "PUT",
    update: "PUT-collection",
    note: "recommendation catalogs (config kind `catalog`); create/update upsert by name",
  },
  {
    name: "catalog-items",
    aliases: ["items"],
    path: "catalogs/items",
    verbs: ["list", "get", "create", "update", "delete"],
    key: "id",
    getQuery: true,
    create: "PUT",
    update: "PUT-collection",
    flagQuery: { "--catalog": "catalog", "--cursor": "cursor", "--limit": "limit" },
    bulk: "items",
    note:
      "--catalog <name> (default `default`); create/update upsert one item " +
      '(--data \'{"id":..,"title":..}\'); list pages with --cursor',
  },
  {
    name: "recommendation-slots",
    aliases: ["slots", "catalog-slots", "slot"],
    path: "catalogs/slots",
    verbs: ["list", "get", "create", "update", "delete"],
    key: "name",
    create: "PUT",
    update: "PUT-collection",
    note: 'create/update upsert by name: --data \'{"catalog":..,"strategy":"for_you"}\'',
  },
  {
    name: "catalog-feeds",
    aliases: ["feeds", "feed"],
    path: "catalogs/feeds",
    verbs: ["list", "get", "create", "delete"],
    key: "id",
    actions: { run: ["POST", "run"] },
    note:
      'create --data \'{"catalog":..,"url":"https://..","format":"csv"}\'; ' + "run <id> pulls now",
  },
  {
    name: "computed-traits",
    aliases: ["computed-trait", "traits"],
    path: "computed-traits",
    verbs: ["list", "get", "create", "update", "delete"],
    key: "name",
    create: "PUT",
    update: "PUT-collection",
    note:
      "create/update upsert by name: " + '--data \'{"event":..,"agg":"count","windowDays":30}\'',
  },
  {
    name: "warehouse-exports",
    aliases: ["warehouse-export", "exports"],
    path: "warehouse/exports",
    verbs: ["list", "get", "create", "update", "delete"],
    key: "path",
    getById: true,
    update: "PATCH",
    note: "update only changes `active`; any design change needs delete + create",
  },
  {
    name: "sdk-config",
    aliases: ["sdkconfig"],
    path: "sdk-config",
    verbs: ["list", "update"],
    key: "propertyId",
    update: "PUT-collection",
    property: true,
    note: "list shows the property's SDK remote config; update --data '{...}' replaces it",
  },
  {
    name: "event-policy",
    path: "events/policy",
    verbs: ["list", "update"],
    key: "propertyId",
    update: "PUT-collection",
    property: true,
    note: "list shows the property's event policy; update --data '{...}' replaces it",
  },
  {
    name: "schema-settings",
    path: "schemas/settings",
    verbs: ["list", "update"],
    key: "eventName",
    update: "PUT-collection",
    note: 'update <event> --data \'{"compatibility":"minor"}\' sets an event\'s schema settings',
  },
  {
    name: "handoff",
    path: "handoff",
    verbs: ["list", "get", "update"],
    key: "propertyId",
    update: "PUT-collection",
    orgBody: true,
    note: "update <propertyId> --data '{\"enabled\":true}' turns the Network-ID handoff on or off",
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
      'update <userId> --data \'{"role":"admin"}\' changes the role; ' +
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
    name: "consent-purposes",
    aliases: ["purposes"],
    path: "consent/purposes",
    verbs: ["list"],
    key: "path",
    note: "the purpose vocabulary, aliases and sensitive categories",
  },
  {
    name: "consent-subject",
    aliases: ["consent-receipts"],
    path: "consent/subject",
    verbs: ["get"],
    key: "subject",
    getQuery: true,
    note: "get <subject>: granted purposes and every receipt, revoked ones included",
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
      'update --data \'{"allowedPurposes":["analytics"]}\' replaces them',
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
      'update --data \'{"accent":"#4f46e5","frameAncestors":["https://shop.example"]}\'',
  },
  {
    name: "billing",
    path: "billing",
    verbs: ["list"],
    key: "path",
    note: "plan, usage against quota and the month-end forecast",
  },
  {
    name: "labels",
    aliases: ["label"],
    path: "labels",
    verbs: ["list", "get", "update"],
    key: "path",
    getById: true,
    update: "PATCH",
    flagQuery: { selector: "selector", kind: "kind" },
    note:
      "list --selector team=growth[,!legacy] [--kind flags,journeys]; get/update <kind>/<id> " +
      '(flags: flags/<propertyId>/<key>); update --data \'{"name":…,"description":…,"labels":{…}}\'',
  },
  {
    name: "billing-identity",
    path: "billing/identity",
    verbs: ["list", "update"],
    key: "path",
    update: "PUT-collection",
    note:
      "list shows the org this one pays through and its billing group; " +
      'update --data \'{"billingOrgId":"…","platform":null,"externalRef":null}\' links it',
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
  const fq: Record<string, string> = {};
  for (const [flag, param] of Object.entries(r.flagQuery ?? {})) {
    const v = str(a, flag);
    if (v !== undefined) fq[param] = v;
  }
  const pq = { ...(r.property && c.ctx.property ? { propertyId: c.ctx.property } : {}), ...fq };
  // Bulk routes take the item inside a list; their flag params belong in the body on writes.
  const wrap = (body: Record<string, unknown>) => (r.bulk ? { ...fq, [r.bulk]: [body] } : body);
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
    return c.mgmt(m, [r.path, sub].filter(Boolean).join("/"), { query: { ...q, [r.key]: id } });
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
      if (r.getQuery) return c.mgmt("GET", r.path, { query: { ...pq, [r.key]: id } });
      const hit = rowsOf(await c.mgmt("GET", r.path, { query: pq })).find((x) =>
        [x.id, x.name, x.key, x.eventName, x.slug, x[r.key]].includes(id),
      );
      if (!hit) throw new CliError(`${r.name} "${id}" not found`, EXIT.NOT_FOUND);
      return hit;
    }
    case "create":
      return c.mgmt(r.create ?? "POST", r.path, {
        query: pq,
        body: wrap({
          ...(c.ctx.org && (r.orgBody || r.path === "properties") ? { orgId: c.ctx.org } : {}),
          ...readBody(a),
        }),
      });
    case "update": {
      const body = { ...(r.orgBody && c.ctx.org ? { orgId: c.ctx.org } : {}), ...readBody(a) };
      if (r.update === "PUT-collection") {
        const id = a.pos[2];
        return c.mgmt("PUT", r.path, {
          query: pq,
          body: wrap(id ? { [r.key === "event" ? "eventName" : r.key]: id, ...body } : body),
        });
      }
      const id = need(a, 2, `bivrotha ${r.name} update <id> --data '{...}'`);
      return c.mgmt(r.update ?? "PUT", `${r.path}/${idPath(id)}`, { query: pq, body });
    }
    case "delete": {
      const id = need(a, 2, `bivrotha ${r.name} delete <id>`);
      if (r.key === "path") return c.mgmt("DELETE", `${r.path}/${idPath(id)}`, { query: pq });
      if (r.bulk) return c.mgmt("DELETE", r.path, { body: { ...fq, ids: [id] } });
      return c.mgmt("DELETE", r.path, { query: { ...pq, [r.key]: id } });
    }
  }
}
