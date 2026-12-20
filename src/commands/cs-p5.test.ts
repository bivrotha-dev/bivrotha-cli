import { describe, expect, it } from "vitest";
import { EXIT } from "../args.ts";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";

const mem = (): Secrets => {
  const m: Record<string, string> = {};
  return {
    kind: "memory",
    get: (k) => m[k],
    set: (k, v) => {
      m[k] = v;
    },
    delete: (k) => void delete m[k],
  };
};
const calls: { method: string; url: string; body?: unknown }[] = [];
const doc = {
  found: true,
  state: {
    analytics: { value: "granted", at: "2026-12-01T10:00:00Z", source: "api" },
    advertising: { value: "unset", at: null, source: null },
  },
};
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
    text: async () => JSON.stringify(doc),
  };
}) as unknown as typeof fetch;
const out: string[] = [];
const io = { out: (s: string) => void out.push(s), err: () => undefined };
const env = {
  BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
  CI: "1",
  BIVROTHA_PROPERTY_ID: "p1",
  BIVROTHA_API_KEY: "bvk_x",
};
const bv = (argv: string[]) => run(argv, io, { env, secrets: mem(), tty: false, fetch: f });

describe("consent scope, wait and state (CS-13, CS-15, CS-16)", () => {
  it("set sends the scope in the body and waits with ?wait=1&waitMs", async () => {
    calls.length = 0;
    expect(
      await bv(
        ["consent", "set", "u1", "--purpose", "analytics", "--scope", "org"].concat([
          "--wait",
          "--timeout",
          "3",
          "--json",
        ]),
      ),
    ).toBe(EXIT.OK);
    expect(calls[0]?.url).toContain("wait=1");
    expect(calls[0]?.url).toContain("waitMs=3000");
    expect(calls[0]?.body).toEqual({ grant: ["analytics"], deny: [], scope: "org" });
  });
  it("revoke passes scope, allProperties and wait", async () => {
    calls.length = 0;
    expect(
      await bv(
        ["consent", "revoke", "u1", "--scope", "property", "--all-properties"].concat([
          "--wait",
          "--json",
        ]),
      ),
    ).toBe(EXIT.OK);
    expect(calls[0]?.url).toContain("scope=property");
    expect(calls[0]?.url).toContain("allProperties=true");
    expect(calls[0]?.url).toContain("wait=1");
  });
  it("refuses a scope it does not know", async () => {
    const argv = ["consent", "set", "u1", "--purpose", "analytics", "--scope", "site", "--json"];
    expect(await bv(argv)).toBe(EXIT.USAGE);
  });
  it("get prints one row per purpose in a table and the whole document with --json", async () => {
    calls.length = 0;
    out.length = 0;
    expect(await bv(["consent", "get", "u1", "--property", "p9", "--region", "US"])).toBe(EXIT.OK);
    expect(calls[0]?.url).toContain("propertyId=p9");
    expect(calls[0]?.url).toContain("region=US");
    const text = out.join("");
    expect(text).toContain("analytics");
    expect(text).toContain("unset");
    out.length = 0;
    expect(await bv(["consent", "get", "u1", "--json"])).toBe(EXIT.OK);
    expect(JSON.parse(out.join("")).state.analytics.value).toBe("granted");
  });
});
