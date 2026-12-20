import { describe, expect, it } from "vitest";
import { parseArgs } from "../args.ts";
import type { Client } from "../http.ts";
import { RESOURCES, runResource } from "../resources.ts";

const run = async (argv: string[], reply: unknown = null) => {
  const calls: unknown[][] = [];
  const c = {
    ctx: { org: "o1" },
    mgmt: async (...a: unknown[]) => {
      calls.push(a);
      return reply;
    },
  };
  const r = RESOURCES.find((x) => x.name === argv[0]);
  if (!r) throw new Error(`no resource ${argv[0]}`);
  const out = await runResource(c as unknown as Client, r, parseArgs(argv));
  return { calls, out };
};

describe("catalog-items patch (RC-24)", () => {
  it("PATCHes one item with null kept as null and sums the answer", async () => {
    const { calls, out } = await run(
      ["catalog-items", "patch", "--catalog", "shop", "--data", '{"id":"a","brand":null}'],
      { updated: 1, notFound: ["z"] },
    );
    expect(calls[0]).toEqual([
      "PATCH",
      "catalogs/items",
      { body: { catalog: "shop", items: [{ id: "a", brand: null }] } },
    ]);
    expect(out).toEqual({ catalog: "shop", updated: 1, notFound: ["z"] });
  });

  it("an item without an id is a usage error", async () => {
    await expect(run(["catalog-items", "patch", "--data", '{"price":1}'])).rejects.toThrow(
      /catalog-items patch/,
    );
  });
});

describe("catalog-items actions (MK-20)", () => {
  it("--kind actions goes in the PUT body beside the catalog, not in the item", async () => {
    const { calls } = await run([
      "catalog-items",
      "create",
      "--catalog",
      "next",
      "--kind",
      "actions",
      "--data",
      '{"id":"a","title":"A","goal":"sale"}',
    ]);
    expect(calls[0]?.[0]).toBe("PUT");
    expect(calls[0]?.[1]).toBe("catalogs/items");
    expect((calls[0]?.[2] as { body: unknown })?.body).toEqual({
      catalog: "next",
      kind: "actions",
      items: [{ id: "a", title: "A", goal: "sale" }],
    });
  });

  it("actions reads GET /catalogs/actions for the catalog", async () => {
    const reply = { catalog: "next", kind: "actions", actions: [] };
    const { calls, out } = await run(["catalog-items", "actions", "--catalog", "next"], reply);
    expect(calls[0]).toEqual(["GET", "catalogs/actions", { query: { catalog: "next" } }]);
    expect(out).toEqual(reply);
  });
});

describe("catalog-imports (RC-27)", () => {
  it("create posts the url, catalog and options", async () => {
    const { calls } = await run([
      "catalog-imports",
      "create",
      "--url",
      "https://f.example/a.ndjson.gz",
      "--mode",
      "replace",
      "--max-rejects",
      "3",
    ]);
    expect(calls[0]).toEqual([
      "POST",
      "catalogs/items/import",
      {
        body: {
          url: "https://f.example/a.ndjson.gz",
          catalog: "default",
          mode: "replace",
          maxRejects: 3,
        },
      },
    ]);
  });

  it("create without --url, and rejects without an id, are usage errors", async () => {
    await expect(run(["catalog-imports", "create"])).rejects.toThrow(/--url/);
    await expect(run(["catalog-imports", "rejects"])).rejects.toThrow(/rejects <id>/);
  });

  it("rejects reads the reject file of the import", async () => {
    const { calls } = await run(["catalog-imports", "rejects", "j1"]);
    expect(calls[0]).toEqual(["GET", "catalogs/items/import/rejects", { query: { id: "j1" } }]);
  });

  it("rejects prints a one-line file as the same NDJSON line", async () => {
    const { out } = await run(["catalog-imports", "rejects", "j1"], {
      line: 3,
      reason: "x",
      raw: "",
    });
    expect(out).toBe('{"line":3,"reason":"x","raw":""}');
  });
});
