import { createHash } from "node:crypto";

/**
 * One adapter per resource kind of the config file (CFG-1): how to list it, what identifies an item,
 * how to write it. The management API is not uniform (PUT-upserts, per-property collections, singletons,
 * replace-only resources), so the differences live here and plan/apply stay generic.
 */

export type Item = Record<string, unknown> & { name: string };

/** Sends one management API call; path is relative to /api/v1/ and may carry its own query. */
export type Call = (
  method: string,
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
) => Promise<unknown>;

export interface Ctx {
  call: Call;
  org?: string | undefined;
  /** property name -> id, refreshed after properties are created */
  props: Map<string, string>;
  /** Sent as x-confirm-environment on flag writes (the API requires `prod` for prod properties). */
  confirmEnv?: string | undefined;
}

export interface Adapter {
  /** Identity within the kind (desired after ref resolution, and live). */
  key(i: Item): string;
  /** Display name when the YAML item has no `name` (keyed by property, email...). */
  label?(raw: Record<string, unknown>): string;
  /** Throws on a YAML item this kind cannot take (runs before the name is resolved). */
  check?(raw: Record<string, unknown>): void;
  /** A single map in the YAML instead of a list. */
  singleton?: boolean;
  /** Items reference a property by `property: <name|uuid>` or `propertyId`. */
  property?: boolean;
  list(ctx: Ctx, desired: Item[]): Promise<Item[]>;
  create(ctx: Ctx, d: Item): Promise<void>;
  update(ctx: Ctx, d: Item, live: Item): Promise<void>;
  /** Absent: the API has no delete, so --prune leaves these alone. */
  remove?(ctx: Ctx, live: Item): Promise<void>;
  /** Only these fields are compared (the API stores no others). Default: every field in the YAML. */
  compare?: string[];
  /** Desired fields never compared (write-only secrets). */
  writeOnly?: string[];
  /** Desired value in the live representation (destinations list config values as sha256 digests). */
  view?(d: Item): Item;
  /** Writes need the endpoint another workstream ships; a 404 on list says so instead of failing obscurely. */
  pending?: string;
}

const enc = encodeURIComponent;
const sha = (v: unknown) => createHash("sha256").update(String(v)).digest("hex");

export function rowsOf(j: unknown): Record<string, unknown>[] {
  if (Array.isArray(j)) return j as Record<string, unknown>[];
  const o = j as { items?: unknown[] } | null;
  return (o?.items ?? []) as Record<string, unknown>[];
}

const without = (i: Item, ...ks: string[]) => {
  const o: Record<string, unknown> = { ...i };
  for (const k of ks) delete o[k];
  return o;
};

/** Property id of an item: a uuid or a property name known to ctx.props. */
export function pid(ctx: Ctx, i: Record<string, unknown>): string {
  const ref = (i.propertyId ?? i.property) as string | undefined;
  if (!ref) throw new Error(`"${String(i.name)}": property is required`);
  if (/^[0-9a-f-]{36}$/i.test(ref)) return ref;
  const id = ctx.props.get(ref);
  if (!id) throw new Error(`"${String(i.name)}": unknown property "${ref}"`);
  return id;
}

const propIds = (ctx: Ctx, desired: Item[]) => [
  ...new Set(
    desired.flatMap((d) => {
      try {
        return [pid(ctx, d)];
      } catch {
        return []; // property created by this same apply: nothing live yet
      }
    }),
  ),
];

const byName = (i: Item) => i.name;
const feedKey = (i: Record<string, unknown>) => `${String(i.catalog)}:${String(i.url)}`;
const scoped = (i: Item) => `${String(i.propertyId ?? i.property)}/${i.name}`;
const byProperty = (i: Item) => String(i.propertyId ?? i.property);

/** Plain collection: GET path, POST path, PUT path/{id}, DELETE path/{id}. */
function rest(path: string, extra: Partial<Adapter> = {}): Adapter {
  return {
    key: byName,
    async list(ctx) {
      return rowsOf(await ctx.call("GET", path)).map((r) => ({
        ...r,
        name: String(r.name ?? r.id),
      }));
    },
    create: async (ctx, d) => void (await ctx.call("POST", path, without(d, "property"))),
    update: async (ctx, d, l) =>
      void (await ctx.call("PUT", `${path}/${enc(String(l.id))}`, without(d, "property"))),
    remove: async (ctx, l) => void (await ctx.call("DELETE", `${path}/${enc(String(l.id))}`)),
    ...extra,
  };
}

