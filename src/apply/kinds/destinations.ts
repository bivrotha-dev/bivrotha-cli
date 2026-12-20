import { canonicalCatalogId } from "../../catalog-ids.generated.ts";
import { type Adapter, enc, type Item, rest, rowsOf, sha, without } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 30;

/** Defaults of the health thresholds (IN-17), so a file that names one compares equal to what the API answers. */
const HEALTH_DEFAULTS = { failingAfter: 20, pauseAfter: 200, degradedRate: 0.05 };
const THRESHOLDS = Object.keys(HEALTH_DEFAULTS);

type Row = Record<string, unknown>;

/** The delivery policy with its defaults, so a file that names part of it compares equal to what the API answers. */
const delivery = (v: unknown): Row | undefined => {
  if (!v || typeof v !== "object") return undefined;
  const d = v as Row;
  return {
    maxBatch: d.maxBatch ?? 1,
    maxPerSecond: d.maxPerSecond ?? 0,
    ordering: d.ordering ?? "none",
  };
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
    // explicit defaults: a file without a `health` block resets the thresholds, as a PUT did
    health: { ...HEALTH_DEFAULTS, ...((d.health as object | undefined) ?? {}) },
  };
  if (Object.keys(config).length) body.config = config;
  const dl = delivery(d.delivery);
  if (dl) body.delivery = dl;
  return body;
}

