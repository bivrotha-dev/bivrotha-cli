import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

/** Routes keyed by "METHOD /path?cursor" (cursor part only when present). */
function fakeFetch(routes: Record<string, [number, unknown]>) {
  const calls: { method: string; url: string; body?: unknown }[] = [];
  const f = async (url: string, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? "GET";
    const u = new URL(url);
    calls.push({ method, url, ...(init?.body ? { body: JSON.parse(init.body) } : {}) });
    const cur = u.searchParams.get("cursor");
    const [status, body] = routes[`${method} ${u.pathname}${cur ? `?${cur}` : ""}`] ?? [
      404,
      { error: "not_found" },
    ];
    const text = body === null ? "" : JSON.stringify(body);
    return {
      ok: status < 300,
      status,
      headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
      text: async () => text,
    };
  };
  return { f: f as unknown as typeof fetch, calls };
}

const io = () => {
  const o: string[] = [];
  const e: string[] = [];
  return { o, e, io: { out: (s: string) => void o.push(s), err: (s: string) => void e.push(s) } };
};
const deps = {
  env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
  secrets: mem(),
  tty: false,
};
const bv = (argv: string[], f: typeof fetch, out = io()) =>
  run([...argv, "--token", "t"], out.io, { ...deps, fetch: f });

describe("aspects usage", () => {
  it("reads the report with its filters", async () => {
    const { f, calls } = fakeFetch({
      "GET /api/v1/aspects/usage": [200, { items: [], total: 0, nextCursor: null }],
    });
    const code = await bv(
      [
        "aspects",
        "usage",
        "--event",
        "page_view",
        "--outcome",
        "type_rejected",
        "--days",
        "7",
        "--json",
      ],
      f,
    );
    expect(code).toBe(EXIT.OK);
    const q = new URL(calls[0]?.url ?? "").searchParams;
    expect([q.get("event"), q.get("outcome"), q.get("days")]).toEqual([
      "page_view",
      "type_rejected",
      "7",
    ]);
  });
  it("scan posts the days, 30 by default", async () => {
    const { f, calls } = fakeFetch({
      "POST /api/v1/aspects/usage/scan": [200, { scannedDays: 30, rows: 0 }],
    });
    expect(await bv(["aspects", "usage", "scan", "--json"], f)).toBe(EXIT.OK);
    expect(calls[0]?.body).toEqual({ days: 30 });
  });
  it("refuses an outcome or a window the API would", async () => {
    const { f, calls } = fakeFetch({});
    expect(await bv(["aspects", "usage", "--outcome", "lost"], f, io())).not.toBe(EXIT.OK);
    expect(await bv(["aspects", "usage", "--days", "91"], f, io())).not.toBe(EXIT.OK);
    expect(calls).toEqual([]);
  });
});

describe("aspects domain override (MK-100)", () => {
  it("puts purposes and personalization, and clear deletes", async () => {
    const { f, calls } = fakeFetch({
      "PUT /api/v1/aspects/domains/risk_fraud/override": [200, { domain: "risk_fraud" }],
      "DELETE /api/v1/aspects/domains/risk_fraud/override": [200, {}],
    });
    expect(
      await bv(
        [
          "aspects",
          "domain",
          "override",
          "risk_fraud",
          "--purposes",
          "security,analytics",
          "--personalization",
          "--json",
        ],
        f,
      ),
    ).toBe(EXIT.OK);
    expect(calls[0]?.body).toEqual({ purposes: ["security", "analytics"], personalization: true });
    expect(await bv(["aspects", "domain", "override", "clear", "risk_fraud", "--json"], f)).toBe(
      EXIT.OK,
    );
    expect(calls[1]?.url).toContain("/aspects/domains/risk_fraud/override");
  });
  it("needs something to set", async () => {
    const { f, calls } = fakeFetch({});
    expect(await bv(["aspects", "domain", "override", "risk_fraud"], f)).not.toBe(EXIT.OK);
    expect(calls).toEqual([]);
  });
});