/** One document per property at `path?propertyId=` (GET reads it, PUT replaces it). */
function perProperty(
  path: string,
  pending: string,
  o: {
    /** GET answer -> the document's fields (sdk-config wraps them in `config`). */
    read?(doc: Record<string, unknown>, propertyId: string): Record<string, unknown> | null;
    /** PUT body from the YAML item (default: the item without name/property). */
    body?(d: Item, propertyId: string): unknown;
    /** PUT path (default: `path?propertyId=`). */
    putPath?: string;
    view?(d: Item): Item;
  } = {},
): Adapter {
  return {
    key: byProperty,
    label: (r) => String(r.property ?? r.propertyId),
    property: true,
    pending,
    async list(ctx, desired) {
      const out: Item[] = [];
      for (const p of propIds(ctx, desired)) {
        const doc = (await ctx.call("GET", `${path}?propertyId=${enc(p)}`)) as Record<
          string,
          unknown
        > | null;
        if (!doc || typeof doc !== "object" || Array.isArray(doc)) continue;
        const fields = o.read ? o.read(doc, p) : doc;
        if (fields) out.push({ ...fields, name: p, propertyId: p });
      }
      return out;
    },
    ...(o.view ? { view: o.view } : {}),
    create: (ctx, d) => putDoc(ctx, path, d, o),
    update: async (ctx, d) => putDoc(ctx, path, d, o),
  };
}
async function putDoc(
  ctx: Ctx,
  path: string,
  d: Item,
  o: { body?(d: Item, propertyId: string): unknown; putPath?: string },
) {
  const p = pid(ctx, d);
  const body = o.body ? o.body(d, p) : without(d, "name", "property", "propertyId");
  // sdk-config, like flags, needs the environment confirmed for prod properties.
  const h = ctx.confirmEnv ? { "x-confirm-environment": ctx.confirmEnv } : undefined;
  await ctx.call("PUT", o.putPath ?? `${path}?propertyId=${enc(p)}`, body, h);
}

/** Consent region policy with the API's defaults filled in and a stable order, so YAML and live compare equal. */
export function consentRegions(v: unknown): Record<string, unknown>[] {
  if (!Array.isArray(v)) return [];
  return (v as Record<string, unknown>[])
    .map((r) => ({
      region: String(r.region ?? "")
        .trim()
        .toUpperCase(),
      mode: r.mode,
      defaultPurposes: r.defaultPurposes ?? [],
      honorGpc: r.honorGpc ?? true,
      honorDnt: r.honorDnt ?? false,
      verifyConsentRef: r.verifyConsentRef ?? false,
    }))
    .sort((a, b) => (a.region < b.region ? -1 : a.region > b.region ? 1 : 0));
}

/** FLG-7 rollout guardrails ride on the flag itself (same checks as the API); null when fine. */
export function flagGuardrailError(r: Record<string, unknown>): string | null {
  const gs = r.guardrails;
  if (gs !== undefined) {
    if (!Array.isArray(gs) || gs.length > 10) return "guardrails: a list of at most 10";
    const seen = new Set<string>();
    for (const g of gs as Item[]) {
      const p = Number(g?.max_drop_pct);
      if (typeof g?.event !== "string" || !g.event) return "guardrails: each needs an event";
      if (seen.has(g.event)) return `guardrails: duplicate event "${g.event}"`;
      seen.add(g.event);
      if (!(typeof g.max_drop_pct === "number" && p > 0 && p <= 100))
        return `guardrails: ${g.event}: max_drop_pct must be above 0 and at most 100`;
    }
  }
  const d = r.guardrail_baseline_days;
  if (d !== undefined && !(Number.isInteger(d) && (d as number) >= 1 && (d as number) <= 28))
    return "guardrail_baseline_days must be a whole number from 1 to 28";
  return null;
}

