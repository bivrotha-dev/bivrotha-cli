import { createHash } from "node:crypto";
import { guardrailsError } from "./_metric.ts";

/**
 * One adapter per resource kind of the config file (CFG-1): how to list it, what identifies an item,
 * how to write it. The management API is not uniform (PUT-upserts, per-property collections, singletons,
 * replace-only resources), so the differences live in the adapters and plan/apply stay generic.
 * This file holds the types and what the kind files share; each kind is one file next to it that
 * exports `kind`, `order` and `schema` (files starting with "_" are not kinds).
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
  /** `apply --purge-preferences`: preference key changes that drop stored values send `purge=1`. */
  purgePreferences?: boolean | undefined;
}

/** One management API request, as `POST /batch` takes it (path relative to /api/v1/). */
export interface ApiRequest {
  method: "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  body?: unknown;
}

export interface Adapter {
  /**
   * Kinds that must be applied before this one (DX-69), beyond the position `order` gives it: the
   * apply order is checked against them in kinds.test.ts.
   */
  after?: string[];
  /**
   * The one request that applies `op` to this item, for `apply --atomic` (one `POST /batch`). Absent
   * (or null) for a kind whose write is several calls or needs the answer of an earlier one: such a
   * kind cannot be part of an atomic apply.
   */
  request?(
    ctx: Ctx,
    op: "create" | "update" | "delete",
    d: Item | undefined,
    live: Item | undefined,
  ): ApiRequest | null;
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
  /** Fields that differ per environment (hosts, endpoints): `promote` keeps the target's value and never copies them. */
  envSpecific?: string[];
  /** Desired value in the live representation (destinations list config values as sha256 digests). */
  view?(d: Item): Item;
  /**
   * One plan line about what a create or update would do beyond the diff (the events a retention
   * policy would delete); null for nothing to say. Must not change anything.
   */
  note?(ctx: Ctx, d: Item): Promise<string | null>;
  /** Writes need the endpoint another workstream ships; a 404 on list says so instead of failing obscurely. */
  pending?: string;
  /**
   * API-11 resource kind (`GET|PATCH /labels/{metaKind}/{id}`). Items of the kind take optional `labels`
   * and `description`; after a create or update apply sets them through that route when they differ
   * (meta.ts), so the kind's own writes never see them.
   */
  metaKind?: string;
  /** The `{id}` of the labels route for a live item; default `String(live.id)`. */
  metaId?(live: Item): string;
  /** Which of `labels` and `description` the labels route writes; default both (a kind with its own `description` lists only `labels`). */
  metaFields?: readonly ("labels" | "description")[];
}

export const enc = encodeURIComponent;
export const sha = (v: unknown) => createHash("sha256").update(String(v)).digest("hex");

export function rowsOf(j: unknown): Record<string, unknown>[] {
  if (Array.isArray(j)) return j as Record<string, unknown>[];
  const o = j as { items?: unknown[] } | null;
  return (o?.items ?? []) as Record<string, unknown>[];
}

/**
 * `v` without the keys the API fills in at their default (`isDefault(key, value)`), at any depth. Both the
 * file and the live read go through it, so a file that states a default and one that leaves it out compare
 * equal, and an export is the short form (which the API fills in again).
 */
export function bare(v: unknown, isDefault: (key: string, value: unknown) => boolean): unknown {
  if (Array.isArray(v)) return v.map((x) => bare(x, isDefault));
  if (v && typeof v === "object")
    return Object.fromEntries(
      Object.entries(v)
        .filter(([k, x]) => !isDefault(k, x))
        .map(([k, x]) => [k, bare(x, isDefault)]),
    );
  return v;
}
/** An item with its `field` read through bare(). */
export const bareField =
  (field: string, isDefault: (key: string, value: unknown) => boolean) =>
  (i: Item): Item =>
    i[field] === undefined ? i : { ...i, [field]: bare(i[field], isDefault) };