export const kind = rest("destinations", {
  /** The API answers `health` with its state next to the thresholds; only the thresholds are managed by a file. */
  async list(ctx) {
    return rowsOf(await ctx.call("GET", "destinations")).map((r) => {
      const dl = delivery(r.delivery);
      const h = r.health as Record<string, unknown> | undefined;
      return {
        ...r,
        name: String(r.name ?? r.id),
        config: digests(r),
        ...(dl ? { delivery: dl } : {}),
        ...(h ? { health: Object.fromEntries(THRESHOLDS.map((k) => [k, h[k]])) } : {}),
      };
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
    // the API answers the object entries of `events` as `changeFilters` and keeps the names in `events`
    const rest = Array.isArray(d.events) ? splitEvents(d.events, d.changeFilters) : {};
    const health =
      d.health && typeof d.health === "object"
        ? { health: { ...HEALTH_DEFAULTS, ...(d.health as object) } }
        : {};
    const base = {
      ...d,
      ...rest,
      catalogId: id,
      ...health,
      ...regions,
      ...(dl ? { delivery: dl } : {}),
    };
    if (!c || typeof c !== "object") return base;
    return {
      ...base,
      config: Object.fromEntries(Object.entries(c).map(([k, v]) => [k, sha(v)])),
    };
  },
}) satisfies Adapter;

const path = { type: "string", minLength: 1, maxLength: 256 };
const scalar = { type: ["string", "number", "boolean"] };
const modifiers = {
  default: scalar,
  cast: { type: "string", enum: ["string", "number", "integer", "boolean"] },
  hash: { type: "string", enum: ["sha256", "sha256_normalized"] },
};
const source = {
  from: path,
  value: scalar,
  template: { type: "string", minLength: 1, maxLength: 1024 },
};
const itemRule = {
  oneOf: [
    path,
    { type: "object", properties: { ...source, ...modifiers }, additionalProperties: false },
  ],
};
const fieldRule = {
  oneOf: [
    path,
    {
      type: "object",
      description:
        "Exactly one source: from (a path), value (a constant), template ({{ traits.first_name }}) or each (a list path, with map); default, cast and hash may be added.",
      properties: {
        ...source,
        each: path,
        map: { type: "object", additionalProperties: itemRule },
        ...modifiers,
      },
      additionalProperties: false,
    },
  ],
};
const bodyTree = { type: "object", additionalProperties: true };

function splitEvents(events: unknown[], changeFilters: unknown) {
  const names = events.filter((e) => typeof e === "string");
  const objects = events.filter((e) => e && typeof e === "object");
  const filters = [...(Array.isArray(changeFilters) ? changeFilters : []), ...objects];
  return { events: names, ...(filters.length ? { changeFilters: filters } : {}) };
}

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
      changeFilters: {
        type: "array",
        maxItems: 100,
        description:
          "The object entries of `events` written on their own: {kind, name, key, crosses, direction}.",
        items: {
          type: "object",
          required: ["kind"],
          additionalProperties: false,
          properties: {
            kind: {
              type: "string",
              enum: ["score_moved", "interest_crossed", "preference_changed"],
            },
            name: { type: "string" },
            key: { type: "string" },
            crosses: { type: "number", exclusiveMinimum: 0, maximum: 1 },
            direction: { type: "string", enum: ["up", "down", "either"] },
          },
        },
      },
      events: {
        type: "array",
        maxItems: 100,
        items: {
          anyOf: [
            { type: "string" },
            {
              type: "object",
              required: ["kind"],
              additionalProperties: false,
              properties: {
                kind: {
                  type: "string",
                  enum: ["score_moved", "interest_crossed", "preference_changed"],
                },
                name: { type: "string" },
                key: { type: "string" },
                crosses: { type: "number", exclusiveMinimum: 0, maximum: 1 },
                direction: { type: "string", enum: ["up", "down", "either"] },
              },
            },
          ],
        },
        description:
          "Event names to deliver (a trailing * is a prefix; omitted or empty = every event). A profile change kind named here delivers every change of that kind; an object {kind, name, key, crosses, direction} delivers only the changes that meet it, e.g. {kind: score_moved, name: likely_to_churn, crosses: 0.7}.",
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
      fieldMap: {
        type: "object",
        additionalProperties: fieldRule,
        description: "Delivered attribute -> a source path, or a rule object.",
      },
      eventMap: {
        type: "object",
        additionalProperties: { type: "string" },
        description: "Event name -> the event name delivered.",
      },
      template: {
        type: "object",
        description:
          "The request of an http.template destination; credentials are {{ secret.<name> }} references.",
        required: ["url", "purpose"],
        additionalProperties: false,
        properties: {
          method: { type: "string", enum: ["GET", "POST", "PUT", "PATCH", "DELETE"] },
          url: { type: "string", pattern: "^https://", minLength: 9, maxLength: 2048 },
          headers: { type: "object", additionalProperties: { type: "string", maxLength: 2048 } },
          auth: {
            type: "object",
            required: ["type"],
            additionalProperties: false,
            properties: {
              type: { type: "string", enum: ["none", "bearer", "basic", "header", "query"] },
              token: { type: "string" },
              username: { type: "string" },
              password: { type: "string" },
              name: { type: "string" },
              value: { type: "string" },
            },
          },
          body: bodyTree,
          bodies: { type: "object", additionalProperties: bodyTree },
          batch: {
            type: "object",
            additionalProperties: false,
            properties: {
              size: { type: "integer", minimum: 1, maximum: 1000 },
              key: { type: "string", maxLength: 128 },
            },
          },
          ratePerSec: { type: "number", minimum: 0, maximum: 1000 },
          purpose: { type: "string", minLength: 1, maxLength: 64 },
        },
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
          maxBatch: {
            type: "integer",
            minimum: 1,
            description:
              "Events per request, at most the catalog entry's limits.maxBatch (default 1).",
          },
          maxPerSecond: {
            type: "number",
            minimum: 0,
            description: "Requests per second at most; 0 = no limit.",
          },
          ordering: {
            type: "string",
            enum: ["none", "per_subject"],
            description: "per_subject: one person's events oldest first.",
          },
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
      health: {
        type: "object",
        additionalProperties: false,
        description:
          "When the destination counts as failing and when it pauses (events are then held up to 72 hours instead of dead-lettered). Left out: failingAfter 20, pauseAfter 200, degradedRate 0.05. Warehouse and streaming destinations never pause.",
        properties: {
          failingAfter: { type: "integer", minimum: 1, maximum: 10000 },
          pauseAfter: {
            type: "integer",
            minimum: 0,
            maximum: 100000,
            description: "0 never pauses; at least failingAfter.",
          },
          degradedRate: { type: "number", exclusiveMinimum: 0, maximum: 1 },
        },
      },
      ratePerSec: {
        type: "number",
        minimum: 0,
        maximum: 10000,
        description:
          "Requests per second sent to the destination; 0 or left out is unlimited. Protects one destination from a backlog.",
      },
    },
  },
};