const FLAG_DEFAULTS = { variants: [], audience: null, rollout_pct: 100 };
/** Server-managed flag fields; listed back but never written. */
const FLAG_READ_ONLY = ["killed_at", "kill_reason", "guardrails_since", "guardrail_result"];
export const flagBody = (d: Item) => ({
  ...FLAG_DEFAULTS,
  ...without(d, "name", "property", "propertyId", ...FLAG_READ_ONLY),
  key: d.name,
});
const flagWrite = async (ctx: Ctx, d: Item) => {
  const h = ctx.confirmEnv ? { "x-confirm-environment": ctx.confirmEnv } : undefined;
  await ctx.call("PUT", `flags?propertyId=${enc(pid(ctx, d))}`, flagBody(d), h);
};

const journeyWrite = async (ctx: Ctx, id: string, d: Item, l?: Item) => {
  const eq = (a: unknown, b: unknown) => stable(a) === stable(b);
  if (d.definition !== undefined && !eq(d.definition, l?.definition))
    await ctx.call("POST", `journeys/${enc(id)}`, { orgId: ctx.org, definition: d.definition });
  if (d.status !== undefined && d.status !== l?.status)
    await ctx.call("POST", `journeys/${enc(id)}`, { orgId: ctx.org, status: d.status });
};

const connectorKey = (i: Record<string, unknown>) =>
  `${String(i.connector)}/${String(i.sourceKey)}`;
const connectorCreate = async (ctx: Ctx, d: Item) => {
  await ctx.call("POST", "connectors", {
    ...without(d, "name", "property"),
    orgId: ctx.org,
    propertyId: pid(ctx, d),
  });
};
const connectorRemove = async (ctx: Ctx, l: Item) => {
  await ctx.call("DELETE", `connectors/${enc(String(l.connector))}/${enc(String(l.sourceKey))}`);
};

const modelCreate = async (ctx: Ctx, d: Item) => {
  await ctx.call("POST", "warehouse/models", {
    ...without(d, "property"),
    propertyId: pid(ctx, d),
  });
};
const modelRemove = async (ctx: Ctx, l: Item) =>
  void (await ctx.call("DELETE", `warehouse/models/${enc(String(l.id))}`));

const userBody = (ctx: Ctx, d: Item) => {
  const b: Record<string, unknown> = { orgId: ctx.org, email: d.email, role: d.role };
  if (d.property || d.propertyId) b.propertyId = pid(ctx, d);
  if (d.environment) b.environment = d.environment;
  return b;
};

// PRO-11: computed traits are upserted by name (PUT). The YAML calls the aggregated event field
// `field` (the API's `property`), since `property:` in the file always names a Bivrotha property.
export const traitBody = (d: Item) => {
  const b: Record<string, unknown> = { where: [], ...without(d, "field", "property") };
  if (d.field !== undefined) b.property = d.field;
  return b;
};
const traitPut = async (ctx: Ctx, d: Item) =>
  void (await ctx.call("PUT", "computed-traits", traitBody(d)));

/** Warehouse connection name -> id (exports name their sink by connection name or id). */
async function connectionIds(ctx: Ctx): Promise<Map<string, string>> {
  const m = new Map<string, string>();
  for (const r of rowsOf(await ctx.call("GET", "warehouse/connections")))
    m.set(String(r.name), String(r.id));
  return m;
}
export const EXPORT_DESIGN = [
  "connection",
  "dataset",
  "format",
  "prefix",
  "purpose",
  "intervalSeconds",
] as const;
const exportCreate = async (ctx: Ctx, d: Item) => {
  const ref = String(d.connection ?? "");
  const id = /^[0-9a-f-]{36}$/i.test(ref) ? ref : (await connectionIds(ctx)).get(ref);
  if (!id) throw new Error(`warehouseExports "${d.name}": unknown connection "${ref}"`);
  const r = (await ctx.call("POST", "warehouse/exports", {
    ...without(d, "connection", "active"),
    connectionId: id,
  })) as { id?: string } | null;
  if (d.active === false && r?.id)
    await ctx.call("PATCH", `warehouse/exports/${enc(r.id)}`, { active: false });
};

