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
    text: async () => JSON.stringify({ plan: "growth", entitlements: [] }),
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

describe("billing entitlements and change", () => {
  it("entitlements reads /billing/entitlements", async () => {
    calls.length = 0;
    expect(await bv(["billing", "entitlements"])).toBe(EXIT.OK);
    expect(calls[0]?.method).toBe("GET");
    expect(calls[0]?.url).toContain("/api/v1/billing/entitlements");
  });

  it("change --dry-run posts the plan with dryRun=1", async () => {
    calls.length = 0;
    expect(await bv(["billing", "change", "--plan", "free", "--dry-run"])).toBe(EXIT.OK);
    expect(calls[0]?.method).toBe("POST");
    expect(calls[0]?.url).toContain("/api/v1/billing?");
    expect(calls[0]?.url).toContain("dryRun=1");
    expect(calls[0]?.body).toEqual({ plan: "free" });
  });

  it("change without --dry-run does not ask for a preview", async () => {
    calls.length = 0;
    expect(await bv(["billing", "change", "--plan", "growth"])).toBe(EXIT.OK);
    expect(calls[0]?.url).not.toContain("dryRun");
  });

  it("change needs --plan", async () => {
    expect(await bv(["billing", "change"])).toBe(EXIT.USAGE);
  });

  it("other billing words stay the billing resource", async () => {
    calls.length = 0;
    expect(await bv(["billing", "list"])).toBe(EXIT.OK);
    expect(calls[0]?.url).toMatch(/\/api\/v1\/billing(\?|$)/);
  });
});
