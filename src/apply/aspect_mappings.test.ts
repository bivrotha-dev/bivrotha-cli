import { describe, expect, it } from "vitest";
import { adapters, type Ctx, type Item } from "./kinds.ts";
import { plan } from "./plan.ts";

/** What GET /aspects/mappings answers once the mapping below was applied. */
const live = {
  event: "listing_created",
  sourcePath: "/shipMode",
  aspect: "marketplace_seller.fulfilment_method",
  valueMap: { self: "self_ship", drop: "dropship" },
  unit: null,
  updatedAt: "2026-12-19T00:00:00.000Z",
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

const a = adapters.aspectMappings;
const file = {
  event: "listing_created",
  sourcePath: "/shipMode",
  aspect: "marketplace_seller.fulfilment_method",
  valueMap: { drop: "dropship", self: "self_ship" },
} as unknown as Item;

describe("aspectMappings (PF-52)", () => {
  it("one create, then no change once the mapping exists", async () => {
    const empty = fake([]);
    const first = plan({ aspectMappings: [file] }, { aspectMappings: await a.list(empty.ctx, []) });
    expect(first.map((c) => c.op)).toEqual(["create"]);
    await a.create(empty.ctx, { ...file, name: "x" } as Item);
    expect(empty.calls.at(-1)).toMatchObject({
      method: "PUT",
      path: "aspects/mappings",
      body: {
        event: "listing_created",
        sourcePath: "/shipMode",
        aspect: "marketplace_seller.fulfilment_method",
        valueMap: { drop: "dropship", self: "self_ship" },
        unit: null,
      },
    });
    const now = fake([live]);
    const rows = await a.list(now.ctx, [file]);
    expect(plan({ aspectMappings: [file] }, { aspectMappings: rows })).toEqual([]);
  });

  it("a changed value map is an update; a dropped mapping is a delete naming all three fields", async () => {
    const { ctx, calls } = fake([live]);
    const rows = await a.list(ctx, []);
    const changed = { ...file, valueMap: { self: "dropship" } } as unknown as Item;
    expect(plan({ aspectMappings: [changed] }, { aspectMappings: rows }).map((c) => c.op)).toEqual([
      "update",
    ]);
    expect(plan({ aspectMappings: [] }, { aspectMappings: rows }, true).map((c) => c.op)).toEqual([
      "delete",
    ]);
    await a.remove(ctx, rows[0] as Item);
    expect(calls.at(-1)).toMatchObject({
      method: "DELETE",
      path: "aspects/mappings?event=listing_created&sourcePath=%2FshipMode&aspect=marketplace_seller.fulfilment_method",
    });
  });

  it("the same field can feed two aspects and two events can feed one", async () => {
    const other = { ...live, aspect: "marketplace_seller.seller_type" };
    const star = { ...live, event: "*" };
    const { ctx } = fake([live, other, star]);
    const rows = await a.list(ctx, []);
    expect(new Set(rows.map((r) => r.name)).size).toBe(3);
  });

  it("an item without event, sourcePath or aspect is refused", () => {
    for (const f of ["event", "sourcePath", "aspect"]) {
      const raw: Record<string, unknown> = { ...file };
      delete raw[f];
      expect(() => a.check?.(raw)).toThrow(new RegExp(f));
    }
  });
});
