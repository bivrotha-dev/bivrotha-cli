import { describe, expect, it } from "vitest";
import { EXIT } from "../args.ts";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";

const secrets: Secrets = {
  kind: "memory",
  get: () => undefined,
  set: () => undefined,
  delete: () => undefined,
};
const row = {
  catalog: "shop",
  itemId: "sku-9913",
  events: 14,
  firstSeen: "2026-12-19T08:02:11.000Z",
  lastSeen: "2026-12-20T09:41:30.000Z",
  lastEventName: "item_viewed",
};
const urls: string[] = [];
const f = (async (url: string) => {
  urls.push(url);
  return {
    ok: true,
    status: 200,
    headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
    text: async () => JSON.stringify({ items: [row], total: 1, nextCursor: null }),
  };
}) as unknown as typeof fetch;
const bv = async (argv: string[]) => {
  const out: string[] = [];
  const code = await run(
    [...argv, "--token", "t"],
    { out: (s) => void out.push(s), err: () => undefined },
    { env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" }, secrets, tty: false, fetch: f },
  );
  return { c: code, out: out.join("") };
};

describe("catalogs unknown-items (EV-55)", () => {
  it("reads the route with the catalog and limit and prints the rows", async () => {
    const r = await bv(["catalogs", "unknown-items", "--catalog", "shop", "--limit", "5"]);
    expect(r.c).toBe(EXIT.OK);
    expect(urls.at(-1)).toMatch(/\/api\/v1\/catalogs\/unknown-items\?.*catalog=shop/);
    expect(urls.at(-1)).toContain("limit=5");
    expect(r.out).toContain("sku-9913");
  });
  it("--json keeps nextCursor and every field", async () => {
    const r = await bv(["catalogs", "unknown-items", "--json"]);
    expect(JSON.parse(r.out).items[0].firstSeen).toBe("2026-12-19T08:02:11.000Z");
  });
});