describe("aspects", () => {
  it("list sends search/domain/sensitivity/sort", async () => {
    const { f, calls } = fakeFetch({
      "GET /api/v1/aspects": [200, { items: [], nextCursor: null }],
    });
    const o = io();
    const code = await bv(
      [
        "aspects",
        "list",
        "--search",
        "age",
        "--domain",
        "demographics",
        "--sensitivity",
        "special",
        "--sort",
        "key",
        "--json",
      ],
      f,
      o,
    );
    expect(code).toBe(EXIT.OK);
    const q = new URL(calls[0]?.url ?? "").searchParams;
    expect([q.get("search"), q.get("domain"), q.get("sensitivity"), q.get("sort")]).toEqual([
      "age",
      "demographics",
      "special",
      "key",
    ]);
  });

  it("--all follows nextCursor, keeps sort and streams NDJSON", async () => {
    const { f, calls } = fakeFetch({
      "GET /api/v1/aspects": [200, { items: [{ key: "a" }], nextCursor: "c1" }],
      "GET /api/v1/aspects?c1": [200, { items: [{ key: "b" }], nextCursor: null }],
    });
    const o = io();
    expect(
      await bv(["aspects", "list", "--search", "age", "--all", "--sort", "key", "--json"], f, o),
    ).toBe(EXIT.OK);
    expect(o.o.join("")).toBe('{"key":"a"}\n{"key":"b"}\n');
    expect(new URL(calls[1]?.url ?? "").searchParams.get("sort")).toBe("key");
    expect(new URL(calls[1]?.url ?? "").searchParams.get("search")).toBe("age");
  });

  it("--all on a generic resource list reads rows/members too and renders a table", async () => {
    const { f } = fakeFetch({
      "GET /api/v1/audiences": [200, { rows: [{ id: "1" }], nextCursor: "n" }],
      "GET /api/v1/audiences?n": [200, { rows: [{ id: "2" }], nextCursor: null }],
    });
    const o = io();
    expect(await bv(["audiences", "list", "--all"], f, o)).toBe(EXIT.OK);
    expect(o.o.join("")).toBe("ID\n1\n2\n");
  });

  it("relations prints in and out", async () => {
    const { f } = fakeFetch({
      "GET /api/v1/aspects/demographics.age_band": [
        200,
        {
          key: "demographics.age_band",
          relations: {
            out: [{ type: "implies", to: "x" }],
            in: [{ type: "derived_from", from: "y" }],
          },
        },
      ],
    });
    const o = io();
    await bv(["aspects", "relations", "demographics.age_band", "--json"], f, o);
    expect(JSON.parse(o.o.join("")).items).toEqual([
      { direction: "out", type: "implies", aspect: "x", weight: null, origin: "hand", rule: null },
      {
        direction: "in",
        type: "derived_from",
        aspect: "y",
        weight: null,
        origin: "hand",
        rule: null,
      },
    ]);
  });

  it("relations prints the weight, origin and rule, and sends depth, types and min-weight", async () => {
    const { f, calls } = fakeFetch({
      "GET /api/v1/aspects/a.b": [
        200,
        {
          key: "a.b",
          relations: {
            out: [
              { type: "correlates_with", to: "x", weight: -0.42, origin: "generated", rule: "R8" },
            ],
            in: [],
          },
        },
      ],
    });
    const o = io();
    const code = await bv(
      [
        "aspects",
        "relations",
        "a.b",
        "--depth",
        "2",
        "--types",
        "correlates_with",
        "--min-weight",
        "0.4",
        "--json",
      ],
      f,
      o,
    );
    expect(code).toBe(EXIT.OK);
    expect(JSON.parse(o.o.join("")).items).toEqual([
      {
        direction: "out",
        type: "correlates_with",
        aspect: "x",
        weight: -0.42,
        origin: "generated",
        rule: "R8",
      },
    ]);
    const q = new URL(calls[0]?.url ?? "").searchParams;
    expect([q.get("depth"), q.get("types"), q.get("minWeight")]).toEqual([
      "2",
      "correlates_with",
      "0.4",
    ]);
  });

  it("rejects a depth or min-weight the API would refuse, before any call", async () => {
    const { f, calls } = fakeFetch({});
    for (const bad of [
      ["--depth", "3"],
      ["--depth", "abc"],
      ["--min-weight", "2"],
    ]) {
      const o = io();
      expect(await bv(["aspects", "show", "a.b", ...bad], f, o)).toBe(EXIT.USAGE);
    }
    expect(calls).toHaveLength(0);
  });

  it("types reads the closed type list; list --type filters by it", async () => {
    const { f, calls } = fakeFetch({
      "GET /api/v1/aspects/types": [200, { items: [{ type: "ratio" }] }],
      "GET /api/v1/aspects": [200, { items: [], nextCursor: null }],
    });
    const o = io();
    expect(await bv(["aspects", "types", "--json"], f, o)).toBe(EXIT.OK);
    expect(JSON.parse(o.o.join("")).items[0].type).toBe("ratio");
    await bv(["aspects", "list", "--type", "map,object", "--json"], f, io());
    expect(new URL(calls[1]?.url ?? "").searchParams.get("type")).toBe("map,object");
  });

  it("sizes reads one domain and scale, or every domain without --domain (PF-59)", async () => {
    const { f, calls } = fakeFetch({
      "GET /api/v1/aspects/size-conversions": [200, { version: 1, domain: "footwear", rows: [] }],
    });
    const o = io();
    expect(
      await bv(["aspects", "sizes", "--domain", "footwear", "--scale", "mens", "--json"], f, o),
    ).toBe(EXIT.OK);
    const q = new URL(calls[0]?.url ?? "").searchParams;
    expect([q.get("domain"), q.get("scale")]).toEqual(["footwear", "mens"]);
    const all = io();
    expect(await bv(["aspects", "sizes", "--json"], f, all)).toBe(EXIT.OK);
    expect(Object.keys(JSON.parse(all.o.join("")))).toEqual([
      "footwear",
      "tops",
      "bottoms",
      "dresses",
      "outerwear",
      "vintage_offsets",
    ]);
    expect(calls).toHaveLength(7);
  });

  it("sizes rejects a scale the API does not know and --scale without --domain, before any call", async () => {
    const { f, calls } = fakeFetch({});
    for (const bad of [
      ["--domain", "tops", "--scale", "giant"],
      ["--scale", "mens"],
    ])
      expect(await bv(["aspects", "sizes", ...bad], f, io())).toBe(EXIT.USAGE);
    expect(calls).toHaveLength(0);
  });

  it("version reads the release number from GET /aspects", async () => {
    const { f, calls } = fakeFetch({
      "GET /api/v1/aspects": [200, { version: 3, items: [], total: 0, nextCursor: null }],
    });
    const o = io();
    expect(await bv(["aspects", "version", "--json"], f, o)).toBe(EXIT.OK);
    expect(JSON.parse(o.o.join(""))).toEqual({ version: 3 });
    expect(new URL(calls[0]?.url ?? "").searchParams.get("limit")).toBe("1");
  });

  it("changes sends since, change and affected; --all follows nextCursor", async () => {
    const { f, calls } = fakeFetch({
      "GET /api/v1/aspects/changes": [
        200,
        { version: 3, since: 1, items: [{ key: "a.x", change: "reclassified" }], nextCursor: "c9" },
      ],
      "GET /api/v1/aspects/changes?c9": [
        200,
        { version: 3, since: 1, items: [{ key: "b.y", change: "added" }], nextCursor: null },
      ],
    });
    const o = io();
    expect(
      await bv(
        [
          "aspects",
          "changes",
          "--since",
          "1",
          "--change",
          "reclassified,added",
          "--affected",
          "--all",
          "--json",
        ],
        f,
        o,
      ),
    ).toBe(EXIT.OK);
    expect(o.o.join("")).toBe(
      '{"key":"a.x","change":"reclassified"}\n{"key":"b.y","change":"added"}\n',
    );
    const q = new URL(calls[0]?.url ?? "").searchParams;
    expect([q.get("since"), q.get("change"), q.get("affected")]).toEqual([
      "1",
      "reclassified,added",
      "true",
    ]);
    expect(new URL(calls[1]?.url ?? "").searchParams.get("cursor")).toBe("c9");
  });

  it("override set builds the body; clear sends DELETE", async () => {
    const { f, calls } = fakeFetch({
      "PUT /api/v1/aspects/k/override": [200, { key: "k" }],
      "DELETE /api/v1/aspects/k/override": [204, null],
    });
    await bv(
      [
        "aspects",
        "override",
        "set",
        "k",
        "--disabled",
        "--purposes",
        "a,b",
        "--explicit-consent",
        "true",
        "--label",
        "L",
      ],
      f,
    );
    expect(calls[0]?.body).toEqual({
      disabled: true,
      purposes: ["a", "b"],
      explicitConsent: true,
      label: "L",
    });
    await bv(["aspects", "override", "clear", "k"], f);
    expect(calls[1]?.method).toBe("DELETE");
  });

  it("override set takes half-life, extra values, value aliases and inferable (PF-46)", async () => {
    const { f, calls } = fakeFetch({ "PUT /api/v1/aspects/k/override": [200, { key: "k" }] });
    await bv(
      [
        "aspects",
        "override",
        "set",
        "k",
        "--half-life-days",
        "1",
        "--extra-values",
        "new_with_tags, like_new",
        "--value-alias",
        "NWT=new_with_tags",
        "--value-alias=EUC=like_new",
        "--inferable",
        "false",
      ],
      f,
    );
    expect(calls[0]?.body).toEqual({
      halfLifeDays: 1,
      extraValues: ["new_with_tags", "like_new"],
      valueAliases: { NWT: "new_with_tags", EUC: "like_new" },
      inferable: false,
    });
    for (const bad of [
      ["--half-life-days", "0"],
      ["--half-life-days", "x"],
      ["--value-alias", "nope"],
      ["--inferable", "maybe"],
    ])
      expect(await bv(["aspects", "override", "set", "k", ...bad], f)).toBe(EXIT.USAGE);
    expect(calls).toHaveLength(1);
  });

  it("402 and invalid_cursor print typed messages", async () => {
    const { f } = fakeFetch({
      "GET /api/v1/aspects": [
        402,
        {
          error: "plan_upgrade_required",
          feature: "aspects",
          featureName: "Aspects",
          plan: "free",
          requiredPlan: "growth",
        },
      ],
      "GET /api/v1/aspects?bad": [
        400,
        {
          error: "invalid_request",
          fields: [{ path: "cursor", rule: "invalid_cursor", message: "x" }],
        },
      ],
    });
    const o = io();
    await bv(["aspects", "list"], f, o);
    expect(o.e.join("")).toContain("needs the growth plan");
    const o2 = io();
    expect(await bv(["aspects", "list", "--cursor", "bad"], f, o2)).toBe(EXIT.INVALID);
    expect(o2.e.join("")).toContain("invalid_cursor");
  });
});

