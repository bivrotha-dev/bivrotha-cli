import { describe, expect, it } from "vitest";
import { adapters, type Ctx, type Item } from "./kinds.ts";
import { plan } from "./plan.ts";

const VOCAB = {
  events: [
    { name: "page_view" },
    { name: "listing_created", pack: "marketplace" },
    { name: "listing_ended", pack: "marketplace" },
    { name: "app_opened", pack: "app_lifecycle" },
  ],
};

function fake(registered: string[]) {
  const calls: { method: string; path: string }[] = [];
  const answers: Record<string, unknown> = {
    "GET events/vocabulary?version=v1": VOCAB,
    "GET schemas": registered.map((eventName) => ({ eventName })),
  };
  const ctx: Ctx = {
    props: new Map(),
    call: async (method, path) => {
      calls.push({ method, path });
      return answers[`${method} ${path}`] ?? null;
    },
  };
  return { ctx, calls };
}

describe("vocabulary kind (EV-47)", () => {
  it("a pack is installed once the org has a schema for each of its events", async () => {
    const d = { name: "default", packs: ["marketplace", "app_lifecycle"] } as Item;
    const half = fake(["listing_created", "app_opened"]);
    const live = await adapters.vocabulary.list(half.ctx, [d]);
    expect(live).toEqual([{ name: "default", version: "v1", packs: ["app_lifecycle"] }]);
    expect(plan({ vocabulary: [d] }, { vocabulary: live }).length).toBe(1);

    const all = fake(["listing_created", "listing_ended", "app_opened"]);
    const done = await adapters.vocabulary.list(all.ctx, [d]);
    expect(plan({ vocabulary: [d] }, { vocabulary: done })).toEqual([]);
  });

  it("update installs only the packs that are not installed; create installs all", async () => {
    const { ctx, calls } = fake([]);
    const d = { name: "default", packs: ["marketplace", "app_lifecycle"], merge: true } as Item;
    await adapters.vocabulary.update(ctx, d, { name: "default", packs: ["app_lifecycle"] });
    expect(calls).toEqual([
      { method: "POST", path: "schemas/vocabulary?version=v1&pack=marketplace&merge=true" },
    ]);
    calls.length = 0;
    await adapters.vocabulary.create(ctx, { name: "default", version: "v1", packs: ["core"] });
    expect(calls).toEqual([{ method: "POST", path: "schemas/vocabulary?version=v1&pack=core" }]);
  });

  it("no vocabulary key in the file reads nothing and changes nothing", async () => {
    const { ctx, calls } = fake([]);
    expect(await adapters.vocabulary.list(ctx, [])).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("needs a list of pack names", () => {
    expect(() => adapters.vocabulary.check?.({ packs: [] })).toThrow(/list of pack names/);
    expect(() => adapters.vocabulary.check?.({})).toThrow(/list of pack names/);
    expect(() => adapters.vocabulary.check?.({ packs: ["marketplace"] })).not.toThrow();
  });
});
