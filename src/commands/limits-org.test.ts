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

const ORG = {
  plan: "free",
  effective: {
    plan: "free",
    edge: { propertyRps: 1000, orgRps: 2000 },
    mgmtPerMin: 600,
    override: {
      propertyRps: 1000,
      orgRps: null,
      mgmtPerMin: null,
      reason: "load test",
      expiresAt: null,
    },
  },
  rateLimit: { perMinute: 600, remaining: 599, resetSeconds: 60 },
  resources: [
    { kind: "properties_prod", limit: 1, used: 1 },
    { kind: "webhooks", limit: null, used: 3 },
    {
      kind: "keys_per_property",
      limit: null,
      used: 2,
      perProperty: [{ propertyId: "p1", used: 2 }],
    },
  ],
};

function cli(body: unknown, status = 200) {
  const calls: { url: string; method: string; body?: unknown }[] = [];
  const f = async (url: string, init?: { method?: string; body?: string }) => {
    calls.push({
      url,
      method: init?.method ?? "GET",
      ...(init?.body ? { body: JSON.parse(init.body) } : {}),
    });
    const text = JSON.stringify(body);
    return { ok: status < 300, status, headers: { get: () => null }, text: async () => text };
  };
  const out: string[] = [];
  const err: string[] = [];
  const io = { out: (s: string) => void out.push(s), err: (s: string) => void err.push(s) };
  const bv = (argv: string[]) =>
    run(argv, io, {
      env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
      secrets,
      tty: false,
      fetch: f as unknown as typeof fetch,
    });
  return { bv, calls, out, err };
}

describe("limits for an org (OP-59, OP-62)", () => {
  it("--org prints every resource with its use and the effective rate limits", async () => {
    const c = cli(ORG);
    expect(await c.bv(["limits", "--org", "o1", "--token", "t", "-o", "json"])).toBe(EXIT.OK);
    expect(c.calls[0]?.url).toContain("/api/v1/limits?");
    expect(c.calls[0]?.url).toContain("orgId=o1");
    const j = JSON.parse(c.out.join(""));
    expect(j.items[0]).toEqual({ kind: "properties_prod", used: 1, limit: 1 });
    expect(j.items[1]).toEqual({ kind: "webhooks", used: 3, limit: "unlimited" });
    expect(j.items[2].perProperty).toEqual([{ propertyId: "p1", used: 2 }]);
    expect(j.effective.edge.propertyRps).toBe(1000);
    expect(j.effective.override.reason).toBe("load test");
  });

  it("needs a login", async () => {
    const c = cli(ORG);
    expect(await c.bv(["limits", "org", "--org", "o1"])).toBe(EXIT.AUTH);
    expect(c.calls).toHaveLength(0);
  });

  it("without resources in the answer it says to name an org", async () => {
    const c = cli({ meters: [] });
    expect(await c.bv(["limits", "org", "--token", "t"])).toBe(EXIT.USAGE);
    expect(c.err.join("")).toContain("--org");
  });

  it("request posts the scope, the value and the reason", async () => {
    const c = cli({ id: "r1", status: "open" }, 202);
    expect(
      await c.bv([
        "limits",
        "request",
        "--org",
        "o1",
        "--token",
        "t",
        "--scope",
        "property",
        "--to",
        "1000",
        "--reason",
        "launch day",
        "-o",
        "json",
      ]),
    ).toBe(EXIT.OK);
    expect(c.calls[0]?.method).toBe("POST");
    expect(c.calls[0]?.url).toContain("/api/v1/limits/increase-requests");
    expect(c.calls[0]?.body).toEqual({
      orgId: "o1",
      scope: "property",
      requested: 1000,
      reason: "launch day",
    });
    expect(JSON.parse(c.out.join("")).status).toBe("open");
  });

  it("request checks its flags before any call", async () => {
    const c = cli({});
    expect(
      await c.bv([
        "limits",
        "request",
        "--org",
        "o1",
        "--token",
        "t",
        "--scope",
        "x",
        "--to",
        "5",
        "--reason",
        "r",
      ]),
    ).toBe(EXIT.USAGE);
    expect(
      await c.bv([
        "limits",
        "request",
        "--org",
        "o1",
        "--token",
        "t",
        "--scope",
        "org",
        "--to",
        "0",
        "--reason",
        "r",
      ]),
    ).toBe(EXIT.USAGE);
    expect(
      await c.bv([
        "limits",
        "request",
        "--org",
        "o1",
        "--token",
        "t",
        "--scope",
        "org",
        "--to",
        "5",
      ]),
    ).toBe(EXIT.USAGE);
    expect(c.calls).toHaveLength(0);
  });

  it("requests lists them", async () => {
    const c = cli([{ id: "r1", scope: "org", requested: 5000, status: "open" }]);
    expect(await c.bv(["limits", "requests", "--org", "o1", "--token", "t", "-o", "json"])).toBe(
      EXIT.OK,
    );
    expect(c.calls[0]?.method).toBe("GET");
    expect(JSON.parse(c.out.join("")).items[0].status).toBe("open");
  });

  it("the public table is unchanged without --org", async () => {
    const c = cli({ meters: [{ meter: "accepted_events", label: "Events", routes: [] }] });
    expect(await c.bv(["limits", "-o", "json"])).toBe(EXIT.OK);
    expect(c.calls[0]?.url).toMatch(/\/api\/v1\/limits$/);
  });
});
