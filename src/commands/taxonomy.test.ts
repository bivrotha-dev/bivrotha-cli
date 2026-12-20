import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXIT } from "../args.ts";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";
import { interestContextsBody, parseMatch } from "./mappings.ts";

const mem = (): Secrets => ({
  kind: "memory",
  get: () => undefined,
  set: () => {},
  delete: () => {},
});
const deps = {
  env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
  secrets: mem(),
  tty: false,
};

function fake(reply: unknown) {
  const calls: { method: string; url: string; body?: unknown }[] = [];
  const f = (async (url: string, init?: { method?: string; body?: string }) => {
    calls.push({
      method: init?.method ?? "GET",
      url,
      ...(init?.body ? { body: JSON.parse(init.body) } : {}),
    });
    return {
      ok: true,
      status: 200,
      headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
      text: async () => JSON.stringify(reply),
    };
  }) as unknown as typeof fetch;
  return { f, calls };
}
const bv = (argv: string[], f: typeof fetch) => {
  const out: string[] = [];
  return run(
    [...argv, "--json", "--token", "t"],
    { out: (s) => void out.push(s), err: () => {} },
    {
      ...deps,
      fetch: f,
    },
  ).then((code) => ({ code, out: out.join("") }));
};
const file = (name: string, body: unknown) => {
  const p = join(mkdtempSync(join(tmpdir(), "bv-p48-")), name);
  writeFileSync(p, JSON.stringify(body));
  return p;
};

describe("taxonomy (PF-29)", () => {
  it("propose reads nodes from a file or one node from flags", async () => {
    const { f, calls } = fake({ items: [], reviewTargetDays: 5 });
    const nodes = [{ parent: "commerce", label: "Vinyl" }];
    expect((await bv(["taxonomy", "propose", "--file", file("n.json", { nodes })], f)).code).toBe(
      0,
    );
    expect(
      (
        await bv(
          [
            "taxonomy",
            "propose",
            "--parent",
            "commerce",
            "--label",
            "Vinyl",
            "--half-life-days",
            "90",
          ],
          f,
        )
      ).code,
    ).toBe(0);
    expect(calls[0]).toMatchObject({ method: "POST", body: { nodes } });
    expect(new URL(calls[0]?.url ?? "").pathname).toBe("/api/v1/taxonomy/proposals");
    expect(calls[1]?.body).toEqual({
      nodes: [{ parent: "commerce", label: "Vinyl", halfLifeDays: 90 }],
    });
  });

  it("propose refuses an empty file and a missing label", async () => {
    const { f, calls } = fake({});
    expect((await bv(["taxonomy", "propose", "--file", file("e.json", [])], f)).code).toBe(
      EXIT.USAGE,
    );
    expect((await bv(["taxonomy", "propose", "--parent", "commerce"], f)).code).toBe(EXIT.USAGE);
    expect(calls).toHaveLength(0);
  });

  it("proposals filters by state", async () => {
    const { f, calls } = fake({ items: [], nextCursor: null });
    await bv(["taxonomy", "proposals", "--state", "pending"], f);
    expect(new URL(calls[0]?.url ?? "").searchParams.get("state")).toBe("pending");
  });
});

describe("mappings interest-contexts (MK-6)", () => {
  it("builds the PUT body, default being null", () => {
    expect(interestContextsBody("listing_created=sell, sale_recorded=none,x=default")).toEqual({
      interestContexts: { listing_created: "sell", sale_recorded: "none", x: null },
    });
    expect(() => interestContextsBody("a=nope")).toThrow();
  });
});

describe("mappings (PF-29)", () => {
  it("parses --match", () => {
    expect(parseMatch("equals:red")).toEqual({ equals: "red" });
    expect(parseMatch("one_of:a, b")).toEqual({ oneOf: ["a", "b"] });
    expect(parseMatch("prefix:sneak")).toEqual({ prefix: "sneak" });
    expect(() => parseMatch("like:x")).toThrow();
    expect(() => parseMatch("equals:")).toThrow();
  });

  it("put sends match, weight and a value map", async () => {
    const { f, calls } = fake({ id: "1" });
    await bv(
      [
        "mappings",
        "put",
        "--event",
        "e",
        "--source-path",
        "/c",
        "--node",
        "commerce",
        "--match",
        "one_of:a,b",
        "--weight",
        "0.5",
      ],
      f,
    );
    await bv(
      [
        "mappings",
        "put",
        "--event",
        "e",
        "--source-path",
        "/c",
        "--value-map",
        file("v.json", { Clogs: "commerce" }),
      ],
      f,
    );
    expect(calls[0]).toMatchObject({
      method: "PUT",
      body: {
        eventName: "e",
        sourcePath: "/c",
        taxonomyNodeId: "commerce",
        match: { oneOf: ["a", "b"] },
        weight: 0.5,
      },
    });
    expect(calls[1]?.body).toEqual({
      eventName: "e",
      sourcePath: "/c",
      valueMap: { Clogs: "commerce" },
    });
  });

  it("put needs a node or a value map, and match needs a node", async () => {
    const { f, calls } = fake({});
    expect((await bv(["mappings", "put", "--event", "e", "--source-path", "/c"], f)).code).toBe(
      EXIT.USAGE,
    );
    expect(
      (
        await bv(
          [
            "mappings",
            "put",
            "--event",
            "e",
            "--source-path",
            "/c",
            "--value-map",
            file("v.json", {}),
            "--match",
            "equals:x",
          ],
          f,
        )
      ).code,
    ).toBe(EXIT.USAGE);
    expect(calls).toHaveLength(0);
  });

  it("bulk and coverage call their routes", async () => {
    const { f, calls } = fake({ items: [] });
    const rules = [{ match: { prefix: "x" }, taxonomyNodeId: "commerce" }];
    await bv(
      ["mappings", "bulk", "--event", "e", "--source-path", "/c", "--file", file("r.json", rules)],
      f,
    );
    await bv(["mappings", "coverage", "--event", "e", "--values", "--limit", "5"], f);
    expect(calls[0]).toMatchObject({
      method: "PUT",
      body: { eventName: "e", sourcePath: "/c", rules },
    });
    expect(new URL(calls[0]?.url ?? "").pathname).toBe("/api/v1/mappings/bulk");
    const u = new URL(calls[1]?.url ?? "");
    expect([u.pathname, u.searchParams.get("values"), u.searchParams.get("limit")]).toEqual([
      "/api/v1/mappings/coverage",
      "true",
      "5",
    ]);
  });
});
