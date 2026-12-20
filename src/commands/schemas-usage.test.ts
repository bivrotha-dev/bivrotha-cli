import { describe, expect, it } from "vitest";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";

const secrets: Secrets = {
  kind: "memory",
  get: () => undefined,
  set: () => undefined,
  delete: () => undefined,
};

async function bv(argv: string[], body: unknown) {
  const calls: string[] = [];
  const f = async (url: string) => {
    calls.push(url);
    return {
      ok: true,
      status: 200,
      headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
      text: async () => JSON.stringify(body),
    };
  };
  const out: string[] = [];
  const err: string[] = [];
  await run(
    argv,
    { out: (s: string) => void out.push(s), err: (s: string) => void err.push(s) },
    {
      env: {
        BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
        CI: "1",
        BIVROTHA_TOKEN: "t",
        BIVROTHA_ORG: "o1",
      },
      secrets,
      tty: false,
      fetch: f as unknown as typeof fetch,
    },
  );
  return { calls, out: out.join(""), err: err.join("") };
}

describe("schemas list prints the custom-schema line (EV-Q7)", () => {
  const rows = [{ eventName: "wishlist_shared", custom: true }];
  it("asks for the usage form, prints the rows and says 3 of 5", async () => {
    const r = await bv(["schemas", "list"], {
      schemas: rows,
      customSchemas: { used: 3, limit: 5 },
    });
    expect(r.calls[0]).toContain("/api/v1/schemas?");
    expect(r.calls[0]).toContain("usage=true");
    expect(r.err).toContain("Custom schemas 3 of 5");
    expect(r.out).toContain("wishlist_shared");
    expect(r.out).not.toContain("customSchemas");
  });
  it("says no limit on a plan without one", async () => {
    const r = await bv(["schemas"], { schemas: rows, customSchemas: { used: 9, limit: null } });
    expect(r.err).toContain("Custom schemas 9, no limit");
  });
});
