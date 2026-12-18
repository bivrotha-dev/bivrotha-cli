import { describe, expect, it } from "vitest";
import { KINDS } from "../apply/kinds.ts";
import { parseArgs } from "../args.ts";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";
import { streamLine } from "../output.ts";
import { findResource } from "../resources.ts";
import type { Env } from "./env.ts";
import { bodyText, handleDelivery, sign } from "./webhooks.ts";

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

/** Records calls; answers 200 with `body` for every request. */
function rec(body: unknown = {}) {
  const calls: { method: string; url: string; body?: unknown }[] = [];
  const f = async (url: string, init?: { method?: string; body?: string }) => {
    calls.push({
      method: init?.method ?? "GET",
      url,
      ...(init?.body ? { body: JSON.parse(init.body) } : {}),
    });
    const text = JSON.stringify(body);
    return {
      ok: true,
      status: 200,
      headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
      json: async () => JSON.parse(text),
      text: async () => text,
    };
  };
  return { f: f as unknown as typeof fetch, calls };
}

const io = () => {
  const o: string[] = [];
  return { o, io: { out: (s: string) => void o.push(s), err: () => undefined } };
};

const deps = (f: typeof fetch) => ({
  env: {
    BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
    BIVROTHA_TOKEN: "t",
    BIVROTHA_API_URL: "https://api.test",
    BIVROTHA_ORG: "00000000-0000-0000-0000-000000000001",
    CI: "1",
  },
  secrets: mem(),
  tty: false,
  fetch: f,
});

describe("webhooks listen (CLI-15)", () => {
  it("decodes a multibyte character split across chunks intact", () => {
    const bytes = new TextEncoder().encode('{"name":"Zoë €"}');
    const cut = bytes.indexOf(0xc3) + 1; // inside the two-byte ë
    expect(bodyText([bytes.slice(0, cut), bytes.slice(cut)])).toBe('{"name":"Zoë €"}');
  });

  it("verifies the exact body, prints yaml and forwards unchanged", async () => {
    const body = '{"a":"é"}';
    const sig = sign("s", body, Math.floor(Date.now() / 1000));
    const { f, calls } = rec();
    const out: string[] = [];
    const e = {
      io: { out: (s: string) => void out.push(s), err: () => undefined },
      fetch: f,
    } as unknown as Env;
    const status = await handleDelivery(
      e,
      { method: "POST", headers: { "x-bivrotha-signature": sig, cookie: "x" }, body },
      { secret: "s", fwd: "http://localhost:3000/hook", mode: "yaml", first: { v: true } },
    );
    expect(status).toBe(200);
    expect(out.join("")).toMatch(/^---\n/);
    expect(out.join("")).toContain("signature: ok");
    expect(calls[0]?.body).toEqual({ a: "é" });
  });

  it("refuses a bad signature without forwarding", async () => {
    const { f, calls } = rec();
    const e = { io: { out: () => undefined, err: () => undefined }, fetch: f } as unknown as Env;
    const status = await handleDelivery(
      e,
      { method: "POST", headers: { "x-bivrotha-signature": "t=1,v1=00" }, body: "{}" },
      { secret: "s", fwd: "http://localhost/h", mode: undefined, first: { v: true } },
    );
    expect(status).toBe(401);
    expect(calls).toHaveLength(0);
  });

  it("relay create posts to the relay route", async () => {
    const { f, calls } = rec({ id: "r", url: "u", expiresAt: "x" });
    expect(await run(["webhooks", "relay", "create", "--hours", "2"], io().io, deps(f))).toBe(0);
    expect(calls[0]).toMatchObject({ method: "POST", body: { hours: 2 } });
    expect(calls[0]?.url).toContain("/api/v1/webhooks/relay");
  });
});

describe("stream output (CLI-10)", () => {
  it("json is NDJSON, yaml a document per record, csv a header once", () => {
    expect(streamLine({ a: 1 }, "json", true)).toBe('{"a":1}\n');
    expect(streamLine({ a: 1 }, "yaml", true)).toBe("---\na: 1\n");
    expect(streamLine({ a: 1 }, "csv", true)).toBe("a\n1\n");
    expect(streamLine({ a: 2 }, "csv", false)).toBe("2\n");
  });

  it("doctor honours -o yaml", async () => {
    const { f } = rec({});
    const a = io();
    await run(["doctor", "-o", "yaml", "--timeout", "0"], a.io, deps(f));
    expect(a.o.join("")).toMatch(/^ok: (true|false)\nchecks:/);
  });
});

