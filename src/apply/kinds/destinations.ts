import { canonicalCatalogId } from "../../catalog-ids.generated.ts";
import { type Adapter, enc, type Item, rest, rowsOf, sha, without } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 30;

type Row = Record<string, unknown>;

/** The delivery policy with its defaults, so a file that names part of it compares equal to what the API answers. */
const delivery = (v: unknown): Row | undefined => {
  if (!v || typeof v !== "object") return undefined;
  const d = v as Row;
  return { maxBatch: d.maxBatch ?? 1, maxPerSecond: d.maxPerSecond ?? 0, ordering: d.ordering ?? "none" };
};

/**
 * What a read of a destination says about its config in one shape (IN-19): a digest per key. A secret
 * key already is one (`config`); a public key is answered in clear in `settings`, so its digest is
 * made here. Both sides then compare as `sha(value)`, whatever the type of the value in the file.
 */
const digests = (r: Row): Row => {
  const out: Row = { ...(r.config as Row | undefined) };
  for (const [k, v] of Object.entries((r.settings as Row | undefined) ?? {}))
    if (typeof v === "string") out[k] = sha(v);
  return out;
};

/**
 * IN-19: an update sends a PATCH with only the config keys that changed (a value, or null for a key the
 * file no longer has), so a secret that did not change is not sent again. Everything else the file
 * manages is sent whole: a list or field the file leaves out is cleared, as a PUT did.
 */
function patchBody(d: Item, live: Item): Row {
  const have = digests(live);
  const want = (d.config ?? {}) as Row;
  const config: Row = {};
  for (const [k, v] of Object.entries(want)) if (have[k] !== sha(v)) config[k] = v;
  for (const k of Object.keys(have)) if (!(k in want)) config[k] = null;
  const body: Row = {
    ...without(d, "catalogId", "config", "delivery", "property"),
    events: d.events ?? [],
    fieldMap: d.fieldMap ?? {},
    eventMap: d.eventMap ?? {},
    propertyIds: d.propertyIds ?? [],
    environments: d.environments ?? [],
    filter: d.filter ?? null,
    maxAttempts: d.maxAttempts ?? 33,
    maxAgeHours: d.maxAgeHours ?? 24,
    acceptTestEvents: d.acceptTestEvents ?? false,
    requirePurposes: d.requirePurposes ?? [],
    regions: d.regions ?? [],
  };
  if (Object.keys(config).length) body.config = config;
  const dl = delivery(d.delivery);
  if (dl) body.delivery = dl;
  return body;
}

export const kind = rest("destinations", {
  async list(ctx) {
    return rowsOf(await ctx.call("GET", "destinations")).map((r) => {
      const dl = delivery(r.delivery);
      return { ...r, name: String(r.name ?? r.id), config: digests(r), ...(dl ? { delivery: dl } : {}) };
    });
  },
  update: async (ctx, d, l) =>
    void (await ctx.call("PATCH", `destinations/${enc(String(l.id))}`, patchBody(d, l))),
  view(d) {
    // the API stores and answers the canonical catalog id, so an alias in the file must not plan an update
    const id = typeof d.catalogId === "string" ? canonicalCatalogId(d.catalogId) : d.catalogId;
    const dl = delivery(d.delivery);
    const regions = Array.isArray(d.regions)
      ? { regions: d.regions.map((x) => String(x).trim().toUpperCase()) }
      : {};
    const c = d.config;
    const base = { ...d, catalogId: id, ...regions, ...(dl ? { delivery: dl } : {}) };
    if (!c || typeof c !== "object") return base;
    return {
      ...base,
      config: Object.fromEntries(Object.entries(c).map(([k, v]) => [k, sha(v)])),
    };
  },
}) satisfies Adapter;

/** JSON Schema of the `destinations` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  items: {
    type: "object",
    required: ["name", "catalogId"],
    properties: {
      name: {
        $ref: "#/$defs/name",
      },
      catalogId: {
        type: "string",
      },
      config: {
        type: "object",
        description:
          "Fields named like secrets (apiKey, token, secret, password...) must be a secret reference. A number is allowed for an integer key (pixel_id: 123456). An update sends only the keys that changed; a key the file no longer has is removed.",
        additionalProperties: true,
      },
      enabled: {
        type: "boolean",
      },
      propertyIds: {
        type: "array",
        items: { type: "string", format: "uuid" },
        maxItems: 50,
        description:
          "Only events of these properties (ids of the organization) are delivered; omitted or empty = every property.",
      },
      environments: {
        type: "array",
        items: { type: "string", enum: ["dev", "staging", "prod"] },
        maxItems: 3,
        description:
          "Only events of properties in these environments are delivered; omitted or empty = every environment.",
      },
      filter: {
        type: "object",
        additionalProperties: true,
        description:
          'A condition over the event (at most 4096 bytes): {path, eq|ne|exists|absent|gt|lt|in|contains}, {not}, {all: []}, {any: []} or {audience: "<audience id or name>"}. Paths read name, property_id, subject, attributes, context and traits. An event that fails it is logged as filtered.',
      },
      acceptTestEvents: {
        type: "boolean",
        description:
          "Also receive test events (X-Bivrotha-Test). Default false. An ads destination then needs the vendor's test code in config (test_event_code, test_id or validate_only).",
      },
      requirePurposes: {
        type: "array",
        items: { type: "string" },
        maxItems: 10,
        description:
          "Purposes the person must hold besides the catalog purpose (e.g. personalization); otherwise the delivery is skipped_consent.",
      },
      regions: {
        type: "array",
        items: { type: "string" },
        maxItems: 50,
        description:
          "Only people in these regions (DE, US-CA, EU, EEA, UK); omitted or empty = everywhere.",
      },
      delivery: {
        type: "object",
        additionalProperties: false,
        description: "Batch size, request rate and ordering; see guides/delivery-guarantees.",
        properties: {
          maxBatch: { type: "integer", minimum: 1, description: "Events per request, at most the catalog entry's limits.maxBatch (default 1)." },
          maxPerSecond: { type: "number", minimum: 0, description: "Requests per second at most; 0 = no limit." },
          ordering: { type: "string", enum: ["none", "per_subject"], description: "per_subject: one person's events oldest first." },
        },
      },
      maxAttempts: {
        type: "integer",
        minimum: 1,
        maximum: 64,
        description: "Failed attempts before a delivery is dead-lettered (default 33).",
      },
      maxAgeHours: {
        type: "integer",
        minimum: 1,
        maximum: 168,
        description: "Hours a delivery is retried after it was queued (default 24).",
      },
    },
  },
};
