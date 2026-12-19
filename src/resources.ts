import { readFileSync } from "node:fs";
import { parseYaml } from "./apply/yaml.ts";
import { type Args, CliError, EXIT, has, need, str, usage } from "./args.ts";
import type { Client } from "./http.ts";
import { outputMode, streamLine } from "./output.ts";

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
  /** One object per org/property: `get` reads it (same as list) and `create` writes it (same as update). */
  singleton?: boolean;
  /** `delete <id>` on a resource with no DELETE route: the PUT that restores the defaults. */
  deleteAs?: (
    id: string,
    org?: string,
  ) => { query?: Record<string, string>; body: Record<string, unknown> };
  /** Why each verb that is left out does not apply; shown in help and in the "no verb" error. */
  why?: Partial<Record<Verb, string>>;
  note?: string;
}

const READ_ONLY_BILLING: Resource["why"] = {
  create: "billing data is computed from metered usage, not written by hand",
  update:
    "billing data is computed from metered usage; change the plan with `bivrotha billing-identity`",
  delete: "billing records are kept for accounting",
};

export const RESOURCES: Resource[] = [
  {
    name: "orgs",
    aliases: ["org"],
    path: "orgs",
    verbs: ["list", "get", "create", "update", "delete"],
    key: "path",
    getById: true,
    update: "PATCH",
    note: "delete only removes an org with no properties left (409 org_not_empty otherwise)",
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
    verbs: ["list", "get", "create", "update", "delete"],
    key: "path",
    getById: true,
    update: "PATCH",
    note: 'update <id> --data \'{"name":"ci"}\' renames; scopes and read-only are fixed (create a new token)',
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
    verbs: ["list", "get", "create", "update", "delete"],
    key: "path",
    getById: true,
    update: "PATCH",
    orgBody: true,
    actions: {
      run: ["POST", ""],
      publish: ["POST", "publish"],
      status: ["POST", "status"],
      stats: ["GET", "stats"],
    },
    actionBody: ["run", "publish", "status"],
    actionFlags: { status: { "--status": "status" } },
    note:
      'update <id> --data \'{"definition":{..}}\' publishes a version, \'{"status":"paused"}\' sets status; ' +
      "delete needs the journey paused first; " +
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
    verbs: ["list", "get", "create", "update", "delete"],
    key: "path",
    update: "PATCH",
    note:
      "address one connection as <connector>/<sourceKey>; update changes purposes/mapping, " +
      "create it again to rotate secrets",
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
    verbs: ["list", "get", "create", "update", "delete"],
    key: "key",
    create: "PUT",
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
    verbs: ["list", "get", "create", "update"],
    key: "id",
    create: "PUT",
    update: "PUT-collection",
    bulk: "items",
    why: {
      delete: "catalog items are upserted only: update the item with an empty taxonomy to clear it",
    },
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
      '(--data \'{"id":..,"title":..}\'); list pages with --cursor; ' +
      "replace --file items.json swaps the whole catalog (replace session: nothing is deleted until commit)",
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
    verbs: ["list", "get", "create", "update", "delete"],
    key: "id",
    update: "PUT",
    actions: { run: ["POST", "run"] },
    note:
      'create --data \'{"catalog":..,"url":"https://..","format":"csv"}\'; run <id> pulls now; ' +
      "update <id> replaces the feed (new id and hookToken)",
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
    verbs: ["list", "get", "create", "update", "delete"],
    key: "propertyId",
    update: "PUT-collection",
    property: true,
    singleton: true,
    deleteAs: (id) => ({ query: { propertyId: id }, body: {} }),
    note:
      "list/get show the property's SDK remote config; create/update --data '{...}' replace it; " +
      "delete <propertyId> restores the defaults",
  },
  {
    name: "event-policy",
    path: "events/policy",
    verbs: ["list", "get", "create", "update", "delete"],
    key: "propertyId",
    update: "PUT-collection",
    property: true,
    singleton: true,
    deleteAs: (id) => ({ query: { propertyId: id }, body: {} }),
    note:
      "list/get show the property's event policy; create/update --data '{...}' replace it; " +
      "delete <propertyId> restores the defaults (warn, flag, no rules)",
  },
  {
    name: "schema-settings",
    path: "schemas/settings",
    verbs: ["list", "get", "create", "update", "delete"],
    key: "eventName",
    create: "PUT",
    deleteAs: (id) => ({ body: { eventName: id, compatibility: "major", sensitive: {} } }),
    update: "PUT-collection",
    note:
      'update <event> --data \'{"compatibility":"minor"}\' sets an event\'s schema settings; ' +
      "delete <event> restores the defaults",
  },
  {
    name: "handoff",
    path: "handoff",
    verbs: ["list", "get", "create", "update", "delete"],
    create: "PUT",
    deleteAs: (id, org) => ({ body: { orgId: org, propertyId: id, enabled: false } }),
    key: "propertyId",
    update: "PUT-collection",
    orgBody: true,
    note:
      "update <propertyId> --data '{\"enabled\":true}' turns the Network-ID handoff on or off; " +
      "delete <propertyId> turns it off",
  },
  {
    name: "rules",
    aliases: ["identity-rules", "identity"],
    path: "identity/rules",
    verbs: ["list", "get", "create", "update", "delete"],
    key: "id",
    getById: true,
    update: "PUT-collection",
    singleton: true,
    note:
      "get <version> reads one version; create/update save a new version; " +
      "delete saves the default rules as a new version (history is kept)",
  },
  {
    name: "invitations",
    aliases: ["invitation", "invites", "invite"],
    path: "invitations",
    verbs: ["list", "get", "create", "delete"],
    key: "path",
    orgBody: true,
    why: { update: "an invitation is fixed once sent: delete it and invite again" },
    note: 'create --data \'{"email":..,"role":"viewer"}\' invites; delete <id> withdraws it',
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
      "delete removes the member; create adds an existing user, invitations create invites by email",
  },
  {
    name: "consent-settings",
    aliases: ["consent-config"],
    path: "consent/settings",
    verbs: ["list", "get", "create", "update", "delete"],
    key: "propertyId",
    update: "PUT-collection",
    orgBody: true,
    singleton: true,
    deleteAs: (id, org) => ({ body: { orgId: org, propertyId: id, regions: [] } }),
    note:
      "list/get show the consent settings; create/update --data '{...}' replace them " +
      '(\'{"cmp":"<catalog id>"}\' picks the org\'s consent platform, null = default); ' +
      "delete <propertyId> clears the property's overrides so the org-wide rows apply",
  },
  {
    name: "consent-purposes",
    aliases: ["purposes"],
    path: "consent/purposes",
    verbs: ["list", "get"],
    key: "path",
    singleton: true,
    why: {
      create: "the purpose vocabulary is fixed by the platform (one list for API, engine and edge)",
      update: "the purpose vocabulary is fixed by the platform",
      delete: "the purpose vocabulary is fixed by the platform",
    },
    note: "the purpose vocabulary, aliases and sensitive categories",
  },
  {
    name: "consent-subject",
    aliases: ["consent-receipts"],
    path: "consent/subject",
    verbs: ["list", "get"],
    key: "subject",
    getQuery: true,
    why: {
      create:
        "receipts are written when the subject consents (edge or preference centre), never by hand",
      update: "receipts are immutable evidence; a new choice writes a new receipt",
      delete: "receipts are immutable evidence; erase the subject through a rights request instead",
    },
    note: "get <subject> (or list --subject <s>): granted purposes and every receipt, revoked ones included",
    flagQuery: { "--subject": "subject" },
  },
  {
    name: "member-policy",
    aliases: ["member-policies"],
    path: "consent/member-policy",
    verbs: ["list", "get", "create", "update"],
    key: "path",
    update: "PUT-collection",
    singleton: true,
    why: {
      delete:
        "every org has exactly one member policy, and an empty one drops every event: " +
        "update allowedPurposes instead",
    },
    note:
      "list shows the purposes the org may process at all; " +
      'update --data \'{"allowedPurposes":["analytics"]}\' replaces them',
  },
  {
    name: "preference-centre",
    aliases: ["preference-center"],
    path: "consent/preference-centre",
    verbs: ["list", "get", "create", "update", "delete"],
    key: "path",
    update: "PUT-collection",
    orgBody: true,
    singleton: true,
    deleteAs: (_id, org) => ({
      body: {
        orgId: org,
        title: null,
        logoUrl: null,
        accent: null,
        background: null,
        text: null,
        theme: "auto",
        frameAncestors: [],
      },
    }),
    note:
      "branding of the hosted preference centre; " +
      'update --data \'{"accent":"#4f46e5","frameAncestors":["https://shop.example"]}\'',
  },
  {
    name: "billing",
    path: "billing",
    verbs: ["list", "get"],
    key: "path",
    singleton: true,
    why: READ_ONLY_BILLING,
    note: "plan, usage against quota and the month-end forecast",
  },
  {
    name: "aspects",
    aliases: ["aspect"],
    path: "aspects",
    verbs: ["list", "get"],
    why: {
      create: "aspects are the standard map; send custom fields through schemas",
      update: "override a standard aspect with `aspects override <key> --data …`",
      delete:
        "disable a standard aspect with `aspects override <key> --data '{\"disabled\":true}'`",
    },
    key: "path",
    getById: true,
    flagQuery: {
      "--search": "search",
      "--domain": "domain",
      "--sensitivity": "sensitivity",
      "--depth": "depth",
    },
    actions: { override: ["PUT", "override"], "clear-override": ["DELETE", "override"] },
    actionBody: ["override"],
    note:
      "list [--search age] [--domain demographics,parenting]; get <domain.name> [--depth 2] shows relations; " +
      'override <key> --data \'{"disabled":true}\' or \'{"label":…,"purposes":[…],"explicitConsent":true}\'; ' +
      "clear-override <key>",
  },
  {
    name: "labels",
    aliases: ["label"],
    path: "labels",
    verbs: ["list", "get", "update"],
    why: {
      create: "labels live on resources that already exist; set them with update",
      delete:
        "clear labels with update --data '{\"labels\":{}}'; delete the resource itself with its own command",
    },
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
    verbs: ["list", "get", "create", "update", "delete"],
    key: "path",
    update: "PUT-collection",
    singleton: true,
    note:
      "list shows the org this one pays through and its billing group; " +
      'update --data \'{"billingOrgId":"…","platform":null,"externalRef":null}\' links it; ' +
      "delete unlinks it (the org pays for itself); a platform with an inbound connector gets its " +
      'source created and its signing secret returned once in "connected" (autoConnect:false skips)',
  },
  {
    name: "invoices",
    aliases: ["invoice"],
    path: "billing/invoices",
    verbs: ["list", "get"],
    key: "id",
    why: READ_ONLY_BILLING,
  },
];

