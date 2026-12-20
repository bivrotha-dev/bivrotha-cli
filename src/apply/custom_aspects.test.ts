import { describe, expect, it } from "vitest";
import { adapters, type Ctx, type Item } from "./kinds.ts";
import { plan } from "./plan.ts";

/** What GET /aspects/custom answers once the aspect below was applied (the API's defaults filled in). */
const live = {
  key: "x.marketplaces_connected",
  label: "Marketplaces connected",
  description: "",
  type: "integer",
  values: null,
  unit: null,
  cardinality: "one",
  pii: "none",
  sensitivity: "standard",
  category: null,
  explicitConsent: false,
  sources: ["observed"],
  halfLifeDays: 30,
  purposes: ["analytics", "personalization_site", "measurement"],
  relations: [
    { type: "correlates_with", to: "marketplace_seller.other_sales_channels", weight: 0.6 },
  ],
  inferable: true,
  createdAt: "2026-12-19T00:00:00Z",
  updatedAt: "2026-12-19T00:00:00Z",
};

function fake(items: unknown[]) {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const ctx: Ctx = {
    org: "o1",
    props: new Map(),
    call: async (method, path, body) => {
      calls.push({ method, path, body });
      return method === "GET" ? { items, nextCursor: null } : null;
    },
  };
  return { ctx, calls };
}

const a = adapters.customAspects;
const file = {
  name: "x.marketplaces_connected",
  label: "Marketplaces connected",
  type: "integer",
  halfLifeDays: 30,
  relations: [
    { type: "correlates_with", to: "marketplace_seller.other_sales_channels", weight: 0.6 },
  ],
} as Item;

describe("customAspects (PF-47)", () => {
  it("one create, then no change once the aspect exists", async () => {
    const empty = fake([]);
    const first = plan({ customAspects: [file] }, { customAspects: await a.list(empty.ctx, []) });
    expect(first.map((c) => c.op)).toEqual(["create"]);
    await a.create(empty.ctx, file);
    expect(empty.calls.at(-1)).toMatchObject({
      method: "PUT",
      path: "aspects/custom/x.marketplaces_connected",
      body: { label: "Marketplaces connected", type: "integer", halfLifeDays: 30 },
    });

    const now = fake([live]);
    const rows = await a.list(now.ctx, [file]);
    expect(plan({ customAspects: [file] }, { customAspects: rows })).toEqual([]);
  });

  it("a changed half-life is an update; a dropped aspect is a delete", async () => {
    const { ctx, calls } = fake([live]);
    const rows = await a.list(ctx, []);
    const changed = { ...file, halfLifeDays: 7 } as Item;
    expect(plan({ customAspects: [changed] }, { customAspects: rows }).map((c) => c.op)).toEqual([
      "update",
    ]);
    const gone = plan({ customAspects: [] }, { customAspects: rows }, true);
    expect(gone.map((c) => c.op)).toEqual(["delete"]);
    await a.remove(ctx, rows[0] as Item);
    expect(calls.at(-1)).toMatchObject({
      method: "DELETE",
      path: "aspects/custom/x.marketplaces_connected",
    });
  });

  it("the order of values, sources, purposes and relations does not matter", async () => {
    const tier = {
      ...live,
      key: "x.seller_tier",
      type: "enum",
      values: ["scale", "starter"],
      relations: [],
      halfLifeDays: null,
      purposes: ["personalization_site", "analytics"],
    };
    const { ctx } = fake([tier]);
    const d = {
      name: "x.seller_tier",
      label: "Marketplaces connected",
      type: "enum",
      values: ["starter", "scale"],
      purposes: ["analytics", "personalization_site"],
    } as Item;
    expect(plan({ customAspects: [d] }, { customAspects: await a.list(ctx, [d]) })).toEqual([]);
  });
});
