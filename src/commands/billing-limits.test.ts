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
type Call = { method: string; url: string; body?: unknown };
const calls: Call[] = [];
type Init = { method?: string; body?: string };
const f = (async (url: string, init?: Init) => {
  calls.push({
    method: init?.method ?? "GET",
    url,
    ...(init?.body ? { body: JSON.parse(init.body) } : {}),
  });
  return {
    ok: true,
    status: 200,
    headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
    text: async () => JSON.stringify({ monthlySpendCapUsd: 50, onCap: "alert", lookupBudgets: [] }),
  };
}) as unknown as typeof fetch;
const io = { out: () => undefined, err: () => undefined };
const env = { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" };
const bv = (argv: string[]) =>
  run([...argv, "--json", "--token", "t", "--org", "o1"], io, {
    env,
    secrets: mem(),
    tty: false,
    fetch: f,
  });

describe("billing limits", () => {
  it("get reads /billing/limits", async () => {
    calls.length = 0;
    expect(await bv(["billing", "limits", "get"])).toBe(EXIT.OK);
    expect(calls[0]?.method).toBe("GET");
    expect(calls[0]?.url).toContain("/api/v1/billing/limits");
  });

  it("set puts the body, and --dry-run asks for a preview", async () => {
    calls.length = 0;
    const data = JSON.stringify({
      monthlySpendCapUsd: 50,
      onCap: "block_reads",
      lookupBudgets: [{ scope: "key", id: "k1", monthlyLookupBudget: 100 }],
    });
    expect(await bv(["billing", "limits", "set", "--data", data, "--dry-run"])).toBe(EXIT.OK);
    expect(calls[0]?.method).toBe("PUT");
    expect(calls[0]?.url).toContain("/api/v1/billing/limits");
    expect(calls[0]?.url).toContain("dryRun=1");
    expect(calls[0]?.body).toEqual(JSON.parse(data));
  });

  it("set needs the cap and what it does", async () => {
    calls.length = 0;
    expect(await bv(["billing", "limits", "set"])).toBe(EXIT.USAGE);
    expect(await bv(["billing", "limits", "set", "--data", '{"onCap":"alert"}'])).toBe(EXIT.USAGE);
    expect(await bv(["billing", "limits"])).toBe(EXIT.USAGE);
    expect(await bv(["billing", "limits", "nope"])).toBe(EXIT.USAGE);
    expect(calls).toHaveLength(0);
  });

  it("leaves the other billing words alone", async () => {
    calls.length = 0;
    expect(await bv(["billing", "list"])).toBe(EXIT.OK);
    expect(calls[0]?.url).toMatch(/\/api\/v1\/billing(\?|$)/);
  });
});