const savePrediction = async (ctx: Ctx, d: Item) => {
  await ctx.call("POST", "predictions", { orgId: ctx.org, spec: d });
};
const saveRules = async (ctx: Ctx, d: Item) => {
  await ctx.call("POST", "identity/rules", { priority: d.priority, limits: d.limits ?? {} });
};

const saveMemberPolicy = async (ctx: Ctx, d: Item) => {
  await ctx.call("PUT", "consent/member-policy", {
    orgId: ctx.org,
    allowedPurposes: d.allowedPurposes ?? [],
    licensing: d.licensing ?? false,
  });
};

const BRANDING = ["title", "logoUrl", "accent", "background", "text", "theme", "frameAncestors"];
const BRANDING_DEFAULTS: Record<string, unknown> = {
  title: null,
  logoUrl: null,
  accent: null,
  background: null,
  text: null,
  theme: "auto",
  frameAncestors: [],
};
const saveBranding = async (ctx: Ctx, d: Item) => {
  const body: Record<string, unknown> = { orgId: ctx.org };
  for (const k of BRANDING) body[k] = d[k] ?? BRANDING_DEFAULTS[k];
  await ctx.call("PUT", "consent/preference-centre", body);
};

const handoffPut = async (ctx: Ctx, d: Item, enabled = Boolean(d.enabled)) => {
  await ctx.call("PUT", "handoff", { orgId: ctx.org, propertyId: pid(ctx, d), enabled });
};

export function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  return JSON.stringify(v ?? null);
}

