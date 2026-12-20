import type { Adapter, Ctx, Item } from "./_lib.ts";

/** Position in the apply order (right after the event retention policies). A new kind picks a free number. */
export const order = 226;

/** The stores PUT /retention/stores accepts (GET /retention/stores answers the ranges). */
const STORES = [
  "known_profiles_inactive",
  "traits",
  "vault_identifiers",
  "consent_receipts_after_data",
  "delivery_logs",
  "debugger_traces",
  "request_log",
  "quarantined_events",
  "journey_sends",
  "guest_profiles",
];

interface Row {
  store?: string;
  days?: number | null;
  configurable?: boolean;
  minDays?: number;
  maxDays?: number;
}
/** GET /retention/stores once per plan: every store with its range and the org's setting. */
const listed = new WeakMap<Ctx, Promise<Row[]>>();
const read = (ctx: Ctx): Promise<Row[]> => {
  let p = listed.get(ctx);
  if (!p) {
    p = ctx
      .call("GET", "retention/stores")
      .then((j) => ((j as { stores?: Row[] } | null)?.stores ?? []) as Row[]);
    listed.set(ctx, p);
  }
  return p;
};

const put = async (ctx: Ctx, d: Item) =>
  void (await ctx.call("PUT", "retention/stores", {
    orgId: ctx.org,
    store: d.store,
    days: d.days,
  }));

// CS-52: retention per store, next to the event policies. An item sets one store's days; a store
// that is not listed keeps its default, and --prune resets a store that is set but no longer listed.
export const kind = {
  key: (i) => String(i.store),
  label: (i) => String(i.store ?? ""),
  compare: ["days"],
  check(raw) {
    const store = String(raw.store ?? "");
    if (!STORES.includes(store))
      throw new Error(`storeRetention "${store}": store must be one of ${STORES.join(", ")}`);
    const days = raw.days;
    if (!(typeof days === "number" && Number.isInteger(days) && days >= 0))
      throw new Error(`storeRetention "${store}": days must be a whole number, 0 or more`);
  },
  async list(ctx, desired) {
    const rows = await read(ctx);
    // The API's own refusal (422 days_out_of_range), at plan time.
    for (const d of desired) {
      const r = rows.find((x) => x.store === d.store);
      if (r?.minDays !== undefined && r.maxDays !== undefined && r.configurable !== false) {
        const days = Number(d.days);
        if (days < r.minDays || days > r.maxDays)
          throw new Error(
            `storeRetention "${d.name}": days_out_of_range: ${String(d.store)} takes ${r.minDays} to ${r.maxDays} days`,
          );
      }
    }
    return rows
      .filter((r) => r.configurable !== false && typeof r.days === "number")
      .map((r) => ({ ...r, name: String(r.store) }));
  },
  create: put,
  update: put,
  /** Back to the store's default. */
  remove: async (ctx, l) =>
    void (await ctx.call("PUT", "retention/stores", {
      orgId: ctx.org,
      store: l.store,
      days: null,
    })),
} satisfies Adapter;

/** JSON Schema of the `storeRetention` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Retention per store, next to the event policies (CS-52): PUT /retention/stores per item. A store that is not listed keeps its default (GET /retention/stores: defaultDays, minDays, maxDays); more days than the default needs the Extended retention plan feature. An item is identified by its store; `days` is the only field compared.",
  items: {
    type: "object",
    required: ["store", "days"],
    additionalProperties: false,
    properties: {
      name: {
        type: "string",
        description: "Display name in the plan; defaults to the store.",
      },
      store: {
        type: "string",
        enum: STORES,
      },
      days: {
        type: "integer",
        minimum: 0,
      },
    },
  },
};
