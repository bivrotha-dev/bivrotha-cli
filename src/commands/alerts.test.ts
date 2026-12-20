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

function cli(body: unknown = { ok: true }) {
  const calls: { url: string; method: string; body?: unknown }[] = [];
  const f = async (url: string, init?: { method?: string; body?: string }) => {
    calls.push({
      url,
      method: init?.method ?? "GET",
      ...(init?.body ? { body: JSON.parse(init.body) } : {}),
    });
    const text = JSON.stringify(body);
    return { ok: true, status: 200, headers: { get: () => null }, text: async () => text };
  };
  const out: string[] = [];
  const err: string[] = [];
  const io = { out: (s: string) => void out.push(s), err: (s: string) => void err.push(s) };
  const bv = (argv: string[]) =>
    run([...argv, "--token", "t", "--org", "o1"], io, {
      env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
      secrets,
      tty: false,
      fetch: f as unknown as typeof fetch,
    });
  const path = (i = 0) => new URL(calls[i]?.url ?? "http://x").pathname;
  const query = (i = 0) => Object.fromEntries(new URL(calls[i]?.url ?? "http://x").searchParams);
  return { bv, calls, out, err, path, query };
}

describe("bivrotha alerts (OP-77, OP-78, OP-80, OP-82)", () => {
  it("lists with the filters", async () => {
    const c = cli({ items: [], nextCursor: null });
    expect(
      await c.bv(["alerts", "list", "--state", "all", "--kind", "volume_zero", "--limit", "5"]),
    ).toBe(EXIT.OK);
    expect(c.path()).toBe("/api/v1/observability/alerts");
    expect(c.query()).toMatchObject({ state: "all", kind: "volume_zero", limit: "5", orgId: "o1" });
  });

  it("kinds lists the catalog and filters by category and scope (OP-81)", async () => {
    const c = cli({
      kinds: [
        { kind: "key_unused", category: "security", scope: "org" },
        { kind: "volume_zero", category: "pipeline", scope: "property" },
        { kind: "lookup_latency", category: "api", scope: "org" },
      ],
    });
    expect(await c.bv(["alerts", "kinds", "--scope", "org", "--category", "api", "--json"])).toBe(
      EXIT.OK,
    );
    expect(c.path()).toBe("/api/v1/observability/alert-kinds");
    expect(JSON.parse(c.out.join(""))).toEqual({
      kinds: [{ kind: "lookup_latency", category: "api", scope: "org" }],
    });
  });

  it("acknowledges with a note, takes it back, and snoozes by minutes or until", async () => {
    const c = cli();
    await c.bv(["alerts", "ack", "a1", "--comment", "on it"]);
    await c.bv(["alerts", "unack", "a1"]);
    await c.bv(["alerts", "snooze", "a1", "--minutes", "60"]);
    await c.bv(["alerts", "snooze", "a1", "--until", "2026-12-20T00:00:00Z"]);
    expect(c.calls.map((x) => [x.method, new URL(x.url).pathname, x.body])).toEqual([
      ["POST", "/api/v1/observability/alerts/a1/ack", { note: "on it" }],
      ["POST", "/api/v1/observability/alerts/a1/unack", undefined],
      ["POST", "/api/v1/observability/alerts/a1/snooze", { minutes: 60 }],
      ["POST", "/api/v1/observability/alerts/a1/snooze", { until: "2026-12-20T00:00:00Z" }],
    ]);
  });

  it("snooze needs exactly one of --minutes and --until", async () => {
    const c = cli();
    expect(await c.bv(["alerts", "snooze", "a1"])).toBe(EXIT.USAGE);
    expect(await c.bv(["alerts", "snooze", "a1", "--minutes", "5", "--until", "x"])).toBe(
      EXIT.USAGE,
    );
    expect(c.calls).toHaveLength(0);
  });

  it("gets and sets rules, for the org or a property, and resets a kind", async () => {
    const c = cli();
    await c.bv(["alerts", "rules", "get", "--property", "p1"]);
    await c.bv([
      "alerts",
      "rules",
      "set",
      "volume_zero",
      "--data",
      '{"threshold":10}',
      "--property",
      "p1",
    ]);
    await c.bv([
      "alerts",
      "rules",
      "set",
      "--data",
      '{"renotifyMinutes":30,"rules":[{"kind":"cmp_down"}]}',
    ]);
    await c.bv(["alerts", "rules", "reset", "volume_zero", "--property", "p1"]);
    expect(c.calls.map((x) => [x.method, c.path(c.calls.indexOf(x)), x.body])).toEqual([
      ["GET", "/api/v1/observability/rules", undefined],
      ["PUT", "/api/v1/observability/rules", { rules: [{ kind: "volume_zero", threshold: 10 }] }],
      [
        "PUT",
        "/api/v1/observability/rules",
        { renotifyMinutes: 30, rules: [{ kind: "cmp_down" }] },
      ],
      ["DELETE", "/api/v1/observability/rules", undefined],
    ]);
    expect(c.query(0).propertyId).toBe("p1");
    expect(c.query(2).propertyId).toBeUndefined();
    expect(c.query(3)).toMatchObject({ propertyId: "p1", kind: "volume_zero" });
  });

  it("updates a channel's filter and on/off, and tests it", async () => {
    const c = cli();
    await c.bv([
      "alerts",
      "channels",
      "update",
      "c1",
      "--filter",
      '{"environments":["prod"]}',
      "--disable",
    ]);
    await c.bv([
      "alerts",
      "channels",
      "test",
      "c1",
      "--kind",
      "volume_zero",
      "--severity",
      "critical",
      "--property",
      "p1",
    ]);
    expect(c.calls[0]).toMatchObject({
      method: "PATCH",
      body: { filter: { environments: ["prod"] }, active: false },
    });
    expect(c.path(0)).toBe("/api/v1/observability/channels/c1");
    expect(c.calls[1]).toMatchObject({
      method: "POST",
      body: { kind: "volume_zero", severity: "critical", propertyId: "p1" },
    });
    expect(c.path(1)).toBe("/api/v1/observability/channels/c1/test");
  });

  it("refuses bad input before calling", async () => {
    const c = cli();
    expect(await c.bv(["alerts", "channels", "update", "c1"])).toBe(EXIT.USAGE);
    expect(await c.bv(["alerts", "channels", "update", "c1", "--filter", "nope"])).toBe(EXIT.USAGE);
    expect(await c.bv(["alerts", "rules", "set", "volume_zero"])).toBe(EXIT.USAGE);
    expect(await c.bv(["alerts", "nope"])).toBe(EXIT.USAGE);
    expect(c.calls).toHaveLength(0);
  });
});
