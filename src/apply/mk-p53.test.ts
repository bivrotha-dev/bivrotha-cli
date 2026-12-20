import { describe, expect, it } from "vitest";
import type { Ctx, Item } from "./kinds/_lib.ts";
import { kind } from "./kinds/computedTraitSets.ts";

// MK-92: `computedTraitSets` installs the named sets with merge and counts a set as installed only
// when the org has every trait of it.
const ctxOf = (sets: unknown[]) => {
  const calls: { method: string; path: string }[] = [];
  const ctx = {
    props: new Map(),
    call: async (method: string, path: string) => {
      calls.push({ method, path });
      return method === "GET" ? sets : {};
    },
  } as Ctx;
  return { ctx, calls };
};
const set = (name: string, installedVersion: number | null, installedTraits: number) => ({
  name,
  version: 2,
  traits: ["a", "b", "c"],
  installedVersion,
  installedTraits,
});

describe("computedTraitSets (MK-92)", () => {
  it("lists only complete installs, with the installed version", async () => {
    const { ctx } = ctxOf([set("listing_priors", 1, 3), set("conversation_signals", 1, 2)]);
    const live = await kind.list(ctx, [{ name: "listing_priors", version: 1 } as Item]);
    expect(live).toEqual([{ name: "listing_priors", version: 1 }]);
  });

  it("a file without a version follows the newest, so an older install is in sync", async () => {
    const { ctx } = ctxOf([set("listing_priors", 1, 3)]);
    const live = await kind.list(ctx, [{ name: "listing_priors" } as Item]);
    expect(live).toEqual([{ name: "listing_priors", version: 2 }]);
  });

  it("a set the org has not installed is not listed", async () => {
    const { ctx } = ctxOf([set("listing_priors", null, 0)]);
    expect(await kind.list(ctx, [{ name: "listing_priors" } as Item])).toEqual([]);
  });

  it("create and update post the install with merge, and the version when named", async () => {
    const { ctx, calls } = ctxOf([]);
    await kind.create(ctx, { name: "listing_priors" } as Item);
    await kind.update(ctx, { name: "conversation_signals", version: 1 } as Item, {} as Item);
    expect(calls).toEqual([
      { method: "POST", path: "computed-traits/sets/listing_priors?merge=true" },
      { method: "POST", path: "computed-traits/sets/conversation_signals?merge=true&version=1" },
    ]);
  });
});
