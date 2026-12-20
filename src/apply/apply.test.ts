import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { run } from "../cli.ts";
import { DEFAULT_CATALOG_MAP, importSegment } from "../import/segment.ts";
import { applyChanges, planAgainstLive } from "./client.ts";
import { formatPlan, parseConfig, plan } from "./plan.ts";
import { parseYaml } from "./yaml.ts";

const yaml = `
# managed config
destinations:
  - name: hook
    catalogId: webhook
    config:
      url: "https://x.test/h"
sources:
  - name: web
    tags: [a, b]
`;

/** In-memory fake of the management API. */
function fake() {
  const db: Record<string, Record<string, unknown>[]> = { destinations: [], sources: [] };
  const log: string[] = [];
  const http = async (url: string, init?: { method?: string; body?: string }) => {
    const [kind = "", id] = (url.split("/api/v1/")[1] ?? "").split("?")[0]?.split("/") ?? [];
    const m = init?.method ?? "GET";
    log.push(`${m} ${kind}`);
    const body = init?.body ? JSON.parse(init.body) : undefined;
    if (m === "POST") db[kind]?.push({ id: `id${db[kind]?.length}`, ...body });
    if (m === "PUT" && db[kind]) {
      const i = db[kind].findIndex((r) => r.id === id);
      db[kind][i] = { ...db[kind][i], ...body };
    }
    if (m === "PATCH" && db[kind]) {
      // config merges key by key, null removes a key
      const i = db[kind].findIndex((r) => r.id === id);
      const cfg = { ...(db[kind][i]?.config as Record<string, unknown>) };
      for (const [k, v] of Object.entries((body.config ?? {}) as Record<string, unknown>))
        if (v === null) delete cfg[k];
        else cfg[k] = String(v);
      db[kind][i] = { ...db[kind][i], ...body, config: cfg };
    }
    // like the real API, destinations list config as sha256 digests
    const rows = (db[kind] ?? []).map((r) =>
      kind === "destinations"
        ? {
            ...r,
            config: Object.fromEntries(
              Object.entries(r.config as Record<string, string>).map(([k, v]) => [
                k,
                createHash("sha256").update(v).digest("hex"),
              ]),
            ),
          }
        : r,
    );
    return { ok: true, status: 200, json: async () => rows };
  };
  return { http, log };
}

describe("yaml", () => {
  it("parses maps, lists, flow and scalars", () => {
    expect(parseYaml(yaml)).toEqual({
      destinations: [{ name: "hook", catalogId: "webhook", config: { url: "https://x.test/h" } }],
      sources: [{ name: "web", tags: ["a", "b"] }],
    });
  });
});

describe("yaml anchors and tags", () => {
  it("resolves anchors, aliases and merge keys", () => {
    expect(parseYaml("a: &x 1\nb: *x\nc: [*x, &y 2, *y]\n")).toEqual({
      a: 1,
      b: 1,
      c: [1, 2, 2],
    });
    expect(
      parseYaml(
        "d: &d\n  purposes: [analytics]\ns:\n  - name: a\n    <<: *d\n  - name: b\n    <<: *d\n",
      ),
    ).toMatchObject({
      s: [
        { name: "a", purposes: ["analytics"] },
        { name: "b", purposes: ["analytics"] },
      ],
    });
  });
  it.each([
    ["tag", "a: !!str 5\n", /tags \(!\) are not supported/],
    ["unknown alias", "a: *x\n", /unknown alias \*x/],
    ["anchored map key in a list", "a:\n  - &x name: y\n", /on a map key are not supported/],
    ["alias in a flow list", "a: [*x]\n", /unknown alias/],
    ["merge of a scalar", "a: &x 1\nb:\n  <<: *x\n", /merge key/],
  ])("rejects %s with a clear error", (_n, src, re) => {
    expect(() => parseYaml(src)).toThrow(re);
  });
  it("still accepts quoted strings that start with those characters", () => {
    expect(parseYaml("a: \"*.x.test\"\nb: '&c'\n")).toEqual({ a: "*.x.test", b: "&c" });
  });
});