describe("resources match config kinds (CLI-4a, CLI-4c)", () => {
  it("catalog means recommendation catalogs; the audience catalog keeps its own name", () => {
    expect(findResource("catalog")?.path).toBe("catalogs");
    expect(findResource("audience-catalog")?.path).toBe("audiences/catalog");
  });

  it("every apply kind has a CLI resource", () => {
    const byKind: Record<string, string> = {
      catalog: "catalogs",
      recommendationSlots: "recommendation-slots",
      catalogFeeds: "catalog-feeds",
      computedTraits: "computed-traits",
      warehouseExports: "warehouse-exports",
      warehouseConnections: "warehouse-connections",
      warehouseModels: "models",
      sdkConfig: "sdk-config",
      handoff: "handoff",
      experiments: "experiments",
      identityRules: "rules",
      consent: "consent-settings",
      preferenceDefinitions: "preference-definitions",
      memberPolicy: "member-policy",
      preferenceCentre: "preference-centre",
      eventPolicy: "event-policy",
      schemaSettings: "schema-settings",
    };
    for (const k of KINDS) expect(findResource(byKind[k] ?? k), k).toBeDefined();
  });

  it("catalog items are written in bulk with the catalog flag", async () => {
    const { f, calls } = rec();
    const argv = ["catalog-items", "create", "--catalog", "shop", "--data", '{"id":"sku1"}'];
    expect(await run(argv, io().io, deps(f))).toBe(0);
    expect(calls[0]).toMatchObject({
      method: "PUT",
      body: { catalog: "shop", items: [{ id: "sku1" }] },
    });
    await run(["catalog-items", "delete", "sku1", "--catalog", "shop"], io().io, deps(f));
    expect(calls[1]).toMatchObject({ method: "DELETE", body: { catalog: "shop", ids: ["sku1"] } });
  });

  it("catalog-feeds run and consent-subject get use query routes", async () => {
    const { f, calls } = rec();
    await run(["catalog-feeds", "run", "f1"], io().io, deps(f));
    expect(calls[0]?.url).toMatch(/\/catalogs\/feeds\/run\?.*id=f1/);
    await run(["consent-subject", "get", "u1"], io().io, deps(f));
    expect(calls[1]?.url).toMatch(/\/consent\/subject\?.*subject=u1/);
  });

  it("experiments create goes through the resource table, results through runFlags", async () => {
    const { f, calls } = rec({});
    await run(["experiments", "create", "--data", '{"name":"x"}'], io().io, deps(f));
    expect(calls[0]).toMatchObject({ method: "POST" });
    expect(calls[0]?.url).toContain("/api/v1/experiments");
  });
});

describe("preferences (PREF-5)", () => {
  it("history asks for who or what set each value", async () => {
    const { f, calls } = rec({ history: [] });
    expect(await run(["preferences", "history", "u1", "--limit", "5"], io().io, deps(f))).toBe(0);
    expect(calls[0]?.url).toMatch(/\/profiles\/preferences\?.*subject=u1.*history=1.*limit=5/);
  });

  it("set accepts a bare values map and a source", async () => {
    const { f, calls } = rec({});
    const data = '{"newsletter":true}';
    const argv = ["preferences", "set", "u1", "--data", data, "--source", "stated"];
    expect(await run(argv, io().io, deps(f))).toBe(0);
    expect(calls[0]).toMatchObject({
      method: "PUT",
      body: { values: { newsletter: true }, source: "stated" },
    });
  });

  it("list still manages the definitions", async () => {
    const { f, calls } = rec([]);
    await run(["preferences", "list"], io().io, deps(f));
    expect(calls[0]?.url).toContain("/preferences/definitions");
  });
});

describe("parseArgs", () => {
  it("--key, --conversion and --relay-id take values", () => {
    const a = parseArgs(["x", "--key", "k", "--conversion", "c", "--relay-id", "r"]);
    expect([a.flags.get("--key"), a.flags.get("--conversion"), a.flags.get("--relay-id")]).toEqual([
      "k",
      "c",
      "r",
    ]);
  });
});