export const without = (i: Record<string, unknown>, ...ks: string[]) => {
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

export const propIds = (ctx: Ctx, desired: Item[]) => [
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

export const byName = (i: Item) => i.name;
export const feedKey = (i: Record<string, unknown>) => `${String(i.catalog)}:${String(i.url)}`;
export const scoped = (i: Item) => `${String(i.propertyId ?? i.property)}/${i.name}`;
export const byProperty = (i: Item) => String(i.propertyId ?? i.property);
/** EV-57: `<property|org>/<event name>`; an item without a property is org-wide. */
export const orgOrProperty = (i: Item) =>
  `${String(i.propertyId ?? i.property ?? "org")}/${i.name}`;

/**
 * Live rows of an event-scoped kind: the org-wide ones, then each wanted property's own (the API
 * lists a property's rows beside the org's when asked with ?propertyId).
 */
export async function listScoped(
  ctx: Ctx,
  path: string,
  desired: Item[] = [],
  nameOf: (r: Record<string, unknown>) => string,
) {
  const out: Item[] = rowsOf(await ctx.call("GET", path)).map((r) => ({ ...r, name: nameOf(r) }));
  for (const p of propIds(ctx, desired)) {
    const rows = rowsOf(await ctx.call("GET", `${path}?propertyId=${enc(p)}`));
    for (const r of rows) if (r.propertyId === p) out.push({ ...r, name: nameOf(r) });
  }
  return out;
}

/** Plain collection: GET path, POST path, PUT path/{id}, DELETE path/{id}. */
export function rest(path: string, extra: Partial<Adapter> = {}): Adapter {
  // the generic request is the same calls as create/update/remove below, so only when none is replaced
  const plain = !extra.create && !extra.update && !extra.remove;
  return {
    ...(plain
      ? {
          request: (_ctx: Ctx, op: "create" | "update" | "delete", d?: Item, l?: Item) =>
            op === "create"
              ? { method: "POST" as const, path, body: without(d as Item, "property") }
              : op === "update"
                ? {
                    method: "PUT" as const,
                    path: `${path}/${enc(String(l?.id))}`,
                    body: without(d as Item, "property"),
                  }
                : { method: "DELETE" as const, path: `${path}/${enc(String(l?.id))}` },
        }
      : {}),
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
export function perProperty(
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
export async function putDoc(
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

/** What GPC and DNT remove when a region row names no list (CS-6): the API fills the same three in. */
const SIGNAL_REMOVES = ["advertising", "clean_room", "research"];

/** A list of purposes in the form the API answers: short names, no repeats, sorted; the built-in three when absent. */
const signalList = (v: unknown): string[] =>
  Array.isArray(v)
    ? [
        ...new Set(
          v.map((p) =>
            String(p)
              .trim()
              .toLowerCase()
              .replace(/^purpose_/, ""),
          ),
        ),
      ].sort()
    : SIGNAL_REMOVES;

/**
 * A region row's lawful basis per purpose (CS-2) in the form the API answers: short purpose names,
 * sorted, and no entry for consent (the default); `{}` when absent.
 */
const basisMap = (v: unknown): Record<string, string> =>
  v && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(
        Object.entries(v as Record<string, unknown>)
          .map(
            ([k, b]) =>
              [
                k
                  .trim()
                  .toLowerCase()
                  .replace(/^purpose_/, ""),
                String(b),
              ] as const,
          )
          .filter(([, b]) => b !== "consent")
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
      )
    : {};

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
      gpcRemoves: signalList(r.gpcRemoves),
      dntRemoves: signalList(r.dntRemoves),
      purposeBasis: basisMap(r.purposeBasis),
      verifyConsentRef: r.verifyConsentRef ?? false,
      maxAgeDays: r.maxAgeDays ?? null,
      ageOfConsent: r.ageOfConsent ?? null,
    }))
    .sort((a, b) => (a.region < b.region ? -1 : a.region > b.region ? 1 : 0));
}

/** Consent notice versions (CS-18) with the API's defaults filled in and a stable order, so YAML and live compare equal. */
export function consentNotices(v: unknown): Record<string, unknown>[] {
  if (!Array.isArray(v)) return [];
  return (v as Record<string, unknown>[])
    .map((n) => ({
      version: String(n.version ?? ""),
      effectiveAt: new Date(String(n.effectiveAt)).toISOString(),
      material: n.material ?? false,
      graceDays: n.graceDays ?? 0,
      textHash: n.textHash ?? null,
    }))
    .sort((a, b) =>
      a.effectiveAt !== b.effectiveAt
        ? a.effectiveAt < b.effectiveAt
          ? -1
          : 1
        : a.version < b.version
          ? -1
          : a.version > b.version
            ? 1
            : 0,
    );
}

/** FLG-7 rollout guardrails ride on the flag itself (same checks as the API); null when fine. */
export function flagGuardrailError(r: Record<string, unknown>): string | null {
  if (r.guardrails !== undefined) {
    const err = guardrailsError(r.guardrails);
    if (err) return err;
  }
  const d = r.guardrail_baseline_days;
  if (d !== undefined && !(Number.isInteger(d) && (d as number) >= 1 && (d as number) <= 28))
    return "guardrail_baseline_days must be a whole number from 1 to 28";
  return flagLayerError(r);
}

/** AJ-74: prerequisites and the exclusion group, the shape the API checks first; null when fine. */
export function flagLayerError(r: Record<string, unknown>): string | null {
  const ps = r.prerequisites;
  if (ps !== undefined) {
    if (!Array.isArray(ps) || ps.length > 5) return "prerequisites: a list of at most 5";
    for (const p of ps as Item[])
      if (typeof p?.flag !== "string" || !p.flag || typeof p.variant !== "string" || !p.variant)
        return "prerequisites: each needs a flag and a variant";
  }
  const g = r.exclusion_group;
  const x = r.exclusion_share;
  if (g === undefined || g === null)
    return x === undefined || x === null ? null : "exclusion_share needs an exclusion_group";
  if (typeof g !== "string" || !/^[a-z][a-z0-9_.-]{0,63}$/.test(g))
    return "exclusion_group must be a key: a-z, 0-9, _ . - (max 64)";
  if (!(typeof x === "number" && x > 0 && x <= 100))
    return "exclusion_share: a number above 0 and at most 100, needed with exclusion_group";
  return null;
}

export const FLAG_DEFAULTS = {
  variants: [],
  audience: null,
  rollout_pct: 100,
  purpose: "personalization",
  bucket_by: "subject",
  // AJ-74: a file that names neither leaves the flag with no prerequisites and out of every group
  prerequisites: [],
  exclusion_group: null,
  exclusion_share: null,
};
/** Server-managed flag fields; listed back but never written. */
export const FLAG_READ_ONLY = [
  "killed_at",
  "kill_reason",
  "guardrails_since",
  "guardrail_result",
  "exclusion_lo",
  "exclusion_hi",
  "rollout_step",
  "rollout_step_at",
  "stale",
  "stale_reason",
];
export const flagBody = (d: Item) => ({
  ...FLAG_DEFAULTS,
  ...without(d, "name", "property", "propertyId", ...FLAG_READ_ONLY),
  key: d.name,
});
export const flagWrite = async (ctx: Ctx, d: Item) => {
  const h = ctx.confirmEnv ? { "x-confirm-environment": ctx.confirmEnv } : undefined;
  await ctx.call(
    "PUT",
    `flags/${enc(String(d.name))}?propertyId=${enc(pid(ctx, d))}`,
    flagBody(d),
    h,
  );
};

export const connectorKey = (i: Record<string, unknown>) =>
  `${String(i.connector)}/${String(i.sourceKey)}`;
export const connectorCreate = async (ctx: Ctx, d: Item) => {
  await ctx.call("POST", "connectors", {
    ...without(d, "name", "property"),
    orgId: ctx.org,
    propertyId: pid(ctx, d),
  });
};
export const connectorRemove = async (ctx: Ctx, l: Item) => {
  await ctx.call("DELETE", `connectors/${enc(String(l.connector))}/${enc(String(l.sourceKey))}`);
};

export const modelCreate = async (ctx: Ctx, d: Item) => {
  await ctx.call("POST", "warehouse/models", {
    ...without(d, "property"),
    propertyId: pid(ctx, d),
  });
};
export const modelRemove = async (ctx: Ctx, l: Item) =>
  void (await ctx.call("DELETE", `warehouse/models/${enc(String(l.id))}`));

export const userBody = (ctx: Ctx, d: Item) => {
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
export const traitPut = async (ctx: Ctx, d: Item) =>
  void (await ctx.call("PUT", "computed-traits", traitBody(d)));

/** Warehouse connection name -> id (exports name their sink by connection name or id). */
export async function connectionIds(ctx: Ctx): Promise<Map<string, string>> {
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
export const exportCreate = async (ctx: Ctx, d: Item) => {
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

export const savePrediction = async (ctx: Ctx, d: Item) => {
  if (d.source === "external") {
    await ctx.call("PUT", `predictions/${enc(String(d.name))}`, { orgId: ctx.org, ...d });
    return;
  }
  await ctx.call("POST", "predictions", { orgId: ctx.org, spec: d });
};
export const saveRules = async (ctx: Ctx, d: Item) => {
  await ctx.call("POST", "identity/rules", {
    priority: d.priority,
    limits: d.limits ?? {},
    // left out, the server keeps the active version's weight
    ...(d.sharedDeviceWeight !== undefined ? { sharedDeviceWeight: d.sharedDeviceWeight } : {}),
    // EV-80: left out, the server keeps the active cap; null clears it back to the default (50)
    ...(d.clusterCap !== undefined ? { clusterCap: d.clusterCap } : {}),
    // EV-83: one property's own rules (the identityPropertyRules kind); absent = the org's
    ...(d.propertyId !== undefined ? { propertyId: d.propertyId } : {}),
  });
};

export const saveMemberPolicy = async (ctx: Ctx, d: Item) => {
  await ctx.call("PUT", "consent/member-policy", {
    orgId: ctx.org,
    allowedPurposes: d.allowedPurposes ?? [],
    licensing: d.licensing ?? false,
  });
};

export const BRANDING = [
  "title",
  "logoUrl",
  "accent",
  "background",
  "text",
  "theme",
  "frameAncestors",
];
export const BRANDING_DEFAULTS: Record<string, unknown> = {
  title: null,
  logoUrl: null,
  accent: null,
  background: null,
  text: null,
  theme: "auto",
  frameAncestors: [],
};
export const saveBranding = async (ctx: Ctx, d: Item) => {
  const body: Record<string, unknown> = { orgId: ctx.org };
  for (const k of BRANDING) body[k] = d[k] ?? BRANDING_DEFAULTS[k];
  await ctx.call("PUT", "consent/preference-centre", body);
};

export const handoffPut = async (ctx: Ctx, d: Item, enabled = Boolean(d.enabled)) => {
  const scope = d.scope === "org" || d.scope === "network" ? { scope: d.scope } : {};
  await ctx.call("PUT", "handoff", { orgId: ctx.org, propertyId: pid(ctx, d), enabled, ...scope });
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

/** The event policy with the API's defaults, so a YAML that leaves fields out compares equal. */
export const eventPolicyView = (d: Record<string, unknown>) => ({
  schemaMode: d.schemaMode ?? "warn",
  piiMode: d.piiMode ?? "redact",
  vocabulary: d.vocabulary ?? "v1",
  sessionTimeoutSeconds: d.sessionTimeoutSeconds ?? 1800,
  // EV-25: {} = journeys follow lateAfterSeconds (an hour), destinations have no age limit
  lateEvents: d.lateEvents ?? {},
  // EV-58: null follows schemaMode
  unknownEvents: d.unknownEvents ?? null,
  unregisteredFields: d.unregisteredFields ?? null,
  oversize: d.oversize ?? "reject", // EV-43
  rules: d.rules ?? {},
  // EV-28: {} = the edge's defaults (correction on, 24 hours)
  clockSkew: d.clockSkew ?? {},
  // EV-67: null = the default never-sample list
  neverSample: d.neverSample ?? null,
  // PF-38: how fields are read as aspects (auto, explicit, off)
  aspectsMode: d.aspectsMode ?? "auto",
  // EV-107, EV-106: what a fully refunded purchase counts for, and the period a refund is reported in
  refundedPurchases: d.refundedPurchases ?? "count",
  revenueRefundsBy: d.revenueRefundsBy ?? "purchase",
  // MK-50: {} = the built-in table of what each return reason undoes
  returnEffects: d.returnEffects ?? {},
  // MK-116: how the revenue report treats the sale of a gift card
  revenueRules: d.revenueRules ?? { giftCards: "deferred" },
});

/** Schema settings with the API's defaults; purposes are stored lower case without PURPOSE_. */
export function schemaSettingsView(d: Record<string, unknown>) {
  const sensitive: Record<string, string[]> = {};
  for (const [k, v] of Object.entries((d.sensitive ?? {}) as Record<string, string[]>))
    sensitive[k] = (v ?? []).map((p) => p.replace(/^PURPOSE_/i, "").toLowerCase());
  // fields that describe an item, not the person (CS-59): path -> "item"
  const subjectMatter = (d.subjectMatter ?? {}) as Record<string, string>;
  // how much the event builds interest, and per context.role (PF-18)
  const interestSignal = d.interestSignal ?? "normal";
  const interestSignalByRole = (d.interestSignalByRole ?? {}) as Record<string, string>;
  return {
    compatibility: d.compatibility ?? "major",
    sensitive,
    subjectMatter,
    interestSignal,
    interestSignalByRole,
    // PF-38: null follows the property's aspectsMode
    aspects: d.aspects ?? null,
  };
}

export async function schemaSettingsPut(ctx: Ctx, d: Item) {
  const propertyId = d.propertyId ?? (d.property ? pid(ctx, d) : undefined);
  await ctx.call("PUT", "schemas/settings", {
    eventName: d.name,
    ...(propertyId ? { propertyId } : {}),
    ...schemaSettingsView(d),
  });
}

export async function prefPut(ctx: Ctx, d: Item) {
  await ctx.call("PUT", "preferences/definitions", {
    key: d.name,
    type: d.type,
    allowed: d.allowed ?? [],
    description: d.description ?? "",
  });
}