describe("plan/apply", () => {
  it("ignores source fields it cannot store but diffs property and tags", async () => {
    const want = { sources: [{ name: "web", tags: ["a", "b"], note: "x" }] };
    expect(plan(want, { sources: [{ id: "s1", name: "web", tags: ["a", "b"] }] })).toEqual([]);
    const [c] = plan(want, { sources: [{ id: "s1", name: "web", tags: ["a"] }] });
    expect(c).toMatchObject({ op: "update", id: "s1", fields: { tags: [["a"], ["a", "b"]] } });
    expect(
      plan(
        { sources: [{ name: "web", propertyId: "p2" }] },
        { sources: [{ id: "s1", name: "web", propertyId: null }] },
      )[0]?.fields,
    ).toEqual({ propertyId: [null, "p2"] });
  });

  it("updates a source in place with PUT sources/{id}", async () => {
    const { http, log } = fake();
    const api = { base: "http://x", http };
    await applyChanges(
      api,
      await planAgainstLive(api, parseConfig("sources:\n  - name: web\n"), false),
    );
    const cfg = parseConfig("sources:\n  - name: web\n    tags: [a]\n    propertyId: p1\n");
    const upd = await planAgainstLive(api, cfg, false);
    expect(upd.map((c) => c.op)).toEqual(["update"]);
    await applyChanges(api, upd);
    expect(log.at(-1)).toBe("PUT sources");
    expect(await planAgainstLive(api, cfg, false)).toEqual([]);
  });

  it("is idempotent and shows field diffs", async () => {
    const { http, log } = fake();
    const api = { base: "http://x", http };
    const cfg = parseConfig(yaml);
    const first = await planAgainstLive(api, cfg, false);
    expect(first.map((c) => c.op)).toEqual(["create", "create"]);
    await applyChanges(api, first);
    expect(await planAgainstLive(api, cfg, false)).toEqual([]);
    const changed = parseConfig(yaml.replace("https://x.test/h", "https://x.test/2"));
    const upd = await planAgainstLive(api, changed, false);
    expect(formatPlan(upd)).toContain("config: *** -> ***");
    await applyChanges(api, upd);
    expect(await planAgainstLive(api, changed, false)).toEqual([]);
    expect(log.filter((l) => l.startsWith("PATCH"))).toHaveLength(1);
  });
  it("sends the bearer token, org scope and orgId in property bodies", async () => {
    const calls: { url: string; headers?: Record<string, string>; body?: string }[] = [];
    const http = async (
      url: string,
      init?: { headers?: Record<string, string>; body?: string },
    ) => {
      calls.push({ url, ...init });
      return { ok: true, status: 200, json: async () => [] };
    };
    const api = { base: "http://x/", token: "tok", org: "o1", http };
    const cfg = parseConfig(
      "properties:\n  - name: site\nsources:\n  - name: web\naudiences:\n  - name: vip\ntransformations:\n  - name: t\n",
    );
    await applyChanges(api, await planAgainstLive(api, cfg, false));
    expect(calls.every((c) => c.headers?.authorization === "Bearer tok")).toBe(true);
    expect(calls[0]?.url).toBe("http://x/api/v1/properties?org=o1&orgId=o1");
    const post = calls.find((c) => c.body?.includes("site"));
    expect(JSON.parse(post?.body ?? "{}")).toEqual({ orgId: "o1", name: "site" });
    expect(calls.filter((c) => c.body).map((c) => c.url.split("?")[0])).toEqual([
      "http://x/api/v1/properties",
      "http://x/api/v1/sources",
      "http://x/api/v1/audiences",
      "http://x/api/v1/transformations",
    ]);
  });
  it("plans a drift in a transformation's scope and order (IN-58)", async () => {
    const live = {
      id: "strip",
      name: "strip",
      eventName: "purchase",
      kind: "dsl",
      spec: { ops: [] },
      sources: ["shop-web"],
      connectors: [],
      propertyIds: [],
      order: 20,
    };
    const http = async (url: string) => ({
      ok: true,
      status: 200,
      json: async () => (url.includes("/transformations") ? [live] : []),
    });
    const api = { base: "http://x", http };
    const want = (extra: string) =>
      parseConfig(
        `transformations:\n  - name: strip\n    eventName: purchase\n    kind: dsl\n    spec: {ops: []}\n${extra}`,
      );
    const same =
      "    sources: [shop-web]\n    connectors: []\n    propertyIds: []\n    order: 20\n";
    expect(await planAgainstLive(api, want(same), false)).toEqual([]);
    const moved = await planAgainstLive(api, want(same.replace("order: 20", "order: 10")), false);
    expect(moved).toHaveLength(1);
    expect(moved[0]).toMatchObject({
      op: "update",
      kind: "transformations",
      name: "strip",
      fields: { order: [20, 10] },
    });
    const rescoped = await planAgainstLive(api, want(same.replace("[shop-web]", "[other]")), false);
    expect(rescoped[0]?.op).toBe("update");
    expect(Object.keys((rescoped[0] as { fields: object }).fields)).toEqual(["sources"]);
  });
  it("prunes only with the flag", async () => {
    const { http } = fake();
    const api = { base: "http://x", http };
    await applyChanges(api, await planAgainstLive(api, parseConfig(yaml), false));
    const empty = parseConfig("sources: []");
    expect(await planAgainstLive(api, empty, false)).toEqual([]);
    expect((await planAgainstLive(api, empty, true))[0]?.op).toBe("delete");
  });
});

