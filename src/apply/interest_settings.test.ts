import { describe, expect, it } from "vitest";
import { adapters, type Ctx, type Item } from "./kinds.ts";
import { plan } from "./plan.ts";

const live = {
  eventWeights: { item_viewed: 1, offer_made: 5 },
  defaultEventWeight: 1,
  halfLifeDays: { era: 365 },
  defaultPrivateHalfLifeDays: 90,
  purchaseEvents: ["purchase"],
  afterPurchase: [],
  defaultAfterPurchase: "boost",
  interestAttributes: [{ attribute: "category" }, { attribute: "brand" }],
  formula: "ignored",
  updatedAt: null,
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
const a = adapters.interestSettings;
const profile = adapters.profileChanges;

describe("interestSettings (PF-33, PF-34, PF-37)", () => {
  it("a file that names the stored values is in sync, a partial file is too", async () => {
    const { ctx } = fake();
    const rows = await a.list(ctx, []);
    const d = {
      name: "default",
      eventWeights: { item_viewed: 1, offer_made: 5 },
      halfLifeDays: { era: 365 },
    } as Item;
    expect(plan({ interestSettings: [d] }, { interestSettings: rows })).toEqual([]);
    const other = { name: "default", eventWeights: { offer_made: 6 } } as Item;
    expect(
      plan({ interestSettings: [other] }, { interestSettings: rows }).map((c) => c.op),
    ).toEqual(["update"]);
  });

  it("PUT sets what the file names, restores the rest and removes the keys it drops", async () => {
    const { ctx, calls } = fake();
    await a.update(
      ctx,
      {
        name: "default",
        eventWeights: { offer_made: 8 },
        afterPurchase: [{ node: "private/category/coat", mode: "satisfied", days: 30 }],
      } as Item,
      {} as Item,
    );
    const put = calls.find((c) => c.method === "PUT");
    expect(put?.path).toBe("interests/settings?orgId=o1");
    expect(put?.body).toMatchObject({
      eventWeights: { item_viewed: null, offer_made: 8 },
      halfLifeDays: { era: null },
      defaultEventWeight: null,
      purchaseEvents: null,
      interestAttributes: null,
      afterPurchase: [{ node: "private/category/coat", mode: "satisfied", days: 30 }],
    });
  });

  it("refuses what the API would", () => {
    const bad = (raw: Record<string, unknown>) => () => a.check?.(raw);
    expect(bad({ eventWeights: { x: 21 } })).toThrow(/eventWeights.x/);
    expect(bad({ halfLifeDays: { era: 0 } })).toThrow(/halfLifeDays.era/);
    expect(bad({ afterPurchase: [{ node: "n", mode: "satisfied" }] })).toThrow(/days/);
    expect(bad({ afterPurchase: [{ node: "n", mode: "neutral", days: 3 }] })).toThrow(/days/);
    expect(bad({ interestAttributes: [{ attribute: "x", kind: "size" }] })).toThrow(/size/);
    expect(bad({ interestAttributes: [{ attribute: "p", bands: [5, 1] }] })).toThrow(/bands/);
    expect(
      bad({ interestAttributes: Array.from({ length: 13 }, (_, i) => ({ attribute: `a${i}` })) }),
    ).toThrow(/12/);
    expect(bad({ defaultAfterPurchase: "satisfied" })).toThrow(/boost or neutral/);
    expect(bad({ eventWeights: { offer_made: 5 }, purchaseEvents: ["purchase"] })).not.toThrow();
  });
});

describe("profileChanges rules (PF-106)", () => {
  it("scoreDeltas is the shorthand for models.<m>.scoreDelta, in sync with the live models", async () => {
    const ctx: Ctx = {
      org: "o1",
      props: new Map(),
      call: async () => ({
        interestThreshold: 0.5,
        models: { churn: { scoreDelta: 0.05, bands: [0.3] } },
        interestRules: [],
        kindsDisabled: ["b_kind", "a_kind"],
      }),
    };
    const rows = await profile.list(ctx, []);
    const d = {
      name: "default",
      models: { churn: { bands: [0.3] } },
      scoreDeltas: { churn: 0.05 },
      kindsDisabled: ["a_kind", "b_kind", "a_kind"],
    } as Item;
    const want = profile.view?.(d) ?? d;
    expect(want.models).toEqual({ churn: { bands: [0.3], scoreDelta: 0.05 } });
    expect(want.kindsDisabled).toEqual(["a_kind", "b_kind"]);
    expect(rows[0]?.interestRules).toEqual([]);
  });

  it("checks rules, deltas and kinds", () => {
    const bad = (raw: Record<string, unknown>) => () => profile.check?.(raw);
    expect(bad({ interestRules: [{ prefix: "Private", threshold: 0.3 }] })).toThrow(/prefix/);
    expect(bad({ interestRules: [{ prefix: "a/", threshold: 2 }] })).toThrow(/threshold/);
    expect(
      bad({
        interestRules: [
          { prefix: "a/", threshold: 0.3 },
          { prefix: "a/", threshold: null },
        ],
      }),
    ).toThrow(/twice/);
    expect(bad({ interestRules: [{ prefix: "a/", threshold: null }] })).not.toThrow();
    expect(bad({ scoreDeltas: { churn: 0 } })).toThrow(/scoreDeltas.churn/);
    expect(bad({ kindsDisabled: "interest_dropped" })).toThrow(/kindsDisabled/);
  });
});