describe("aspects custom (PF-47)", () => {
  it("set PUTs the flags, --patch PATCHes, list asks for the org's own, delete DELETEs", async () => {
    const { f, calls } = fakeFetch({
      "PUT /api/v1/aspects/custom/x.marketplaces_connected": [
        200,
        { key: "x.marketplaces_connected" },
      ],
      "PATCH /api/v1/aspects/custom/x.marketplaces_connected": [
        200,
        { key: "x.marketplaces_connected" },
      ],
      "GET /api/v1/aspects/custom": [200, { items: [], nextCursor: null }],
      "DELETE /api/v1/aspects/custom/x.marketplaces_connected": [204, null],
    });
    expect(
      await bv(
        [
          "aspects",
          "custom",
          "set",
          "x.marketplaces_connected",
          "--label",
          "Marketplaces connected",
          "--type",
          "integer",
          "--half-life-days",
          "30",
          "--purposes",
          "analytics,measurement",
          "--relation",
          "correlates_with:marketplace_seller.other_sales_channels:0.6",
          "--json",
        ],
        f,
      ),
    ).toBe(EXIT.OK);
    expect(calls[0]?.body).toEqual({
      label: "Marketplaces connected",
      type: "integer",
      halfLifeDays: 30,
      purposes: ["analytics", "measurement"],
      relations: [
        { type: "correlates_with", to: "marketplace_seller.other_sales_channels", weight: 0.6 },
      ],
    });
    expect(
      await bv(
        ["aspects", "custom", "set", "x.marketplaces_connected", "--patch", "--label", "M"],
        f,
      ),
    ).toBe(EXIT.OK);
    expect(calls[1]).toMatchObject({ method: "PATCH", body: { label: "M" } });
    expect(await bv(["aspects", "custom", "list", "--json"], f)).toBe(EXIT.OK);
    expect(calls[2]?.method).toBe("GET");
    expect(await bv(["aspects", "custom", "delete", "x.marketplaces_connected"], f)).toBe(EXIT.OK);
    expect(calls[3]?.method).toBe("DELETE");
  });

  it("refuses a bad half-life and a malformed relation before calling the API", async () => {
    const { f, calls } = fakeFetch({});
    for (const bad of [
      ["--half-life-days", "0"],
      ["--relation", "implies"],
    ]) {
      const o = io();
      expect(
        await bv(
          ["aspects", "custom", "set", "x.a", "--label", "A", "--type", "string", ...bad],
          f,
          o,
        ),
      ).toBe(EXIT.USAGE);
    }
    expect(calls).toEqual([]);
  });

  it("list --origin org keeps the org's own in the standard list", async () => {
    const { f, calls } = fakeFetch({
      "GET /api/v1/aspects": [200, { items: [], nextCursor: null }],
    });
    expect(await bv(["aspects", "list", "--origin", "org", "--json"], f)).toBe(EXIT.OK);
    expect(new URL(calls[0]?.url ?? "").searchParams.get("origin")).toBe("org");
  });
});