export const adapters = {
  properties: rest("properties", {
    create: async (ctx, d) =>
      void (await ctx.call("POST", "properties", ctx.org ? { orgId: ctx.org, ...d } : d)),
  }),
  // A source stores only its name (write key), property and tags; other YAML fields never count as drift.
  sources: rest("sources", { compare: ["propertyId", "tags"] }),
  destinations: rest("destinations", {
    view(d) {
      const c = d.config;
      if (!c || typeof c !== "object") return d;
      return { ...d, config: Object.fromEntries(Object.entries(c).map(([k, v]) => [k, sha(v)])) };
    },
  }),
  audiences: rest("audiences"),
  // Schemas are keyed by event name and upserted with PUT.
  schemas: {
    key: byName,
    async list(ctx) {
      return rowsOf(await ctx.call("GET", "schemas")).map((r) => ({
        ...r,
        name: String(r.name ?? r.eventName ?? r.id),
      }));
    },
    create: async (ctx, d) => void (await ctx.call("PUT", "schemas", { ...d, eventName: d.name })),
    update: async (ctx, d) => void (await ctx.call("PUT", "schemas", { ...d, eventName: d.name })),
    remove: async (ctx, l) => void (await ctx.call("DELETE", `schemas?event=${enc(l.name)}`)),
  },
  transformations: rest("transformations"),
  flags: {
    key: scoped,
    property: true,
    // docs/flags.md writes a flag as propertyId + key; the key is then its name.
    check(r) {
      const g = flagGuardrailError(r);
      if (g) throw new Error(`flags: ${g}`);
      if (r.key === undefined) return;
      if (!(r.propertyId ?? r.property)) throw new Error("flags: an item needs propertyId and key");
      if (r.name !== undefined && r.name !== r.key)
        throw new Error(`flags: name must be the key "${String(r.key)}"`);
    },
    label: (r) => String(r.key),
    // live lists the key as the name and schedule times as ISO instants (toISOString)
    view(d) {
      const v: Item = { ...without(d, "key"), name: d.name };
      for (const t of ["start_at", "end_at"] as const) {
        const ms = typeof d[t] === "string" ? Date.parse(d[t] as string) : Number.NaN;
        if (!Number.isNaN(ms)) v[t] = new Date(ms).toISOString();
      }
      return v;
    },
    async list(ctx, desired) {
      const out: Item[] = [];
      for (const p of propIds(ctx, desired))
        for (const r of rowsOf(await ctx.call("GET", `flags?propertyId=${enc(p)}`)))
          out.push({ ...without(r as Item, "key"), name: String(r.key), propertyId: p });
      return out;
    },
    create: flagWrite,
    update: flagWrite,
    async remove(ctx, l) {
      const h = ctx.confirmEnv ? { "x-confirm-environment": ctx.confirmEnv } : undefined;
      await ctx.call(
        "DELETE",
        `flags?propertyId=${enc(String(l.propertyId))}&key=${enc(l.name)}`,
        undefined,
        h,
      );
    },
  },
  // FLG-2: experiments as their own object (hypothesis, metrics, schedule).
  experiments: {
    key: byName,
    property: true,
    async list(ctx) {
      return rowsOf(await ctx.call("GET", "experiments")).map((r) => ({
        ...r,
        name: String(r.name),
      }));
    },
    create: async (ctx, d) =>
      void (await ctx.call("POST", "experiments", {
        ...without(d, "property"),
        propertyId: pid(ctx, d),
      })),
    // Design fields only, and only while the experiment is a draft (the API answers 409 otherwise).
    update: async (ctx, d, l) =>
      void (await ctx.call(
        "PATCH",
        `experiments/${enc(String(l.id))}`,
        without(d, "property", "propertyId", "flagKey"),
      )),
    remove: async (ctx, l) => void (await ctx.call("DELETE", `experiments/${enc(String(l.id))}`)),
  },
  journeys: {
    key: byName,
    async list(ctx) {
      return rowsOf(await ctx.call("GET", "journeys")).map((r) => ({
        id: r.id,
        name: String(r.name),
        status: r.status,
        definition: r.definition,
      }));
    },
    async create(ctx, d) {
      const r = (await ctx.call("POST", "journeys", { orgId: ctx.org, name: d.name })) as {
        id?: string;
      } | null;
      if (r?.id) await journeyWrite(ctx, r.id, d);
    },
    update: (ctx, d, l) => journeyWrite(ctx, String(l.id), d, l),
    // No delete route: prune pauses instead of removing history.
    remove: async (ctx, l) =>
      void (await ctx.call("POST", `journeys/${enc(String(l.id))}`, {
        orgId: ctx.org,
        status: "paused",
      })),
  },
  predictions: {
    key: byName,
    async list(ctx) {
      return rowsOf(await ctx.call("GET", "predictions")).map((r) => ({
        ...((r.spec as Record<string, unknown>) ?? {}),
        name: String(r.name),
      }));
    },
    create: (ctx, d) => savePrediction(ctx, d),
    update: (ctx, d) => savePrediction(ctx, d),
    remove: async (ctx, l) => void (await ctx.call("DELETE", `predictions?name=${enc(l.name)}`)),
  },
  connectors: {
    key: connectorKey,
    label: connectorKey,
    property: true,
    // Secrets are sealed server-side and never listed back; mapping is not listed either.
    compare: ["propertyId", "purposes"],
    writeOnly: ["secret", "apiToken", "mapping"],
    async list(ctx) {
      return rowsOf(await ctx.call("GET", "connectors"))
        .filter((r) => !r.disabled)
        .map((r) => ({ ...r, name: connectorKey(r) }));
    },
    create: connectorCreate,
    // No update route: replace (disable, then re-register with the new values and secrets).
    async update(ctx, d, l) {
      await connectorRemove(ctx, l);
      await connectorCreate(ctx, d);
    },
    remove: connectorRemove,
  },
  // Section 8: catalog definitions (item fields, feeds) as config.
  catalog: {
    key: byName,
    compare: ["description"],
    async list(ctx) {
      return rowsOf(await ctx.call("GET", "catalogs")).map((r) => ({ ...r, name: String(r.name) }));
    },
    // PUT upserts by name.
    create: async (ctx, d) =>
      void (await ctx.call("PUT", "catalogs", { name: d.name, description: d.description ?? "" })),
    update: async (ctx, d) =>
      void (await ctx.call("PUT", "catalogs", { name: d.name, description: d.description ?? "" })),
    remove: async (ctx, l) => void (await ctx.call("DELETE", `catalogs?name=${enc(l.name)}`)),
  },
  // REC-4: named recommendation slots (catalog + strategy + rules + experiment flag).
  recommendationSlots: {
    key: byName,
    compare: ["catalog", "strategy", "filters", "rules", "limit", "flagKey", "variantStrategies"],
    async list(ctx) {
      return rowsOf(await ctx.call("GET", "catalogs/slots")).map((r) => ({
        ...r,
        name: String(r.name),
      }));
    },
    // PUT upserts by name.
    create: async (ctx, d) => void (await ctx.call("PUT", "catalogs/slots", d)),
    update: async (ctx, d) => void (await ctx.call("PUT", "catalogs/slots", d)),
    remove: async (ctx, l) => void (await ctx.call("DELETE", `catalogs/slots?name=${enc(l.name)}`)),
  },
  // REC-3/4: pull feeds keyed by catalog:url. A change replaces the feed (new hook token).
  catalogFeeds: {
    key: (i) => feedKey(i),
    label: (r) => feedKey(r),
    compare: ["format", "mode", "everyMinutes"],
    async list(ctx) {
      return rowsOf(await ctx.call("GET", "catalogs/feeds")).map((r) => ({
        ...r,
        name: feedKey(r),
      }));
    },
    create: async (ctx, d) => void (await ctx.call("POST", "catalogs/feeds", without(d, "name"))),
    async update(ctx, d, l) {
      await ctx.call("DELETE", `catalogs/feeds?id=${enc(String(l.id))}`);
      await ctx.call("POST", "catalogs/feeds", without(d, "name"));
    },
    remove: async (ctx, l) =>
      void (await ctx.call("DELETE", `catalogs/feeds?id=${enc(String(l.id))}`)),
  },
  identityRules: {
    key: () => "default",
    label: () => "default",
    singleton: true,
    async list(ctx) {
      const j = (await ctx.call("GET", "identity/rules")) as { rules?: Record<string, unknown> };
      return j?.rules ? [{ ...j.rules, name: "default" }] : [];
    },
    create: (ctx, d) => saveRules(ctx, d),
    update: (ctx, d) => saveRules(ctx, d),
  },
  // K1: the org's member policy (purposes it may process at all; licensing). One per org.
  memberPolicy: {
    key: () => "default",
    label: () => "default",
    singleton: true,
    compare: ["allowedPurposes", "licensing"],
    async list(ctx) {
      const j = (await ctx.call("GET", "consent/member-policy")) as Record<string, unknown> | null;
      return j ? [{ ...j, name: "default" }] : [];
    },
    create: (ctx, d) => saveMemberPolicy(ctx, d),
    update: (ctx, d) => saveMemberPolicy(ctx, d),
    view: (d) => ({
      ...d,
      allowedPurposes: [...((d.allowedPurposes as string[] | undefined) ?? [])]
        .map((p) => p.toLowerCase().replace(/^purpose_/, ""))
        .sort(),
      licensing: d.licensing ?? false,
    }),
  },
  // PREF-4: branding of the hosted preference centre and the origins that may frame it.
  preferenceCentre: {
    key: () => "default",
    label: () => "default",
    singleton: true,
    compare: [...BRANDING],
    async list(ctx) {
      const j = (await ctx.call("GET", "consent/preference-centre")) as Item | null;
      return j ? [{ ...j, name: "default" }] : [];
    },
    create: (ctx, d) => saveBranding(ctx, d),
    update: (ctx, d) => saveBranding(ctx, d),
    view: (d) => ({ ...BRANDING_DEFAULTS, ...d }),
  },
  // WH-1: encrypted, self-serve warehouse connections; credentials go in by ${env:...} reference.
  // Secret values are sealed server-side and never listed back, so only driver and config are compared.
  warehouseConnections: rest("warehouse/connections", {
    compare: ["driver", "config"],
    writeOnly: ["secrets"],
    // PUT /{id} only rotates secrets; a driver or config change replaces the connection
    // (the API refuses the delete with 409 while a model or export still uses it).
    async update(ctx, d, l) {
      await ctx.call("DELETE", `warehouse/connections/${enc(String(l.id))}`);
      await ctx.call("POST", "warehouse/connections", without(d, "property"));
    },
  }),
  warehouseModels: {
    key: byName,
    property: true,
    async list(ctx) {
      return rowsOf(await ctx.call("GET", "warehouse/models")).map((r) => ({
        ...r,
        name: String(r.name),
      }));
    },
    create: modelCreate,
    // PUT keeps the id and run history; the server resets the watermark only when keys change.
    async update(ctx, d, l) {
      await ctx.call("PUT", `warehouse/models/${enc(String(l.id))}`, {
        ...without(d, "property", "id"),
        propertyId: pid(ctx, d),
      });
    },
    remove: modelRemove,
  },
  // PRO-11: counters and aggregates over events, returned on the profile.
  computedTraits: {
    key: byName,
    compare: ["event", "where", "field", "agg", "windowDays"],
    async list(ctx) {
      return rowsOf(await ctx.call("GET", "computed-traits")).map((r) => ({
        ...without(r as Item, "property"),
        name: String(r.name),
        ...(r.property !== undefined ? { field: r.property } : {}),
      }));
    },
    create: traitPut,
    update: traitPut,
    remove: async (ctx, l) =>
      void (await ctx.call("DELETE", `computed-traits?name=${enc(l.name)}`)),
  },
  // PRO-13 / WH-2: scheduled exports (profiles, events, audience membership, consent receipts).
  warehouseExports: {
    key: byName,
    compare: [...EXPORT_DESIGN, "active"],
    async list(ctx) {
      const names = new Map([...(await connectionIds(ctx))].map(([n, id]) => [id, n]));
      return rowsOf(await ctx.call("GET", "warehouse/exports")).map((r) => ({
        ...r,
        name: String(r.name),
        connection: names.get(String(r.connectionId)) ?? r.connectionId,
      }));
    },
    create: exportCreate,
    // Only `active` can change in place; any design change replaces the export (the next run
    // starts from the beginning of the dataset).
    async update(ctx, d, l) {
      const same = EXPORT_DESIGN.every((k) => d[k] === undefined || stable(d[k]) === stable(l[k]));
      if (!same) {
        await ctx.call("DELETE", `warehouse/exports/${enc(String(l.id))}`);
        return exportCreate(ctx, d);
      }
      await ctx.call("PATCH", `warehouse/exports/${enc(String(l.id))}`, {
        active: d.active ?? true,
      });
    },
    remove: async (ctx, l) =>
      void (await ctx.call("DELETE", `warehouse/exports/${enc(String(l.id))}`)),
  },
  // CON-2 / CON-8 / CON-12: jurisdiction defaults, retention, GPC per property.
  consent: perProperty("consent/settings", "consent settings API (CON-2, CON-12)", {
    // GET also returns the org-wide rows (propertyId null); a property item manages only its own.
    read: (doc, p) => {
      const mine = rowsOf(doc.regions ?? []).filter((r) => r.propertyId === p);
      return mine.length ? { regions: consentRegions(mine) } : null;
    },
    body: (d, p) => ({ propertyId: p, regions: d.regions ?? [] }),
    putPath: "consent/settings",
    view: (d) => ({ ...d, regions: consentRegions(d.regions) }),
  }),
  // WEB-14: the SDK remote config document per property.
  sdkConfig: perProperty("sdk-config", "SDK remote config API (WEB-14)", {
    read: (doc) => (doc.updatedAt ? ((doc.config as Record<string, unknown>) ?? {}) : null),
  }),
  // EV-5 / EV-13: PII mode, schema mode, sampling and daily budgets per property.
  eventPolicy: perProperty("events/policy", "event policy API (EV-5, EV-13)", {
    // A property that never saved a policy answers the defaults with isDefault: nothing live.
    read: (doc) =>
      doc.isDefault
        ? null
        : {
            schemaMode: doc.schemaMode,
            piiMode: doc.piiMode,
            vocabulary: doc.vocabulary,
            rules: doc.rules ?? {},
          },
    body: (d) => eventPolicyView(d),
    view: (d) => ({ ...d, ...eventPolicyView(d) }),
  }),
  // EV-4 / EV-5: per event name, allowed schema changes and sensitive fields. No delete route.
  schemaSettings: {
    key: byName,
    compare: ["compatibility", "sensitive"],
    async list(ctx) {
      return rowsOf(await ctx.call("GET", "schemas/settings")).map((r) => ({
        ...r,
        name: String(r.eventName),
      }));
    },
    view: (d) => ({ ...d, ...schemaSettingsView(d) }),
    create: (ctx, d) => schemaSettingsPut(ctx, d),
    update: (ctx, d) => schemaSettingsPut(ctx, d),
  },
  users: {
    key: (i) => `${String(i.email ?? i.name)}@${String(i.propertyId ?? i.property ?? "*")}`,
    label: (r) => String(r.email),
    // Only the grant itself is stored.
    compare: ["role", "environment"],
    async list(ctx) {
      return rowsOf(await ctx.call("GET", "users")).map((r) => ({
        ...r,
        name: String(r.email),
      }));
    },
    create: async (ctx, d) => void (await ctx.call("POST", "users", userBody(ctx, d))),
    // PATCH /users/{userId} changes the role or scope of the existing grant.
    async update(ctx, d, l) {
      const { email: _e, role: _r, ...scope } = userBody(ctx, d);
      await ctx.call("PATCH", `users/${enc(String(l.userId))}`, {
        ...scope,
        role: d.role,
        environment: d.environment ?? null,
      });
    },
    // DELETE removes the member from the org (every property scope); the last owner is refused.
    remove: async (ctx, l) => void (await ctx.call("DELETE", `users/${enc(String(l.userId))}`)),
  },
  // PREF-3: custom preference keys (the standard keys are built in and not managed here).
  preferenceDefinitions: {
    key: byName,
    compare: ["type", "allowed", "description"],
    async list(ctx) {
      const j = (await ctx.call("GET", "preferences/definitions")) as { custom?: unknown[] } | null;
      return rowsOf(j?.custom ?? []).map((r) => ({
        name: String(r.key),
        type: r.type,
        allowed: r.allowed ?? [],
        description: r.description ?? "",
      }));
    },
    create: (ctx, d) => prefPut(ctx, d),
    update: (ctx, d) => prefPut(ctx, d),
    remove: async (ctx, l) =>
      void (await ctx.call("DELETE", `preferences/definitions?key=${enc(l.name)}`)),
  },
  handoff: {
    key: byProperty,
    label: (r) => String(r.property ?? r.propertyId),
    property: true,
    compare: ["enabled"],
    async list(ctx) {
      return rowsOf(await ctx.call("GET", "handoff")).map((r) => ({
        ...r,
        name: String(r.propertyId),
      }));
    },
    create: (ctx, d) => handoffPut(ctx, d),
    update: (ctx, d) => handoffPut(ctx, d),
    remove: (ctx, l) => handoffPut(ctx, l, false),
  },
} satisfies Record<string, Adapter>;

