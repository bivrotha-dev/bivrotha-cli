import { describe, expect, it } from "vitest";
import {
  arrangeAudiences,
  hasNameRefs,
  orderAudiences,
  readsOf,
  resolveNames,
} from "./audienceRefs.ts";
import type { Ctx, Item } from "./kinds.ts";
import { adapters } from "./kinds.ts";
import { plan } from "./plan.ts";

const reads = (name: string, ...of: string[]): Item => ({
  name,
  definition: {
    version: 2,
    root: {
      op: "and",
      children: of.map((n) => ({
        op: "not",
        child: { op: "leaf", predicate: { type: "audience", name: n } },
      })),
    },
  },
});

describe("audiences that read audiences in the config file (AJ-7)", () => {
  it("finds the names an item reads", () => {
    expect(readsOf(reads("a", "staff", "test", "staff"))).toEqual(["staff", "test"]);
    expect(hasNameRefs(reads("a"))).toBe(false);
  });

  it("applies the audiences a file reads first, whatever the file order", () => {
    const items = [reads("c", "b"), reads("b", "a"), reads("a"), reads("d", "elsewhere")];
    expect(orderAudiences(items).map((i) => i.name)).toEqual(["a", "b", "c", "d"]);
  });

  it("refuses a loop and names the chain", () => {
    expect(() => orderAudiences([reads("a", "b"), reads("b", "a")])).toThrow(/a -> b -> a/);
    expect(() => orderAudiences([reads("a", "a")])).toThrow(/a -> a/);
  });

  it("turns a name into the id, keeps member, and reports the names it cannot find", () => {
    const d: Item = {
      name: "x",
      definition: {
        root: { op: "leaf", predicate: { type: "audience", name: "staff", member: false } },
      },
    };
    const r = resolveNames(d, new Map([["staff", "id-1"]]));
    expect(r.item.definition).toEqual({
      root: { op: "leaf", predicate: { type: "audience", id: "id-1", member: false } },
    });
    expect(r.unresolved).toEqual([]);
    expect(resolveNames(d, new Map()).unresolved).toEqual(["staff"]);
  });

  it("plan creates the read audience before the one that reads it, and shows no change once in sync", () => {
    const desired = {
      audiences: [reads("b", "staff"), { name: "staff", definition: { version: 2 } }],
    };
    const first = plan(desired, { audiences: [] });
    expect(first.map((c) => c.name)).toEqual(["staff", "b"]);
    const live = {
      audiences: [
        { name: "staff", id: "id-1", definition: { version: 2 } },
        {
          name: "b",
          id: "id-2",
          definition: {
            version: 2,
            root: {
              op: "and",
              children: [
                { op: "not", child: { op: "leaf", predicate: { type: "audience", id: "id-1" } } },
              ],
            },
          },
        },
      ],
    };
    expect(plan(desired, live)).toEqual([]);
    expect(arrangeAudiences(desired.audiences, live.audiences)[0]?.name).toBe("staff");
  });

  it("the audiences adapter resolves a name when it writes, and cannot join an atomic apply", async () => {
    const calls: { method: string; path: string; body?: unknown }[] = [];
    const ctx: Ctx = {
      props: new Map(),
      call: async (method, path, body) => {
        calls.push({ method, path, body });
        return method === "GET" ? [{ name: "staff", id: "id-1" }] : null;
      },
    };
    const a = adapters.audiences;
    await a.create(ctx, reads("b", "staff"));
    const post = calls.find((c) => c.method === "POST");
    expect(JSON.stringify(post?.body)).toContain('"id":"id-1"');
    expect(JSON.stringify(post?.body)).not.toContain('"name":"staff"');
    expect(a.request?.(ctx, "create", reads("b", "staff"), undefined)).toBeNull();
    await expect(a.create(ctx, reads("c", "nobody"))).rejects.toThrow(/no audience named "nobody"/);
  });

  it("a name that is neither in the file nor live is one error, before any write", () => {
    const desired = { audiences: [reads("b", "nobody"), reads("c", "b")] };
    expect(() => plan(desired, { audiences: [] })).toThrow(
      /neither in the file nor live: "b": "nobody"$/,
    );
  });
});