describe("lookalike score", () => {
  it("posts seed and subject to the edge", async () => {
    const { f, calls } = fakeFetch({
      "POST /v1/lookalike/score": [200, { score: 0.7, percentile: 91 }],
    });
    const o = io();
    const code = await run(
      ["lookalike", "score", "--seed", "best_customers", "--account-id", "u1", "--json"],
      o.io,
      {
        ...deps,
        fetch: f,
        env: { ...deps.env, BIVROTHA_API_KEY: "bvk_x", BIVROTHA_PROPERTY_ID: "p" },
      },
    );
    expect(code).toBe(EXIT.OK);
    expect(calls[0]?.body).toEqual({ seed: "best_customers", subject: { accountId: "u1" } });
  });

  it("bare `lookalike --flags` is a query", async () => {
    const { f, calls } = fakeFetch({ "POST /api/v1/lookalike/query": [200, { status: "ok" }] });
    expect(await bv(["lookalike", "--scope", "site", "--json"], f)).toBe(EXIT.OK);
    expect(calls[0]?.body).toEqual({ scope: "site" });
  });

  it("search asks the ranked GET /aspects/search with q, limit and domain (PF-51)", async () => {
    const { f, calls } = fakeFetch({
      "GET /api/v1/aspects/search": [200, { query: { text: "reseller", terms: [] }, items: [] }],
    });
    const o = io();
    expect(
      await bv(
        ["aspects", "search", "reseller", "--limit", "5", "--domain", "a,b", "--json"],
        f,
        o,
      ),
    ).toBe(EXIT.OK);
    const q = new URL(calls[0]?.url ?? "").searchParams;
    expect([q.get("q"), q.get("limit"), q.get("domain")]).toEqual(["reseller", "5", "a,b"]);
    expect(await bv(["aspects", "search"], f, io())).toBe(EXIT.USAGE);
  });

  it("list sends the named filters, fields and relations (PF-55, PF-Q13)", async () => {
    const { f, calls } = fakeFetch({
      "GET /api/v1/aspects": [200, { items: [], nextCursor: null }],
    });
    await bv(
      [
        "aspects",
        "list",
        "--type",
        "enum,multi_enum",
        "--sources",
        "declared",
        "--purposes",
        "advertising",
        "--pii",
        "none",
        "--explicit-consent",
        "false",
        "--overridden",
        "true",
        "--enabled",
        "true",
        "--fields",
        "key,type",
        "--relations",
        "--json",
      ],
      f,
    );
    expect(Object.fromEntries(new URL(calls[0]?.url ?? "").searchParams)).toMatchObject({
      type: "enum,multi_enum",
      sources: "declared",
      purposes: "advertising",
      pii: "none",
      explicitConsent: "false",
      overridden: "true",
      enabled: "true",
      fields: "key,type",
      relations: "1",
    });
  });

  it("export reads the public map without a token and keeps its ETag (PF-53)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "aspects-export-"));
    const file = join(dir, "map.ndjson");
    const seen: { url: string; inm: string | null }[] = [];
    let status = 200;
    const f: typeof fetch = async (u, init) => {
      seen.push({ url: String(u), inm: new Headers(init?.headers).get("if-none-match") });
      return status === 304
        ? new Response(null, { status: 304 })
        : new Response('{"_map":{"version":2}}\n{"key":"a.b"}\n', {
            headers: { etag: '"2"' },
          });
    };
    const run1 = io();
    expect(
      await run(["aspects", "export", "--out", file, "--json"], run1.io, { ...deps, fetch: f }),
    ).toBe(EXIT.OK);
    expect(seen[0]?.url).toMatch(/\/api\/v1\/aspects\.ndjson$/);
    expect(seen[0]?.inm).toBeNull();
    expect(readFileSync(file, "utf8")).toContain('"a.b"');
    expect(readFileSync(`${file}.etag`, "utf8").trim()).toBe('"2"');
    status = 304;
    expect(
      await run(["aspects", "export", "--out", file, "--json"], io().io, { ...deps, fetch: f }),
    ).toBe(EXIT.OK);
    expect(seen[1]?.inm).toBe('"2"');
    expect(readFileSync(file, "utf8")).toContain('"a.b"');
    status = 200;
    await run(["aspects", "export", "--index", "--no-relations", "--json"], io().io, {
      ...deps,
      fetch: f,
    });
    expect(seen[2]?.url).toMatch(/\/api\/v1\/aspects\/index$/);
  });

  it("propose files a proposal from --file, and proposals list|show|withdraw read and withdraw it (PF-48)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "aspects-propose-"));
    const file = join(dir, "p.json");
    const proposal = {
      kind: "new_value",
      key: "marketplace_buyer.preferred_item_condition",
      values: ["new_with_tags"],
      reason: "resale condition",
    };
    writeFileSync(file, JSON.stringify(proposal));
    const id = "0b9f3c1e-5d2a-4a57-9a43-1c6f0e8d7b21";
    const { f, calls } = fakeFetch({
      "POST /api/v1/aspects/proposals": [201, { id, status: "pending" }],
      "GET /api/v1/aspects/proposals": [
        200,
        { items: [{ id, status: "pending" }], nextCursor: null },
      ],
      [`GET /api/v1/aspects/proposals/${id}`]: [200, { id, status: "rejected", answer: "covered" }],
      [`DELETE /api/v1/aspects/proposals/${id}`]: [200, { id, status: "withdrawn" }],
    });
    expect(await bv(["aspects", "propose", "--file", file, "--json"], f)).toBe(EXIT.OK);
    expect(calls[0]).toMatchObject({ method: "POST", body: proposal });
    expect(await bv(["aspects", "proposals", "list", "--status", "pending", "--json"], f)).toBe(
      EXIT.OK,
    );
    expect(new URL(calls[1]?.url ?? "").searchParams.get("status")).toBe("pending");
    expect(await bv(["aspects", "proposals", "show", id, "--json"], f)).toBe(EXIT.OK);
    expect(await bv(["aspects", "proposals", "withdraw", id, "--json"], f)).toBe(EXIT.OK);
    expect(calls[3]?.method).toBe("DELETE");
    // no body: a usage error, nothing sent
    const before = calls.length;
    expect(await bv(["aspects", "propose", "--json"], f)).toBe(EXIT.USAGE);
    expect(calls.length).toBe(before);
  });

  it("question sends the keys and the locale (PF-57)", async () => {
    const { f, calls } = fakeFetch({
      "GET /api/v1/aspects/questions": [200, { locale: "en", items: [] }],
    });
    expect(await bv(["aspects", "question", "a.b", "c.d", "--locale", "fr", "--json"], f)).toBe(
      EXIT.OK,
    );
    const q = new URL(calls[0]?.url ?? "").searchParams;
    expect([q.get("keys"), q.get("locale")]).toEqual(["a.b,c.d", "fr"]);
    expect(await bv(["aspects", "question", "--json"], f)).toBe(EXIT.USAGE);
  });

  it("suggest sends the event, or the fields of a file, and the limit (PF-52)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "aspects-suggest-"));
    const file = join(dir, "fields.json");
    writeFileSync(file, JSON.stringify([{ name: "shipMode", sampleValues: ["self"] }]));
    const { f, calls } = fakeFetch({ "POST /api/v1/aspects/suggest": [200, { items: [] }] });
    expect(await bv(["aspects", "suggest", "--event", "listing_created", "--json"], f)).toBe(
      EXIT.OK,
    );
    expect(calls[0]?.body).toEqual({ event: "listing_created" });
    expect(await bv(["aspects", "suggest", "--fields", file, "--limit", "5", "--json"], f)).toBe(
      EXIT.OK,
    );
    expect(calls[1]?.body).toEqual({
      fields: [{ name: "shipMode", sampleValues: ["self"] }],
      limit: 5,
    });
    // exactly one of the two, and a limit in range
    expect(await bv(["aspects", "suggest", "--json"], f)).toBe(EXIT.USAGE);
    expect(await bv(["aspects", "suggest", "--event", "e", "--fields", file, "--json"], f)).toBe(
      EXIT.USAGE,
    );
    expect(await bv(["aspects", "suggest", "--event", "e", "--limit", "11", "--json"], f)).toBe(
      EXIT.USAGE,
    );
    expect(calls).toHaveLength(2);
  });

  it("map set, list and rm call /aspects/mappings (PF-52)", async () => {
    const { f, calls } = fakeFetch({
      "PUT /api/v1/aspects/mappings": [200, { event: "listing_created" }],
      "GET /api/v1/aspects/mappings": [200, { items: [], total: 0, nextCursor: null }],
      "DELETE /api/v1/aspects/mappings": [204, null],
    });
    expect(
      await bv(
        [
          "aspects",
          "map",
          "set",
          "listing_created",
          "/shipMode",
          "marketplace_seller.fulfilment_method",
          "--value-map",
          "self=self_ship",
          "--value-map",
          "drop=dropship",
          "--unit",
          "inch",
          "--json",
        ],
        f,
      ),
    ).toBe(EXIT.OK);
    expect(calls[0]?.body).toEqual({
      event: "listing_created",
      sourcePath: "/shipMode",
      aspect: "marketplace_seller.fulfilment_method",
      valueMap: { self: "self_ship", drop: "dropship" },
      unit: "inch",
    });
    expect(await bv(["aspects", "map", "list", "--event", "*", "--json"], f)).toBe(EXIT.OK);
    expect(Object.fromEntries(new URL(calls[1]?.url ?? "").searchParams)).toMatchObject({
      event: "*",
    });
    expect(
      await bv(
        [
          "aspects",
          "map",
          "rm",
          "*",
          "/shipMode",
          "marketplace_seller.fulfilment_method",
          "--json",
        ],
        f,
      ),
    ).toBe(EXIT.OK);
    expect(Object.fromEntries(new URL(calls[2]?.url ?? "").searchParams)).toEqual({
      event: "*",
      sourcePath: "/shipMode",
      aspect: "marketplace_seller.fulfilment_method",
    });
    // a pair without = is refused, and so is a missing field
    expect(
      await bv(["aspects", "map", "set", "e", "/a", "x.y", "--value-map", "nope", "--json"], f),
    ).toBe(EXIT.USAGE);
    expect(await bv(["aspects", "map", "rm", "e", "--json"], f)).toBe(EXIT.USAGE);
  });
});