describe("import segment", () => {
  const ws = {
    sources: [{ name: "Web Site" }],
    destinations: [
      { name: "Hooks", metadata: { slug: "klaviyo" }, settings: { url: "u", apiKey: "s" } },
      { name: "Mixpanel", metadata: { slug: "mixpanel" } },
    ],
    tracking_plans: [
      {
        name: "tp",
        rules: {
          events: [
            {
              name: "Order Done",
              rules: { properties: { properties: { properties: { id: { type: "string" } } } } },
            },
          ],
        },
      },
    ],
    audiences: [{ name: "VIPs", definition: { q: 1 } }],
    functions: [{}],
  };
  it("lists unmapped items", async () => {
    const r = importSegment(ws);
    expect(r.config.destinations).toEqual([
      { name: "hooks", catalogId: "crm.klaviyo", config: { url: "u" } },
    ]);
    expect(r.config.schemas?.[0]?.name).toBe("order_done");
    expect(r.unmapped.join("\n")).toMatch(/mixpanel/);
    expect(r.unmapped.join("\n")).toMatch(/apiKey: secret/);
    expect(r.unmapped.join("\n")).toMatch(/audience VIPs/);
    expect(r.unmapped.join("\n")).toMatch(/functions/);
  });
  it("reads a RudderStack workspace export (destinations nested in sources)", () => {
    const r = importSegment({
      sources: [
        {
          name: "Web",
          sourceDefinition: { name: "Javascript" },
          destinations: [
            {
              name: "GA",
              destinationDefinition: { name: "GA4" },
              config: { measurementId: "G-1" },
            },
          ],
        },
      ],
    });
    expect(r.config.sources).toEqual([{ name: "web", kind: "javascript" }]);
    expect(r.config.destinations).toEqual([
      { name: "ga", catalogId: "ads.ga4_mp", config: { measurementId: "G-1" } },
    ]);
  });
  it("cli plan against missing --api errors", async () => {
    const e: string[] = [];
    expect(await run(["plan", "x"], { out: () => {}, err: (s) => e.push(s) })).toBe(1);
  });
});

import { expect as ex, it as it2 } from "vitest";
import { formatPlan as fp } from "./plan.ts";

it2("plan output redacts secret-like fields", () => {
  const out = fp([
    { op: "update", kind: "destinations", name: "d", fields: { apiKey: ["old", "new"] } },
  ]);
  ex(out).toContain("apiKey: *** -> ***");
  ex(out).not.toContain("new");
});

describe("yaml extras", () => {
  it("parses nested flow, block scalars and quoting", () => {
    expect(
      parseYaml(`
a: {x: [1, "two", {y: 'it''s'}], z: ~}
b: |
  line1
  # kept
  line2
c: >-
  folded
  text
d:
  - k: v
    e: [ ]
`),
    ).toEqual({
      a: { x: [1, "two", { y: "it's" }], z: null },
      b: "line1\n# kept\nline2\n",
      c: "folded text",
      d: [{ k: "v", e: [] }],
    });
  });
  it("rejects a tag instead of misreading it", () => {
    expect(() => parseYaml("a: !x 1")).toThrow(/tags/);
  });
});

describe("catalog map", () => {
  it("only references drivers that exist in the Go catalog, by their canonical id", () => {
    const live = JSON.parse(
      readFileSync("../../network/internal/destinations/testdata/catalog-ids.json", "utf8"),
    ) as { id: string }[];
    const ids = new Set(live.map((e) => e.id));
    for (const id of Object.values(DEFAULT_CATALOG_MAP)) expect(ids.has(id), id).toBe(true);
  });
  it("writes the canonical id for an alias given with --map", () => {
    const ws = { destinations: [{ name: "Meta", type: "my-meta", config: {} }] };
    const r = importSegment(ws, { "my-meta": "meta_capi" });
    expect(r.config.destinations).toEqual([
      { name: "meta", catalogId: "ads.meta_capi", config: {} },
    ]);
    const old = importSegment(ws, { "my-meta": "suite.lucida" });
    expect(old.config.destinations?.[0]?.catalogId).toBe("envelope.lucida");
  });
});

