import { describe, expect, it } from "vitest";
import { EXIT } from "../args.ts";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";
import { kind, schema } from "../apply/kinds/profileStateRules.ts";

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

const PROP = "0198f2a0-0000-7000-8000-000000000001";
const view = {
  source: "org",
  property: null,
  rules: {},
  stored: {},
  updatedAt: null,
  updatedBy: null,
};

/** Records every call, answers `view`. */
function fake() {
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
      text: async () => JSON.stringify(view),
    };
  }) as unknown as typeof fetch;
  return { f, calls };
}
const bv = (argv: string[], f: typeof fetch) =>
  run(
    [...argv, "--token", "t", "--json"],
    { out: () => {}, err: () => {} },
    {
      env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
      secrets: mem(),
      tty: false,
      fetch: f,
    },
  );

describe("profile state-rules", () => {
  it("get reads the org's rules, or a property's with --property", async () => {
    const { f, calls } = fake();
    expect(await bv(["profile", "state-rules", "get"], f)).toBe(EXIT.OK);
    expect(await bv(["profile", "state-rules", "get", "--property", PROP], f)).toBe(EXIT.OK);
    expect(
      calls.map((c) => `${c.method} ${new URL(c.url).pathname}${new URL(c.url).search}`),
    ).toEqual([
      "GET /api/v1/profiles/state-rules",
      `GET /api/v1/profiles/state-rules?property=${PROP}`,
    ]);
  });

  it("set sends the rules, with the property when given", async () => {
    const { f, calls } = fake();
    const data = JSON.stringify({ intent: { windowDays: 14 } });
    expect(await bv(["profile", "state-rules", "set", "--data", data], f)).toBe(EXIT.OK);
    expect(await bv(["profile", "state-rules", "set", "--data", data, "--property", PROP], f)).toBe(
      EXIT.OK,
    );
    expect(calls.map((c) => c.body)).toEqual([
      { intent: { windowDays: 14 } },
      { intent: { windowDays: 14 }, property: PROP },
    ]);
  });

  it("clear deletes, and an unknown verb is a usage error", async () => {
    const { f, calls } = fake();
    expect(await bv(["profile", "state-rules", "clear", "--property", PROP], f)).toBe(EXIT.OK);
    expect(calls[0]?.method).toBe("DELETE");
    expect(await bv(["profile", "state-rules", "frobnicate"], f)).toBe(EXIT.USAGE);
  });
});

describe("profileStateRules config kind", () => {
  const ctx = (rows: Record<string, unknown>) =>
    ({
      org: "o",
      props: new Map([["web", PROP]]),
      call: async (_m: string, path: string) => rows[path] ?? { source: "default", stored: {} },
    }) as unknown as Parameters<typeof kind.list>[0];

  it("identifies an item by its scope", () => {
    expect(kind.key({ name: "x" })).toBe("org");
    expect(kind.key({ name: "x", property: "web" })).toBe("web");
  });

  it("lists the org's row and each wanted property's own row, not inherited ones", async () => {
    const c = ctx({
      "profiles/state-rules": { source: "org", stored: { intent: { windowDays: 14 } } },
      [`profiles/state-rules?property=${PROP}`]: { source: "org", stored: {} },
    });
    const live = await kind.list(c, [{ name: "web", property: "web" }]);
    expect(live).toEqual([{ name: "org", lifecycle: {}, intent: { windowDays: 14 } }]);
  });

  it("lists a property that has rules of its own", async () => {
    const c = ctx({
      "profiles/state-rules": { source: "default", stored: {} },
      [`profiles/state-rules?property=${PROP}`]: {
        source: "property",
        stored: { lifecycle: { lapsingAfterDays: 60 } },
      },
    });
    const live = await kind.list(c, [{ name: "web", property: "web" }]);
    expect(live).toEqual([
      { name: PROP, propertyId: PROP, lifecycle: { lapsingAfterDays: 60 }, intent: {} },
    ]);
  });

  it("compares a desired item with its missing sections as empty", () => {
    expect(kind.view?.({ name: "org", intent: { windowDays: 14 } })).toEqual({
      name: "org",
      lifecycle: {},
      intent: { windowDays: 14 },
    });
  });

  it("has a schema that rejects unknown fields", () => {
    expect(schema.items.additionalProperties).toBe(false);
    expect(Object.keys(schema.items.properties.intent.properties)).toContain("purchaseReadyEvents");
  });
});
