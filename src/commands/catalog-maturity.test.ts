import { describe, expect, it } from "vitest";
import { EXIT } from "../args.ts";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";
import { maturityCell } from "./catalog-maturity.ts";

const secrets: Secrets = {
  kind: "memory",
  get: () => undefined,
  set: () => undefined,
  delete: () => undefined,
};
const items = [
  {
    id: "crm.example",
    name: "Example CRM",
    category: "crm",
    maturity: "ga",
    apiVersion: "v3",
    lastVerifiedAt: "2026-12-14T05:17:00Z",
  },
  {
    id: "ads.snap_capi",
    name: "Snap",
    category: "ads",
    maturity: "fixture",
    apiVersion: "v3",
    lastVerifiedAt: null,
  },
];
const urls: string[] = [];
const f = (async (url: string) => {
  urls.push(url);
  return {
    ok: true,
    status: 200,
    headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
    text: async () => JSON.stringify({ items }),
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

describe("catalog maturity", () => {
  it("labels fixture, verified and ga with the day of the last pass", () => {
    expect(maturityCell({})).toBe("fixture");
    expect(maturityCell({ maturity: "ga", lastVerifiedAt: "2026-12-14T05:17:00Z" })).toBe(
      "ga 2026-12-14",
    );
    expect(maturityCell({ maturity: "verified", lastVerifiedAt: null })).toBe("verified");
  });
  it("destinations catalog prints a MATURITY column", async () => {
    const r = await bv(["destinations", "catalog"]);
    expect(r.c).toBe(EXIT.OK);
    expect(urls.at(-1)).toMatch(/\/api\/v1\/destinations\/catalog$/);
    expect(r.out).toContain("MATURITY");
    expect(r.out).toContain("ga 2026-12-14");
    expect(r.out).toContain("fixture");
  });
  it("connectors catalog reads the connectors route; --json keeps every field", async () => {
    const r = await bv(["connectors", "catalog", "--json"]);
    expect(r.c).toBe(EXIT.OK);
    expect(urls.at(-1)).toMatch(/\/api\/v1\/connectors\/catalog$/);
    expect(JSON.parse(r.out).items[0].lastVerifiedAt).toBe("2026-12-14T05:17:00Z");
  });
});