describe("apply prompt", () => {
  const cfgPath = "/tmp/__net_apply_test.yaml";
  const setup = async () => {
    const { http, log } = fake();
    vi.stubGlobal("fetch", http);
    const { writeFileSync } = await import("node:fs");
    writeFileSync(cfgPath, yaml);
    return log;
  };
  const args = ["apply", cfgPath, "--api", "http://x", "--org", "o1"];
  it("aborts when declined, applies when confirmed or --yes, refuses without a terminal", async () => {
    let log = await setup();
    const io = (ok?: boolean) => ({
      out: () => {},
      err: () => {},
      ...(ok === undefined ? {} : { confirm: async () => ok }),
    });
    expect(await run(args, io(false))).toBe(1);
    expect(log.some((l) => l.startsWith("POST"))).toBe(false);
    expect(await run(args, io())).toBe(1);
    expect(log.some((l) => l.startsWith("POST"))).toBe(false);
    expect(await run(args, io(true))).toBe(0);
    expect(log.filter((l) => l.startsWith("POST"))).toHaveLength(2);
    log = await setup();
    expect(await run([...args, "--yes"], io())).toBe(0);
    expect(log.filter((l) => l.startsWith("POST"))).toHaveLength(2);
    vi.unstubAllGlobals();
  });
  it("names deletions in the prompt for --prune and deletes only when confirmed", async () => {
    const log = await setup();
    const { writeFileSync } = await import("node:fs");
    const io = (ok: boolean, qs: string[]) => ({
      out: () => {},
      err: () => {},
      confirm: async (q: string) => {
        qs.push(q);
        return ok;
      },
    });
    expect(await run(args, io(true, []))).toBe(0);
    writeFileSync(cfgPath, "sources: []\ndestinations: []\n");
    const qs: string[] = [];
    expect(await run([...args, "--prune"], io(false, qs))).toBe(1);
    expect(qs[0]).toMatch(/2 change\(s\), including 2 DELETION\(S\)/);
    expect(log.some((l) => l.startsWith("DELETE"))).toBe(false);
    expect(await run([...args, "--prune"], io(true, []))).toBe(0);
    // deletes run in the reverse of the apply order (DX-69): destinations refer to sources, not the reverse
    expect(log.filter((l) => l.startsWith("DELETE"))).toEqual([
      "DELETE destinations",
      "DELETE sources",
    ]);
    vi.unstubAllGlobals();
  });
});

describe("apply preference definitions (PF-79)", () => {
  const cfgPath = "/tmp/__net_apply_pref_test.yaml";
  const args = ["apply", cfgPath, "--api", "http://x", "--org", "o1", "--prune", "--yes"];
  const stub = () => {
    const deletes: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: { method?: string }) => {
      if (init?.method === "DELETE") {
        deletes.push(url);
        return url.includes("purge=1")
          ? { ok: true, status: 200, json: async () => ({ deleted: "fit", purged: 3 }) }
          : { ok: false, status: 409, json: async () => ({ error: "preference_in_use" }) };
      }
      const live = { custom: [{ key: "fit", type: "enum", allowed: ["slim"] }], standard: {} };
      return { ok: true, status: 200, json: async () => live };
    });
    return deletes;
  };
  const io = (errs: string[]) => ({ out: () => {}, err: (m: string) => void errs.push(m) });

  it("fails on 409 preference_in_use and sends purge=1 only with --purge-preferences", async () => {
    const { writeFileSync } = await import("node:fs");
    writeFileSync(cfgPath, "preferenceDefinitions: []\n");
    const deletes = stub();
    const errs: string[] = [];
    expect(await run(args, io(errs))).toBe(1);
    expect(errs.join("\n")).toContain("preference_in_use");
    expect(deletes).toHaveLength(1);
    expect(deletes[0]).toContain("preferences/definitions?key=fit");
    expect(deletes[0]).not.toContain("purge=1");
    expect(await run([...args, "--purge-preferences"], io([]))).toBe(0);
    expect(deletes[1]).toContain("key=fit&purge=1");
    vi.unstubAllGlobals();
  });
});