/** The event policy with the API's defaults, so a YAML that leaves fields out compares equal. */
export const eventPolicyView = (d: Record<string, unknown>) => ({
  schemaMode: d.schemaMode ?? "warn",
  piiMode: d.piiMode ?? "flag",
  vocabulary: d.vocabulary ?? "v1",
  rules: d.rules ?? {},
});

/** Schema settings with the API's defaults; purposes are stored lower case without PURPOSE_. */
export function schemaSettingsView(d: Record<string, unknown>) {
  const sensitive: Record<string, string[]> = {};
  for (const [k, v] of Object.entries((d.sensitive ?? {}) as Record<string, string[]>))
    sensitive[k] = (v ?? []).map((p) => p.replace(/^PURPOSE_/i, "").toLowerCase());
  return { compatibility: d.compatibility ?? "major", sensitive };
}

async function schemaSettingsPut(ctx: Ctx, d: Item) {
  await ctx.call("PUT", "schemas/settings", { eventName: d.name, ...schemaSettingsView(d) });
}

async function prefPut(ctx: Ctx, d: Item) {
  await ctx.call("PUT", "preferences/definitions", {
    key: d.name,
    type: d.type,
    allowed: d.allowed ?? [],
    description: d.description ?? "",
  });
}

/** Apply order: properties first (others reference them), handoff last. */
export const KINDS = Object.keys(adapters) as Kind[];
export type Kind = keyof typeof adapters;
export const adapter = (k: Kind): Adapter => adapters[k];
