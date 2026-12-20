import { describe, expect, it } from "vitest";
import { adapters, type Ctx, type Item } from "./kinds.ts";
import { plan } from "./plan.ts";

const live = {
  signalWeights: {
    taste: { item_viewed: 1, item_saved: 2 },
    popularity: { item_viewed: 1, offer_made: 10 },
    learned: { item_viewed: 1 },
  },
  defaults: {
    taste: { item_viewed: 1, item_saved: 2 },
    popularity: { item_viewed: 1, offer_made: 3 },
    learned: { item_viewed: 1 },
  },
  sizeSystem: null,
  halfLifeDays: 7,
};

function fake() {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const ctx: Ctx = {
    org: "o1",
    props: new Map(),
    call: async (method, path, body) => {
      calls.push({ method, path, body });
      return method === "GET" ? live : null;
    },
  };
  return { ctx, calls };
}
const a = adapters.recommend_settings;

describe("recommend_settings (MK-45)", () => {
  it("lists only what the org changed, so a file that names the changes is in sync", async () => {
    const { ctx } = fake();
    const rows = await a.list(ctx, []);
    expect(rows).toEqual([
      {
        name: "default",
        signalWeights: { popularity: { offer_made: 10 } },
        sizeSystem: null,
        halfLifeDays: 7,
        impressionMemory: false,
      },
    ]);
    const d = { name: "default", signalWeights: { popularity: { offer_made: 10 } } } as Item;
    expect(plan({ recommend_settings: [d] }, { recommend_settings: rows })).toEqual([]);
  });

  it("spelling a default out is still in sync; a different value is an update", async () => {
    const { ctx } = fake();
    const spelled = {
      name: "default",
      signalWeights: { popularity: { offer_made: 10, item_viewed: 1 }, taste: { item_saved: 2 } },
    } as Item;
    const rows = await a.list(ctx, [spelled]);
    expect(plan({ recommend_settings: [spelled] }, { recommend_settings: rows })).toEqual([]);
    const other = { name: "default", signalWeights: { popularity: { offer_made: 4 } } } as Item;
    const changes = plan(
      { recommend_settings: [other] },
      { recommend_settings: await a.list(ctx, [other]) },
    );
    expect(changes.map((c) => c.op)).toEqual(["update"]);
  });

  it("PUT sets what the file names and resets what it drops", async () => {
    const { ctx, calls } = fake();
    const rows = await a.list(ctx, []);
    const d = {
      name: "default",
      signalWeights: { taste: { item_saved: 5 } },
      sizeSystem: "US",
    } as Item;
    await a.update(ctx, d, rows[0] as Item);
    expect(calls.at(-1)).toEqual({
      method: "PUT",
      path: "recommend/settings",
      body: {
        orgId: "o1",
        signalWeights: { taste: { item_saved: 5 }, popularity: { offer_made: null } },
        sizeSystem: "US",
        halfLifeDays: null,
        impressionMemory: false,
      },
    });
  });

  it("refuses an unknown consumer, an unknown event and a weight out of range", () => {
    const bad = (signalWeights: unknown, halfLifeDays?: unknown) => () =>
      a.check?.({ name: "default", signalWeights, halfLifeDays });
    expect(bad({ trending: {} })).toThrow(/not a consumer/);
    expect(bad({ taste: { page_view: 1 } })).toThrow(/not an event with a weight/);
    expect(bad({ taste: { item_saved: 21 } })).toThrow(/0 to 20/);
    expect(bad({}, 0)).toThrow(/halfLifeDays/);
    expect(bad({ taste: { item_saved: 20 } }, 365)).not.toThrow();
  });
});