export function findResource(name: string): Resource | undefined {
  return RESOURCES.find((r) => r.name === name || r.aliases?.includes(name));
}

/** --data '<json>' | --data @file | --file file(.json|.yaml), plus --name shortcut. */
/** REC-3: open a replace session, PUT the items in chunks of 1000, commit; abort on any failure. */
async function replaceCatalog(c: Client, a: Args, catalog: string): Promise<unknown> {
  const f = str(a, "--file");
  if (!f)
    throw usage("bivrotha catalog-items replace --catalog <name> --file items.json (a JSON array)");
  const items = JSON.parse(readFileSync(f, "utf8")) as unknown;
  if (!Array.isArray(items) || items.length === 0)
    throw new CliError("--file must hold a non-empty JSON array", EXIT.USAGE);
  const { replaceId } = (await c.mgmt("POST", "catalogs/items/replace", { body: { catalog } })) as {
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
      body: { catalog, replaceId },
    })) as {
      deleted?: number;
    };
    return { catalog, replaceId, upserted, deleted: done?.deleted ?? 0 };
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
    const j = (await c.mgmt("GET", path, { query: cursor ? { ...query, cursor } : query })) as
      | Record<string, unknown>
      | unknown[]
      | null;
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

/** Run `<resource> <verb> [id]`. Returns the API's JSON. */
export async function runResource(
  c: Client,
  r: Resource,
  a: Args,
  out?: (s: string) => void,
): Promise<unknown> {
  const verb = a.pos[1] ?? "list";
  const fq: Record<string, string> = {};
  for (const [flag, param] of Object.entries(r.flagQuery ?? {})) {
    const v = str(a, flag);
    if (v !== undefined) fq[param] = v;
  }
  const pq = { ...(r.property && c.ctx.property ? { propertyId: c.ctx.property } : {}), ...fq };
  // Bulk routes take the item inside a list; their flag params belong in the body on writes.
  const wrap = (body: Record<string, unknown>) => (r.bulk ? { ...fq, [r.bulk]: [body] } : body);
  if (r.path === "catalogs/items" && verb === "replace")
    return replaceCatalog(c, a, fq.catalog ?? "default");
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
    const why = r.why?.[verb as Verb];
    throw usage(
      `bivrotha ${r.name} ${all.replace(/, /g, "|")} (no "${verb}" for ${r.name}${why ? `: ${why}` : ""})`,
    );
  }
  switch (verb as Verb) {
    case "list": {
      const q = { ...listQuery(a), ...pq };
      return has(a, "--all") ? listAll(c, r.path, q, a, out) : c.mgmt("GET", r.path, { query: q });
    }
    case "get": {
      if (r.singleton && !a.pos[2]) return c.mgmt("GET", r.path, { query: pq });
      const id = need(a, 2, `bivrotha ${r.name} get <id>`);
      if (r.singleton && r.key !== "path" && !r.getById)
        return c.mgmt("GET", r.path, { query: { ...pq, [r.key]: id } });
      if (r.getById) return c.mgmt("GET", `${r.path}/${idPath(id)}`, { query: pq });
      if (r.getQuery) return c.mgmt("GET", r.path, { query: { ...pq, [r.key]: id } });
      const hit = rowsOf(await c.mgmt("GET", r.path, { query: pq })).find((x) =>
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
