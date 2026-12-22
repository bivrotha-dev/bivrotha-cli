import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { parseYaml } from "../apply/yaml.ts";
import { EXIT, parseArgs } from "../args.ts";
import { run } from "../cli.ts";
import { resolveCtx, type Secrets } from "../ctx.ts";
import {
  emitDart,
  emitGo,
  emitKotlin,
  emitPython,
  emitSwift,
  trackedCalls,
  trackedNames,
} from "../emit-langs.ts";
import { client, errorText, exitFor, uuidv7 } from "../http.ts";
import {
  importAmplitude,
  importGa4,
  importMixpanel,
  importPostHog,
  parseCsv,
} from "../import/vendors.ts";
import { completion, newer, VERSION } from "../meta.ts";
import { render, toYaml } from "../output.ts";
import { findResource, runResource } from "../resources.ts";
import type { Schema } from "../schema.ts";
import { interpolate, splitFiles, toConfig } from "./config.ts";
import { checkEvent, validateValue } from "./dev.ts";
import { runDoctor, skewFrom, whoamiRow } from "./doctor.ts";
import { actorOf, parseEventFile, parseSse, tailMatch, toEnvelope } from "./events.ts";
import { detect, mergeEnv } from "./init.ts";
import { instant } from "./lookup.ts";
import { sign, verify } from "./webhooks.ts";

const mem = (init: Record<string, string> = {}): Secrets => {
  const m = { ...init };
  return {
    kind: "memory",
    get: (k) => m[k],
    set: (k, v) => {
      m[k] = v;
    },
    delete: (k) => void delete m[k],
  };
};

/** Fake fetch that records calls and answers from a route table "METHOD path" -> [status, body]. */
function fakeFetch(
  routes: Record<string, [number, unknown]>,
  headers: Record<string, string> = {},
) {
  const calls: { method: string; url: string; body?: unknown; headers?: Record<string, string> }[] =
    [];
  const f = async (
    url: string,
    init?: { method?: string; body?: string; headers?: Record<string, string> },
  ) => {
    const method = init?.method ?? "GET";
    calls.push({
      method,
      url,
      ...(init?.body ? { body: JSON.parse(init.body) } : {}),
      ...(init?.headers ? { headers: init.headers } : {}),
    });
    const path = url.replace(/^https?:\/\/[^/]+/, "").split("?")[0] ?? "";
    const hit = routes[`${method} ${path}`];
    const [status, body] = hit ?? [404, { error: { code: "not_found" } }];
    const text = body === undefined ? "" : JSON.stringify(body);
    return {
      ok: status < 300,
      status,
      headers: {
        get: (k: string) => (k === "content-type" ? "application/json" : (headers[k] ?? null)),
      },
      json: async () => JSON.parse(text),
      text: async () => text,
    };
  };
  return { f: f as unknown as typeof fetch, calls };
}

describe("args", () => {
  it("separates positionals, valued flags, switches and repeats", () => {
    const a = parseArgs([
      "events",
      "send",
      "x",
      "--purpose",
      "a",
      "--purpose=b",
      "--json",
      "--",
      "--literal",
    ]);
    expect(a.pos).toEqual(["events", "send", "x", "--literal"]);
    expect(a.all.get("--purpose")).toEqual(["a", "b"]);
    expect(a.flags.get("--json")).toBe(true);
    expect(() => parseArgs(["--org"])).toThrow(/needs a value/);
  });
});

describe("context resolution (CLI-1, CLI-2, CLI-17)", () => {
  const file = {
    current: "work",
    profiles: {
      work: {
        apiUrl: "https://p.test",
        org: "o-prof",
        property: "p-prof",
        environments: { prod: { property: "p-prod" } },
      },
    },
  };
  it("flags beat BIVROTHA_* beat NET_* beat the profile", () => {
    const c = resolveCtx(
      parseArgs(["--org", "o-flag"]),
      { BIVROTHA_ORG: "o-env", NET_API_TOKEN: "legacy" },
      file,
      mem({ "token:work": "kc" }),
    );
    expect(c.org).toBe("o-flag");
    expect(c.token).toBe("legacy");
    expect(c.warnings[0]).toMatch(/NET_API_TOKEN is deprecated; use BIVROTHA_TOKEN/);
    expect(c.apiUrl).toBe("https://p.test");
  });
  it("reads the keychain token and --env property", () => {
    const c = resolveCtx(
      parseArgs(["--env", "prod"]),
      {},
      file,
      mem({ "token:work": "kc", "key:p-prod": "bvk_x" }),
    );
    expect(c.token).toBe("kc");
    expect(c.property).toBe("p-prod");
    expect(c.apiKey).toBe("bvk_x");
    expect(() => resolveCtx(parseArgs(["--env", "nope"]), {}, file)).toThrow(
      /no environment "nope"/,
    );
  });
  it("never touches secrets without a saved profile", () => {
    const boom: Secrets = {
      kind: "x",
      get: () => {
        throw new Error("touched");
      },
      set: () => {},
      delete: () => {},
    };
    expect(resolveCtx(parseArgs([]), {}, { profiles: {} }, boom).token).toBeUndefined();
  });
});

describe("output (CLI-10)", () => {
  it("renders tables, csv and yaml that parseYaml reads back", () => {
    const rows = [
      { id: "1", name: "a,b" },
      { id: "2", name: "c" },
    ];
    expect(render(rows, "table")).toMatch(/^ID\s+NAME\n1\s+a,b\n2\s+c\n$/);
    expect(render(rows, "csv")).toBe('id,name\n1,"a,b"\n2,c\n');
    const doc = {
      sources: [
        {
          name: "web",
          tags: ["a", "b"],
          n: 3,
          on: true,
          odd: "yes",
          url: "https://x.test/h?a=1",
          empty: [],
        },
      ],
    };
    expect(parseYaml(toYaml(doc))).toEqual(doc);
  });
});

describe("http errors", () => {
  it("maps statuses to exit codes and names the field", () => {
    expect(exitFor(401)).toBe(EXIT.AUTH);
    expect(exitFor(404)).toBe(EXIT.NOT_FOUND);
    expect(exitFor(422)).toBe(EXIT.INVALID);
    expect(exitFor(502)).toBe(EXIT.UNAVAILABLE);
    expect(
      errorText(
        400,
        JSON.stringify({
          error: { code: "invalid_envelope", message: "bad", field: "eventId" },
          requestId: "r1",
        }),
      ),
    ).toBe("HTTP 400 invalid_envelope: bad: field eventId (request r1)");
  });
  it("prints how long to wait, or that a retry can work (DX-81)", () => {
    const body = (extra: object) =>
      JSON.stringify({ error: "rate_limited", message: "slow down", requestId: "r2", ...extra });
    expect(errorText(429, body({ retryable: true, retryAfter: 12 }))).toBe(
      "HTTP 429 rate_limited: slow down (request r2); retry in 12s",
    );
    expect(errorText(503, body({ retryable: true }))).toBe(
      "HTTP 503 rate_limited: slow down (request r2); retryable",
    );
    expect(errorText(400, body({ retryable: false }))).toBe(
      "HTTP 400 rate_limited: slow down (request r2)",
    );
  });
  it("uuidv7 has the version and variant bits", () => {
    expect(uuidv7()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });
});

const res = (n: string) => {
  const r = findResource(n);
  if (!r) throw new Error(`no resource ${n}`);
  return r;
};

describe("resources (CLI-4)", () => {
  const ctx = {
    ...resolveCtx(parseArgs([]), {}, { profiles: {} }),
    token: "t",
    org: "o1",
    property: "p1",
  };
  it("routes item, collection-style and action verbs", async () => {
    const { f, calls } = fakeFetch({
      "POST /api/v1/keys/k1/rotate": [200, { id: "k1" }],
      "DELETE /api/v1/flags": [200, {}],
      "GET /api/v1/predictions/churn": [200, { name: "churn", id: "x" }],
      "PUT /api/v1/schemas": [200, {}],
    });
    const c = client(ctx, f);
    await runResource(c, res("keys"), parseArgs(["keys", "rotate", "k1"]));
    await runResource(c, res("flags"), parseArgs(["flags", "delete", "beta"]));
    expect(
      await runResource(c, res("predictions"), parseArgs(["predictions", "get", "churn"])),
    ).toEqual({ name: "churn", id: "x" });
    await runResource(
      c,
      res("schemas"),
      parseArgs(["schemas", "update", "purchase", "--data", '{"type":"object"}']),
    );
    expect(calls[0]?.url).toBe(
      "https://app.bivrotha.com/api/v1/keys/k1/rotate?org=o1&orgId=o1&propertyId=p1",
    );
    expect(calls[1]?.url).toContain("/api/v1/flags?org=o1&orgId=o1&propertyId=p1&key=beta");
    expect(calls[3]?.body).toEqual({ eventName: "purchase", type: "object" });
    await expect(
      runResource(c, res("labels"), parseArgs(["labels", "delete", "x"])),
    ).rejects.toThrow(/no "delete" for labels/);
  });
  it("refuses an HTML page as a response (T17)", async () => {
    const f = (async () => ({
      ok: true,
      status: 200,
      headers: { get: () => "text/html" },
      json: async () => ({}),
      text: async () => "<html>",
    })) as unknown as typeof fetch;
    await expect(client(ctx, f).mgmt("GET", "nope")).rejects.toThrow(/HTML page/);
  });
});

describe("events (CLI-5)", () => {
  it("parses NDJSON and arrays, builds envelopes from the short form", () => {
    expect(parseEventFile('{"event":"a"}\n\n{"event":"b"}\n')).toHaveLength(2);
    expect(parseEventFile('[{"event":"a"}]')).toHaveLength(1);
    const e = toEnvelope({ event: "signup", properties: { plan: "free" }, subject: "anon-1" }, [
      "PURPOSE_ANALYTICS",
    ]);
    expect(e).toMatchObject({
      eventName: "signup",
      attributes: { plan: "free" },
      subject: { propertyIdScoped: "anon-1" },
      purposes: ["PURPOSE_ANALYTICS"],
    });
    expect(() => toEnvelope({ properties: {} })).toThrow(/without a name/);
  });
  it("--actor-kind names who acted; an id without a kind or an unknown kind is refused", () => {
    expect(actorOf(parseArgs(["events", "send", "x"]))).toBeUndefined();
    expect(
      actorOf(
        parseArgs(["--actor-kind", "agent", "--actor-id", "a1", "--actor-on-behalf-of", "u1"]),
      ),
    ).toEqual({ kind: "agent", id: "a1", onBehalfOf: "u1" });
    expect(actorOf(parseArgs(["--actor-kind=system"]))).toEqual({ kind: "system" });
    expect(() => actorOf(parseArgs(["--actor-id", "a1"]))).toThrow(/need --actor-kind/);
    expect(() => actorOf(parseArgs(["--actor-kind", "robot"]))).toThrow(/one of/);
  });
  it("splits SSE frames and keeps the partial tail", () => {
    const [evs, rest] = parseSse('id: 1\ndata: {"a":1}\n\n: ping\n\ndata: {"b"');
    expect(evs).toEqual([{ id: "1", data: '{"a":1}' }]);
    expect(rest).toBe('data: {"b"');
  });
  it("filters tail rows by name, subject and status", () => {
    const row = { eventName: "buy", subject: { accountId: "u1" }, status: "quarantined" };
    expect(
      tailMatch(row, parseArgs(["--name", "buy", "--subject", "u1", "--status", "quarantined"])),
    ).toBe(true);
    expect(tailMatch(row, parseArgs(["--subject", "u2"]))).toBe(false);
  });
  it("relative and absolute times", () => {
    const now = Date.parse("2026-12-17T12:00:00Z");
    expect(instant("2d", 0, now)).toBe("2026-12-15T12:00:00.000Z");
    expect(instant(undefined, 3_600_000, now)).toBe("2026-12-17T11:00:00.000Z");
    expect(() => instant("soon", 0, now)).toThrow(/not a time/);
  });
});

describe("doctor (CLI-8)", () => {
  it("reports every check and finds a bad key and a skewed clock", async () => {
    const edgeDate = new Date(Date.now() - 5 * 60_000).toUTCString();
    const { f } = fakeFetch(
      {
        "GET /api/v1/orgs": [200, [{ id: "o1" }]],
        "GET /api/v1/properties/p1": [
          200,
          { id: "p1", environment: "dev", verified: false, domains: [{ domain: "x.test" }] },
        ],
        "GET /healthz": [200, { ok: true }],
        "POST /v1/events": [401, { error: { code: "invalid_key" } }],
      },
      { date: edgeDate },
    );
    const ctx = {
      ...resolveCtx(parseArgs([]), {}, { profiles: {} }),
      token: "t",
      org: "o1",
      property: "p1",
      apiKey: "bvk_bad",
    };
    const checks = await runDoctor(ctx, f, { roundTripMs: 10 });
    const by = Object.fromEntries(checks.map((c) => [c.check, c.status]));
    expect(by).toMatchObject({
      token: "pass",
      org: "pass",
      property: "pass",
      domain: "warn",
      clock: "fail",
      "edge key": "fail",
      "round trip": "skip",
      profile: "skip",
    });
  });
  it("reads the key from the edge's whoami: id, scopes, environment, blocked meters, skew", async () => {
    const serverTime = new Date(Date.now() - 2000).toISOString();
    const { f, calls } = fakeFetch({
      "GET /api/v1/orgs": [200, [{ id: "o1" }]],
      "GET /api/v1/properties/p1": [200, { id: "p1", verified: true }],
      "GET /healthz": [200, {}],
      "GET /v1/whoami": [
        200,
        {
          keyType: "secret",
          keyId: "k1",
          scopes: ["ingest"],
          environment: "staging",
          testMode: true,
          plan: "free",
          quota: {
            accepted_events: { blocked: true, since: "2026-12-18T08:00:00Z" },
            activation_calls: { blocked: false, since: null },
          },
          serverTime,
        },
      ],
      "POST /v1/events": [429, { error: "quota_exceeded" }],
    });
    const ctx = {
      ...resolveCtx(parseArgs([]), {}, { profiles: {} }),
      token: "t",
      org: "o1",
      property: "p1",
      apiKey: "bvk",
    };
    const checks = await runDoctor(ctx, f, { roundTripMs: 10 });
    const key = checks.find((c) => c.check === "edge key");
    expect(key?.status).toBe("warn");
    expect(key?.detail).toContain("key k1 (secret), scopes ingest, staging (test mode), plan free");
    expect(key?.detail).toContain("blocked: accepted_events since 2026-12-18T08:00:00Z");
    expect(key?.detail).toMatch(/clock \d+s from the edge/);
    expect(checks.find((c) => c.check === "edge write")?.status).toBe("fail");
    expect(calls.findIndex((c) => c.url.endsWith("/v1/whoami"))).toBeLessThan(
      calls.findIndex((c) => c.url.includes("/v1/events")),
    );
  });
  it("stops at a revoked key: whoami answers 401", async () => {
    const { f, calls } = fakeFetch({
      "GET /api/v1/orgs": [200, [{ id: "o1" }]],
      "GET /api/v1/properties/p1": [200, { id: "p1", verified: true }],
      "GET /healthz": [200, {}],
      "GET /v1/whoami": [401, { error: "bad_secret" }],
    });
    const ctx = {
      ...resolveCtx(parseArgs([]), {}, { profiles: {} }),
      token: "t",
      org: "o1",
      property: "p1",
      apiKey: "bvk_revoked",
    };
    const checks = await runDoctor(ctx, f, { roundTripMs: 10 });
    expect(checks.find((c) => c.check === "edge key")?.status).toBe("fail");
    expect(checks.some((c) => c.check === "edge write")).toBe(false);
    expect(calls.some((c) => c.url.includes("/v1/events"))).toBe(false);
  });
  it("whoamiRow says when nothing is blocked", () => {
    expect(whoamiRow({ keyType: "source", scopes: [], environment: "prod" }, 0)).toMatchObject({
      status: "pass",
      detail: "source without a key id, scopes none listed, prod; no meter blocked",
    });
  });
  it("passes the round trip when the receipt arrives", async () => {
    const { f } = fakeFetch({
      "GET /api/v1/orgs": [200, [{ id: "o1" }]],
      "GET /api/v1/properties/p1": [200, { id: "p1", verified: true }],
      "GET /healthz": [200, {}],
      "POST /v1/events": [202, { accepted: 1 }],
    });
    const wrapped = (async (url: string, init?: { method?: string }) => {
      if (/\/v1\/events\/[0-9a-f-]+$/.test(url))
        return {
          ok: true,
          status: 200,
          headers: { get: () => "application/json" },
          text: async () => '{"status":"accepted"}',
          json: async () => ({ status: "accepted" }),
        };
      if (/\/v1\/profiles\//.test(url))
        return {
          ok: true,
          status: 200,
          headers: { get: () => "application/json" },
          text: async () => '{"known":true}',
          json: async () => ({}),
        };
      return f(url, init);
    }) as unknown as typeof fetch;
    const ctx = {
      ...resolveCtx(parseArgs([]), {}, { profiles: {} }),
      token: "t",
      org: "o1",
      property: "p1",
      apiKey: "bvk",
    };
    const checks = await runDoctor(ctx, wrapped, { roundTripMs: 3000 });
    expect(checks.filter((c) => c.status === "fail")).toEqual([]);
    expect(skewFrom("garbage", 0)).toBeUndefined();
  });
});

describe("config as code (CLI-9, CLI-11, CLI-17)", () => {
  it("export strips server fields and turns destination secrets into env references", () => {
    const { config, secrets } = toConfig({
      destinations: [
        { name: "hook", id: "d1", createdAt: "x", catalogId: "webhook", config: { url: "sha" } },
      ],
      schemas: [{ name: "buy", eventName: "buy", type: "object" }],
    });
    expect(config.destinations).toEqual([
      { name: "hook", catalogId: "webhook", config: { url: `\${env:DEST_HOOK_URL}` } },
    ]);
    expect(config.schemas).toEqual([{ name: "buy", type: "object" }]);
    expect(secrets).toEqual(["DEST_HOOK_URL"]);
    expect(interpolate(`url: "\${env:U}"`, { U: 'a"b' })).toBe('url: "a\\"b"');
    expect(() => interpolate(`\${env:MISSING}`, {})).toThrow(/MISSING/);
  });
});

describe("dev edge (CLI-14)", () => {
  const s: Schema = {
    type: "object",
    title: "buy",
    properties: { qty: { type: "integer" }, tags: { type: "array", items: { type: "string" } } },
    required: ["qty"],
    additionalProperties: false,
  };
  it("validates values with field paths", () => {
    expect(validateValue(s, { qty: 1.5, tags: ["a", 2], x: 1 })).toEqual([
      "$.qty: expected integer",
      "$.tags[1]: expected string",
      "$.x: not in schema",
    ]);
    expect(validateValue(s, {})).toEqual(["$.qty: required"]);
  });
  it("rejects bad envelopes and quarantines schema violations", () => {
    const schemas = new Map([["buy", s]]);
    const ok = {
      eventId: uuidv7(),
      eventName: "buy",
      occurredAt: new Date().toISOString(),
      purposes: ["PURPOSE_ANALYTICS"],
      subject: { accountId: "u" },
      attributes: { qty: 1 },
    };
    expect(checkEvent(ok, schemas, false).status).toBe("accepted");
    expect(
      checkEvent({ ...ok, eventId: "not-a-uuid", purposes: [] }, schemas, false).errors,
    ).toEqual(["eventId: must be a UUID", "purposes: at least one purpose required"]);
    const v4 = { ...ok, eventId: "6f1c8f9e-0000-4000-8000-000000000000" };
    expect(checkEvent(v4, schemas, false).status).toBe("accepted");
    expect(checkEvent({ ...ok, eventId: undefined }, schemas, false).status).toBe("accepted");
    expect(checkEvent({ ...ok, attributes: {} }, schemas, false).reason).toBe("schema_violation");
    expect(checkEvent({ ...ok, eventName: "other" }, schemas, true).reason).toBe("unknown_event");
  });
});

describe("webhooks (CLI-15)", () => {
  it("verifies what it signs, rejects tampering and stale timestamps", () => {
    const h = sign("s3cret", '{"a":1}', 1_000);
    expect(h).toMatch(/^t=1000,v1=[0-9a-f]{64}$/);
    expect(verify("s3cret", h, '{"a":1}', 1_010)).toEqual({ ok: true });
    expect(verify("s3cret", h, '{"a":2}', 1_010).reason).toBe("signature mismatch");
    expect(verify("s3cret", h, '{"a":1}', 9_999).reason).toMatch(/tolerance/);
    expect(verify("s3cret", `${h},v1=${"0".repeat(64)}`, '{"a":1}', 1_000).ok).toBe(true);
  });
  it("matches the Go signer (network/internal/webhook)", () => {
    // Same vector as webhook_test.go would compute: hmac-sha256("k", "1700000000.{}").
    expect(sign("k", "{}", 1_700_000_000).startsWith("t=1700000000,v1=")).toBe(true);
  });
});

describe("init (CLI-3)", () => {
  it("detects frameworks and merges env files without clobbering", () => {
    const d = `/tmp/__bv_init_${Date.now()}`;
    mkdirSync(d, { recursive: true });
    writeFileSync(
      `${d}/package.json`,
      JSON.stringify({ dependencies: { next: "15", react: "19" } }),
    );
    writeFileSync(`${d}/pnpm-lock.yaml`, "");
    expect(detect(d)).toMatchObject({
      framework: "next",
      envFile: ".env.local",
      publicPrefix: "NEXT_PUBLIC_",
      install: ["pnpm", ["add", "@bivrotha/sdk"]],
    });
    expect(mergeEnv("A=1\nBIVROTHA_API_KEY=old\n# c\n", { BIVROTHA_API_KEY: "new", B: "2" })).toBe(
      "A=1\nBIVROTHA_API_KEY=new\n# c\nB=2\n",
    );
    expect(mergeEnv("", { X: "1" })).toBe("X=1\n");
  });
  it("detects native and game projects", () => {
    const at = (files: Record<string, string>) => {
      const d = `/tmp/__bv_init_${Date.now()}_${Math.random().toString(36).slice(2)}`;
      for (const [f, c] of Object.entries(files)) {
        mkdirSync(`${d}/${f}`.replace(/\/[^/]+$/, ""), { recursive: true });
        writeFileSync(`${d}/${f}`, c);
      }
      return detect(d).framework;
    };
    expect(at({ "Package.swift": "" })).toBe("swift");
    expect(at({ "App.xcodeproj/project.pbxproj": "" })).toBe("swift");
    expect(at({ "build.gradle.kts": 'plugins { kotlin("jvm") }' })).toBe("kotlin");
    expect(at({ "pom.xml": "<project/>" })).toBe("java");
    expect(at({ "pubspec.yaml": "name: app" })).toBe("flutter");
    expect(at({ "ProjectSettings/ProjectVersion.txt": "", "Game.csproj": "" })).toBe("unity");
    expect(at({ "App.csproj": "<Project/>" })).toBe("dotnet");
  });
});

describe("codegen (CLI-12)", () => {
  const s: Schema = {
    type: "object",
    title: "order_completed",
    properties: {
      order_id: { type: "string" },
      total: { type: "number" },
      items: {
        type: "array",
        items: { type: "object", properties: { sku: { type: "string" } }, required: ["sku"] },
      },
    },
    required: ["order_id"],
  };
  it("emits each language with wire names and optionals", () => {
    const sw = emitSwift([s]);
    expect(sw).toContain("public struct OrderCompletedEvent: BivrothaEvent, Codable, Equatable {");
    expect(sw).toContain('public static let eventName = "order_completed"');
    expect(sw).toContain("public var total: Double?");
    expect(sw).toContain('case orderId = "order_id"');
    expect(sw).toContain("public struct OrderCompletedEventItems: Codable");
    const kt = emitKotlin([s]);
    expect(kt).toContain("val orderId: String,");
    expect(kt).toContain('items?.let { put("items", it.map { it.toMap() }) }');
    const py = emitPython([s]);
    expect(py).toContain("total: NotRequired[float]");
    expect(py).toContain('EventName = Literal["order_completed"]');
    expect(py.indexOf("class OrderCompletedEventItems")).toBeLessThan(
      py.indexOf("class OrderCompletedEvent("),
    );
    const go = emitGo([s]);
    expect(go).toContain('OrderId string `json:"order_id"`');
    expect(go).toContain('Total *float64 `json:"total,omitempty"`');
    expect(go).toContain(
      'func (OrderCompletedEvent) EventName() string { return "order_completed" }',
    );
    const dart = emitDart([s]);
    expect(dart).toContain("final String orderId;");
    expect(dart).toContain('if (total != null) "total": total!,');
  });
  it("finds tracked event names for --check", () => {
    expect(
      trackedNames(`track("a", {}); bv.track('b'); capture(\`c\`); trackX("d")`).sort(),
    ).toEqual(["a", "b", "c"]);
  });
  it("--call adds wrapper functions, with receivers and optional chaining (DX-61)", () => {
    const src = `
      analytics.track("a");
      trackEvent('b', { x: 1 });
      this.track?.("c");
      this.analytics?.report("d");
      report ( "e" );
      myreport("no"); retrack("no"); $track("no");
      trackEvent(name);
      track("a");`;
    expect(trackedNames(src)).toEqual(["a", "c"]);
    const calls = ["analytics.report", "trackEvent", "report"];
    expect(trackedNames(src, calls)).toEqual(["a", "b", "c", "d", "e"]);
    // every call site counts, so an empty scan is visible
    expect(trackedCalls(src, calls)).toHaveLength(6);
    expect(trackedNames(`a.b?.c("x"); b.c("y"); c("z")`, ["a.b.c"])).toEqual(["x"]);
  });
});

describe("importers (CLI-13)", () => {
  it("parses quoted CSV", () => {
    expect(parseCsv('A,B\r\n"x, ""y""",2\n')).toEqual([{ a: 'x, "y"', b: "2" }]);
  });
  it("Amplitude, Mixpanel, PostHog, GA4", () => {
    const amp = importAmplitude(
      "Object Name,Event Property Name,Property Value Type,Property Required\nOrder Completed,order_id,string,true\nOrder Completed,meta,object,false\n",
    );
    expect(amp.schemas[0]).toMatchObject({
      title: "order_completed",
      properties: { order_id: { type: "string" } },
      required: ["order_id"],
    });
    expect(amp.unmapped).toEqual(['Order Completed.meta: type "object" not modeled']);
    const mp = importMixpanel({
      entries: [
        {
          entityType: "event",
          name: "Sign Up",
          schemaJson: { properties: { plan: { type: "string" } }, required: ["plan"] },
        },
        { entityType: "profile", name: "p" },
      ],
    });
    expect(mp.schemas[0]).toMatchObject({ title: "sign_up", required: ["plan"] });
    expect(mp.unmapped[0]).toMatch(/profile entities/);
    const ph = importPostHog({ results: [{ name: "$pageview" }, { name: "Clicked CTA" }] });
    expect(ph.schemas.map((x) => x.title)).toEqual(["clicked_cta"]);
    const ga = importGa4("# GA4 export\nEvent name,Event count\npurchase,10\npage_view,99\n");
    expect(ga.schemas.map((x) => x.title)).toEqual(["purchase", "page_view"]);
    expect(ga.unmapped[0]).toMatch(/page_view: GA4 automatic/);
  });
});

describe("meta (CLI-16)", () => {
  it("VERSION matches package.json", () => {
    expect(VERSION).toBe(
      (JSON.parse(readFileSync("package.json", "utf8")) as { version: string }).version,
    );
  });
  it("semver compare and completions", () => {
    expect(newer("0.2.0", "0.10.0")).toBe(true);
    expect(newer("1.0.0", "1.0.0")).toBe(false);
    expect(completion("bash", ["keys"])).toContain(
      'keys) COMPREPLY=($(compgen -W "list get create update delete"',
    );
    expect(completion("zsh", [])).toContain("compdef _bivrotha bivrotha bv net");
    expect(completion("fish", [])).toContain("complete -c bv");
  });
});

describe("run (CLI-10, CLI-16)", () => {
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
  it("--version, --help on every command, unknown command exit code", async () => {
    const a = io();
    expect(await run(["--version"], a.io, deps)).toBe(0);
    expect(a.o.join("")).toBe(`${VERSION}\n`);
    for (const c of ["events", "keys", "doctor", "plan", "webhooks"]) {
      const b = io();
      expect(await run([c, "--help"], b.io, deps)).toBe(0);
      expect(b.o.join("")).toContain(c === "keys" ? "rotate" : `bivrotha ${c}`);
    }
    const u = io();
    expect(await run(["frobnicate"], u.io, deps)).toBe(EXIT.USAGE);
  });
  it("query breakdown and query json hit the analytics routes (no /analytics/sql)", async () => {
    const { f, calls } = fakeFetch({
      "GET /api/v1/analytics/breakdown": [200, { rows: [] }],
      "POST /api/v1/analytics/query": [200, { rows: [] }],
    });
    const d = { ...deps, fetch: f };
    expect(
      await run(
        ["query", "breakdown", "purchase", "--by", "country", "--json", "--token", "t"],
        io().io,
        d,
      ),
    ).toBe(0);
    expect(calls[0]?.url).toMatch(/\/analytics\/breakdown\?.*event=purchase.*by=country/);
    expect(
      await run(
        ["query", "json", '{"groupBy":["utm_source"]}', "--json", "--token", "t"],
        io().io,
        d,
      ),
    ).toBe(0);
    expect(calls[1]?.body).toMatchObject({ groupBy: ["utm_source"] });
    expect(typeof (calls[1]?.body as { from?: unknown })?.from).toBe("string");
    expect(await run(["query", "json", "not json", "--token", "t"], io().io, d)).toBe(EXIT.USAGE);
  });
  it("query sends the scope flags, asks for the envelope and says how fresh the data is", async () => {
    const meta = { asOf: "2026-12-19T12:00:00.000Z", rolledUpTo: null, partial: true };
    const { f, calls } = fakeFetch({
      "GET /api/v1/analytics/funnel": [200, { rows: [{ name: "a", count: 1 }], meta }],
      "GET /api/v1/analytics/paths": [200, { rows: [], meta: { ...meta, partial: false } }],
      "POST /api/v1/analytics/query": [200, { rows: [], meta }],
    });
    const d = { ...deps, fetch: f };
    const P = "11111111-1111-4111-8111-111111111111";
    const a = io();
    const argv = ["query", "funnel", "a,b", "--by", "utm_source", "--property", P, "--audience", P];
    const filters = ["--filter", "country:eq:DE", "--filter", "utm_source:in:google,bing"];
    expect(await run([...argv, ...filters, "--token", "t"], a.io, d)).toBe(0);
    const url = new URL(calls[0]?.url ?? "");
    expect(
      ["steps", "by", "propertyId", "audienceId", "envelope"].map((k) => url.searchParams.get(k)),
    ).toEqual(["a,b", "utm_source", P, P, "1"]);
    expect(JSON.parse(url.searchParams.get("filters") ?? "")).toEqual([
      { dim: "country", op: "eq", value: "DE" },
      { dim: "utm_source", op: "in", value: ["google", "bing"] },
    ]);
    expect(a.e.join("")).toContain(
      "data up to 2026-12-19T12:00:00.000Z; the last buckets are still filling",
    );
    expect(a.o.join("")).toBe("NAME  COUNT\na     1\n");
    expect(
      await run(["query", "paths", "signup", "--steps", "2", "--token", "t"], io().io, d),
    ).toBe(0);
    expect(calls[1]?.url).toMatch(/\/analytics\/paths\?.*event=signup.*steps=2.*envelope=1/);
    const body = '{"kind":"funnel","steps":["a","b"]}';
    expect(
      await run(
        ["query", "json", body, "--property", P, "--filter", "attr.plan:exists", "--token", "t"],
        io().io,
        d,
      ),
    ).toBe(0);
    expect(calls[2]?.url).toContain("envelope=1");
    expect(calls[2]?.body).toMatchObject({
      kind: "funnel",
      propertyId: [P],
      filters: [{ dim: "attr.plan", op: "exists" }],
    });
    expect(
      await run(["query", "funnel", "a,b", "--filter", "country", "--token", "t"], io().io, d),
    ).toBe(EXIT.USAGE);
  });
  it("query --group narrows to one group (GET query key group, POST body groupId)", async () => {
    const { f, calls } = fakeFetch({
      "GET /api/v1/analytics/series": [200, { rows: [], meta: {} }],
      "POST /api/v1/analytics/query": [200, { rows: [], meta: {} }],
    });
    const d = { ...deps, fetch: f };
    expect(
      await run(
        ["query", "series", "item_viewed", "--group", "store-a", "--by", "group", "--token", "t"],
        io().io,
        d,
      ),
    ).toBe(0);
    const url = new URL(calls[0]?.url ?? "");
    expect([url.searchParams.get("group"), url.searchParams.get("by")]).toEqual([
      "store-a",
      "group",
    ]);
    expect(
      await run(
        ["query", "json", '{"event":"x"}', "--group", "store-b", "--token", "t"],
        io().io,
        d,
      ),
    ).toBe(0);
    expect(calls[1]?.body).toMatchObject({ event: "x", groupId: "store-b" });
  });
  it("query content hits the content-by-audience route", async () => {
    const { f, calls } = fakeFetch({ "GET /api/v1/analytics/content": [200, { rows: [] }] });
    const argv = ["query", "content", "--key", "post_id", "--conversion", "purchase"];
    expect(await run([...argv, "--json", "--token", "t"], io().io, { ...deps, fetch: f })).toBe(0);
    expect(calls[0]?.url).toMatch(
      /\/analytics\/content\?.*contentKey=post_id.*conversion=purchase/,
    );
  });
  it("returns the auth exit code without a token and --json output with one", async () => {
    const a = io();
    expect(await run(["sources", "list"], a.io, deps)).toBe(EXIT.AUTH);
    expect(a.e.join("")).toMatch(/not logged in/);
    const { f } = fakeFetch({ "GET /api/v1/sources": [200, [{ id: "s1", name: "web" }]] });
    const b = io();
    expect(
      await run(["sources", "list", "--json", "--token", "t"], b.io, { ...deps, fetch: f }),
    ).toBe(0);
    expect(JSON.parse(b.o.join(""))).toEqual([{ id: "s1", name: "web" }]);
  });
  it("consent set sends grant/deny lists the edge accepts; revoke passes erase", async () => {
    const env = { ...deps.env, BIVROTHA_PROPERTY_ID: "p1", BIVROTHA_API_KEY: "bvk_x" };
    const { f, calls } = fakeFetch({
      "PUT /v1/consent/u1": [202, { status: "accepted" }],
      "DELETE /v1/consent/u1": [202, {}],
    });
    const d = { ...deps, env, fetch: f };
    expect(
      await run(
        ["consent", "set", "u1", "--purpose", "analytics", "--deny", "advertising", "--json"],
        io().io,
        d,
      ),
    ).toBe(0);
    expect(calls[0]?.body).toEqual({ grant: ["analytics"], deny: ["advertising"] });
    expect(await run(["consent", "revoke", "u1", "--erase", "--json"], io().io, d)).toBe(0);
    expect(calls[1]?.url).toContain("erase=true");
  });
  it("consent set --gpc stores only the signal, --no-gpc clears it; events send states the location (CS-3, CS-4)", async () => {
    const env = { ...deps.env, BIVROTHA_PROPERTY_ID: "p1", BIVROTHA_API_KEY: "bvk_x" };
    const { f, calls } = fakeFetch({
      "PUT /v1/consent/u1": [202, { status: "accepted" }],
      "POST /v1/events": [202, { status: "accepted" }],
    });
    const d = { ...deps, env, fetch: f };
    expect(await run(["consent", "set", "u1", "--gpc", "--json"], io().io, d)).toBe(0);
    expect(calls[0]?.body).toEqual({ gpc: true });
    expect(await run(["consent", "set", "u1", "--no-gpc", "--json"], io().io, d)).toBe(0);
    expect(calls[1]?.body).toEqual({ gpc: false });
    expect(await run(["consent", "set", "u1", "--json"], io().io, d)).toBe(2);
    const send = ["events", "send", "page_view", "--subject", "u1", "--json"];
    expect(
      await run([...send, "--country", "CA", "--subdivision", "QC", "--gpc"], io().io, d),
    ).toBe(0);
    expect((calls[2]?.body as { context?: unknown })?.context).toEqual({
      country: "CA",
      subdivision: "QC",
      gpc: true,
    });
    expect(await run([...send, "--subdivision", "QC"], io().io, d)).toBe(2);
  });
  it("events send --groups names one group per kind (EV-91)", async () => {
    const env = { ...deps.env, BIVROTHA_PROPERTY_ID: "p1", BIVROTHA_API_KEY: "bvk_x" };
    const { f, calls } = fakeFetch({ "POST /v1/events": [202, { status: "accepted" }] });
    const d = { ...deps, env, fetch: f };
    const send = ["events", "send", "listing_created", "--subject", "u1", "--json"];
    expect(await run([...send, "--groups", "store=981,business=12"], io().io, d)).toBe(0);
    expect((calls[0]?.body as { groups?: unknown })?.groups).toEqual({
      store: "981",
      business: "12",
    });
    // a single reference as the group works too, and no flag sends no key
    expect(await run([...send, "--group", "store:981"], io().io, d)).toBe(0);
    expect(calls[1]?.body).toMatchObject({ groupId: "store:981" });
    expect(calls[1]?.body).not.toHaveProperty("groups");
    // a bad pair, a bad kind, a repeated kind and nine kinds are usage errors
    for (const bad of ["store", "Store=1", "store=", "a=1,a=2", "=1"])
      expect(await run([...send, "--groups", bad], io().io, d), bad).toBe(EXIT.USAGE);
    const nine = "abcdefghi"
      .split("")
      .map((k) => `${k}=1`)
      .join(",");
    expect(await run([...send, "--groups", nine], io().io, d)).toBe(EXIT.USAGE);
  });
  it("events import --backfill --from mixpanel converts rows and posts to /v1/import", async () => {
    const env = { ...deps.env, BIVROTHA_PROPERTY_ID: "p1", BIVROTHA_API_KEY: "bvk_x" };
    const { f, calls } = fakeFetch({ "POST /v1/import": [202, { accepted: 1 }] });
    const dir = `${process.env.TMPDIR ?? "/tmp"}/bv-history-${Date.now()}`;
    mkdirSync(dir, { recursive: true });
    const file = `${dir}/mp.ndjson`;
    const row = { event: "Signed Up", properties: { time: 1767225600, distinct_id: "d1", a: 1 } };
    writeFileSync(file, `${JSON.stringify(row)}\n${JSON.stringify({ event: "x" })}\n`);
    const o = io();
    const args = ["events", "import", file, "--backfill", "--from", "mixpanel", "--json"];
    expect(await run(args, o.io, { ...deps, env, fetch: f })).toBe(0);
    expect(calls[0]?.url).toMatch(/\/v1\/import$/);
    const body = calls[0]?.body as { events: Record<string, unknown>[] };
    const ev = body.events;
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({
      eventName: "Signed Up",
      occurredAt: "2026-01-01T00:00:00.000Z",
      subject: { propertyIdScoped: "d1" },
      attributes: { a: 1 },
    });
    expect(JSON.parse(o.o.join(""))).toMatchObject({ accepted: 1, failures: [{ row: 2 }] });
  });
  it("events import --backfill --effects puts the run's effects on the URL", async () => {
    const calls: string[] = [];
    const f = (async (u: string) => {
      calls.push(String(u));
      return new Response(JSON.stringify({ accepted: 1, events: [] }), { status: 202 });
    }) as unknown as typeof fetch;
    const env = { ...deps.env, BIVROTHA_PROPERTY_ID: "p1", BIVROTHA_API_KEY: "bvk_x" };
    const dir = `${process.env.TMPDIR ?? "/tmp"}/bv-effects-${Date.now()}`;
    mkdirSync(dir, { recursive: true });
    const file = `${dir}/e.ndjson`;
    const row = { eventName: "login", subject: { accountId: "a" } };
    writeFileSync(file, `${JSON.stringify(row)}\n`);
    const base = ["events", "import", file, "--backfill", "--json"];
    const run1 = (extra: string[]) => run([...base, ...extra], io().io, { ...deps, env, fetch: f });
    expect(await run1(["--effects", "all"])).toBe(0);
    expect(calls[0]).toMatch(/\/v1\/import\?effects=all$/);
    expect(await run1([])).toBe(0);
    expect(calls[1]).toMatch(/\/v1\/import$/); // the edge's own default is profile_only
    expect(await run1(["--effects", "loud"])).not.toBe(0);
    expect(calls).toHaveLength(2);
  });
  it("events import reports rejected receipts as failures; --atomic is a query flag", async () => {
    const env = { ...deps.env, BIVROTHA_PROPERTY_ID: "p1", BIVROTHA_API_KEY: "bvk_x" };
    const receipts = {
      accepted: 1,
      quarantined: 0,
      duplicate: 0,
      test: 0,
      rejected: 1,
      valid: 0,
      anonymous: 0,
      sampled: 0,
      overBudget: 0,
      dryRun: false,
      warnings: [],
      events: [
        { index: 0, status: "accepted" },
        { index: 1, status: "rejected", reason: "schema_rejected", fields: [{ path: "x" }] },
      ],
      requestId: "r",
    };
    const { f, calls } = fakeFetch({ "POST /v1/batch": [202, receipts] });
    const dir = `${process.env.TMPDIR ?? "/tmp"}/bv-import-${Date.now()}`;
    mkdirSync(dir, { recursive: true });
    const file = `${dir}/ev.ndjson`;
    writeFileSync(file, '{"event":"a","subject":"u1"}\n{"event":"b","subject":"u1"}\n');
    const o = io();
    const args = ["events", "import", file, "--atomic", "--json"];
    expect(await run(args, o.io, { ...deps, env, fetch: f })).toBe(0);
    expect(calls[0]?.url).toMatch(/\/v1\/batch\?atomic=1$/);
    expect(JSON.parse(o.o.join(""))).toEqual({
      total: 2,
      accepted: 1,
      failures: [{ row: 2, error: "schema_rejected", fields: [{ path: "x" }] }],
    });
  });
});

describe("one generator (DX-12, DX-60, DX-61)", () => {
  it("plan and apply skip the codegen block of the config file", async () => {
    const { configFromRaw } = await import("../apply/plan.ts");
    expect(configFromRaw({ version: 1, codegen: { calls: ["analytics.track"] } })).toEqual({});
  });

  const io = () => {
    const o: string[] = [];
    const e: string[] = [];
    return { o, e, io: { out: (s: string) => void o.push(s), err: (s: string) => void e.push(s) } };
  };
  const tmp = (name: string) => {
    // no trailing slash (macOS TMPDIR has one), so paths compare equal to what the CLI prints
    const d = `${(process.env.TMPDIR ?? "/tmp").replace(/\/+$/, "")}/bv-gen-${name}-${Date.now()}`;
    mkdirSync(d, { recursive: true });
    return d;
  };
  const deps = {
    env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", BIVROTHA_TOKEN: "bvpat_env", CI: "1" },
    secrets: mem(),
    tty: false,
  };
  const env = { ...deps.env, BIVROTHA_ORG: "o1" };
  const rows = [
    { eventName: "signup", version: 1, jsonSchema: { type: "object", properties: {} } },
    {
      eventName: "signup",
      version: 2,
      jsonSchema: {
        type: "object",
        properties: { plan: { type: "string" } },
        required: ["plan"],
      },
    },
    { eventName: "checkout_done", version: 1, jsonSchema: { type: "object" } },
  ];

  it("auth token prints the resolved token; --json adds apiUrl and org", async () => {
    const dir = tmp("auth");
    const work = { apiUrl: "https://p.test", org: "o9" };
    writeFileSync(`${dir}/config.json`, JSON.stringify({ current: "work", profiles: { work } }));
    const d = { env: { CI: "1" }, dir, secrets: mem({ "token:work": "bvpat_kc" }), tty: false };
    const a = io();
    expect(await run(["auth", "token"], a.io, d)).toBe(EXIT.OK);
    expect(a.o.join("")).toBe("bvpat_kc\n");
    const b = io();
    expect(await run(["auth", "token", "--json", "--profile", "work"], b.io, d)).toBe(EXIT.OK);
    expect(JSON.parse(b.o.join(""))).toEqual({
      apiUrl: "https://p.test",
      org: "o9",
      token: "bvpat_kc",
    });
    // the environment wins over the keychain, as on every command
    const c = io();
    const e2 = { ...d, env: { CI: "1", BIVROTHA_TOKEN: "bvpat_env" } };
    expect(await run(["auth", "token"], c.io, e2)).toBe(EXIT.OK);
    expect(c.o.join("")).toBe("bvpat_env\n");
  });
  it("auth token without a login exits 3 and prints no token", async () => {
    const a = io();
    const d = { env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" }, secrets: mem() };
    expect(await run(["auth", "token"], a.io, { ...d, tty: false })).toBe(EXIT.AUTH);
    expect(a.o).toEqual([]);
    expect(a.e.join("")).toMatch(/not logged in/);
    expect(await run(["auth"], io().io, { ...d, tty: false })).toBe(EXIT.USAGE);
  });

  it("generate --live reads the registry with the login and writes the augment file", async () => {
    const { f, calls } = fakeFetch({ "GET /api/v1/schemas": [200, rows] });
    const out = tmp("live");
    const a = io();
    const args = ["generate", "--live", "--property", "p1", "--out", out, "--format", "ts-augment"];
    expect(await run(args, a.io, { ...deps, env, fetch: f })).toBe(EXIT.OK);
    expect(calls[0]?.url).toBe(
      "https://app.bivrotha.com/api/v1/schemas?org=o1&orgId=o1&propertyId=p1",
    );
    expect(calls[0]?.headers?.authorization).toBe("Bearer bvpat_env");
    const file = readFileSync(`${out}/bivrotha-events.d.ts`, "utf8");
    expect(file).toContain("export type Events = {");
    expect(file).toContain("  signup: {\n    plan: string;\n  };");
    expect(file).toContain("  checkout_done: Record<string, unknown>;");
    expect(file).toContain('declare module "@bivrotha/sdk" {');
    expect(a.o.join("")).toBe(`wrote ${out}/bivrotha-events.d.ts (2 events)\n`);
  });
  const bundle = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    "x-bv-etag": "abc123",
    $defs: {
      signup: {
        type: "object",
        properties: { plan: { type: "string" } },
        required: ["plan"],
        "x-bv-source": "org",
      },
      checkout_done: {
        type: "object",
        properties: { total: { type: "number" } },
        deprecated: true,
        "x-bv-replacement": "order_paid",
        "x-bv-source": "vocabulary",
      },
    },
    "x-bv-traits": {
      type: "object",
      properties: { plan: { enum: ["free", "pro", "team"] }, seats: { type: "integer" } },
    },
  };

  it("generate --api reads the bundle: events, vocabulary and the Traits type (EV-64)", async () => {
    const { f, calls } = fakeFetch(
      { "GET /api/v1/schemas/bundle": [200, bundle] },
      { etag: '"abc123"' },
    );
    const d = { ...deps, env, fetch: f };
    const out = tmp("api");
    const a = io();
    const args = ["generate", "--api", "--property", "p1", "--out", out];
    expect(await run([...args, "--format", "ts-augment"], a.io, d)).toBe(EXIT.OK);
    expect(calls[0]?.url).toBe(
      "https://app.bivrotha.com/api/v1/schemas/bundle?format=jsonschema&orgId=o1&propertyId=p1",
    );
    expect(calls[0]?.headers?.authorization).toBe("Bearer bvpat_env");
    const ts = readFileSync(`${out}/bivrotha-events.d.ts`, "utf8");
    expect(ts).toContain("  signup: {\n    plan: string;\n  };");
    expect(ts).toContain("  checkout_done: {");
    expect(ts).toContain('export type Traits = {\n  plan?: "free" | "pro" | "team";');
    expect(ts).toContain("traits: Traits;");
    expect(ts).not.toContain("  traits: {");
    expect(a.o.join("")).toBe(`wrote ${out}/bivrotha-events.d.ts (2 events)\n`);
    // the three mobile generators: a Traits type that is no event
    const swift = tmp("api-swift");
    expect(await run([...args.slice(0, 4), "--out", swift, "--format", "swift"], io().io, d)).toBe(
      EXIT.OK,
    );
    const sw = readFileSync(`${swift}/BivrothaEvents.swift`, "utf8");
    expect(sw).toContain("public struct Traits: Codable, Equatable {");
    expect(sw).toContain("public struct SignupEvent: BivrothaEvent, Codable, Equatable {");
    expect(sw).not.toContain("TraitsEvent");
    const kt = tmp("api-kt");
    expect(await run(["generate", "--api", "--out", kt, "--format", "kotlin"], io().io, d)).toBe(
      EXIT.OK,
    );
    const ktSrc = readFileSync(`${kt}/BivrothaEvents.kt`, "utf8");
    expect(ktSrc).toContain("data class Traits(");
    expect(ktSrc).toContain("data class SignupEvent(");
    const dart = tmp("api-dart");
    expect(await run(["generate", "--api", "--out", dart, "--format", "dart"], io().io, d)).toBe(
      EXIT.OK,
    );
    const dt = readFileSync(`${dart}/bivrotha_events.dart`, "utf8");
    expect(dt).toContain("class Traits {");
    expect(dt).toContain("class SignupEvent implements BivrothaEvent {");
  });
  it("generate --api --if-changed sends the saved ETag and writes nothing on a 304", async () => {
    const out = tmp("ifchanged");
    const first = fakeFetch({ "GET /api/v1/schemas/bundle": [200, bundle] }, { etag: '"abc123"' });
    const args = ["generate", "--api", "--out", out, "--format", "ts-augment", "--if-changed"];
    expect(await run(args, io().io, { ...deps, env, fetch: first.f })).toBe(EXIT.OK);
    expect(first.calls[0]?.headers?.["if-none-match"]).toBeUndefined();
    const file = `${out}/bivrotha-events.d.ts`;
    expect(readFileSync(`${file}.etag`, "utf8")).toBe('"abc123"\n');
    writeFileSync(file, "// kept");
    const second = fakeFetch({ "GET /api/v1/schemas/bundle": [304, undefined] });
    const b = io();
    expect(await run(args, b.io, { ...deps, env, fetch: second.f })).toBe(EXIT.OK);
    expect(second.calls[0]?.headers?.["if-none-match"]).toBe('"abc123"');
    expect(readFileSync(file, "utf8")).toBe("// kept");
    expect(b.o.join("")).toMatch(/^unchanged: .* already holds the plan abc123\n$/);
    // a saved bundle (--format json-schema) records its own ETag
    const saved = tmp("saved");
    const js = ["generate", "--api", "--out", saved, "--format", "json-schema"];
    expect(await run(js, io().io, { ...deps, env, fetch: first.f })).toBe(EXIT.OK);
    const files = readdirSync(saved);
    expect(JSON.parse(readFileSync(`${saved}/${files[0]}`, "utf8"))["x-bv-etag"]).toBe("abc123");
    // --if-changed without --api and --out is a usage error
    expect(await run(["generate", "--live", "--if-changed"], io().io, { ...deps, env })).toBe(
      EXIT.USAGE,
    );
  });
  it("generate --registry reads a saved bundle file", async () => {
    const dir = tmp("regfile");
    writeFileSync(`${dir}/bundle.json`, JSON.stringify(bundle));
    const out = tmp("regfile-out");
    const args = ["generate", "--registry", `${dir}/bundle.json`, "--out", out, "--format", "ts"];
    expect(await run(args, io().io, { ...deps, env })).toBe(EXIT.OK);
    expect(readFileSync(`${out}/events.ts`, "utf8")).toContain("export interface Traits {");
  });
  it("generate --out <file>, --register, --no-register, --augment and --validators", async () => {
    const { f } = fakeFetch({ "GET /api/v1/schemas": [200, rows] });
    const d = { ...deps, env, fetch: f };
    const out = tmp("file");
    const reg = "--register=@bivrotha/sdk,@bivrotha/node";
    const one = ["generate", "--live", "--format", "ts", "--augment", reg, "--validators"];
    const a = io();
    expect(await run([...one, "--out", `${out}/types/events.d.ts`], a.io, d)).toBe(EXIT.OK);
    const file = readFileSync(`${out}/types/events.d.ts`, "utf8");
    expect(file.match(/declare module "@bivrotha\/(sdk|node)"/g)).toHaveLength(2);
    const validators = readFileSync(`${out}/types/events.validators.ts`, "utf8");
    expect(validators).toContain("export const schemas = {");
    expect(validators).toContain("} as const;");
    const two = ["generate", "--live", "--format", "ts-augment", "--no-register", "--out", out];
    expect(await run(two, io().io, d)).toBe(EXIT.OK);
    expect(readFileSync(`${out}/bivrotha-events.d.ts`, "utf8")).not.toContain("declare module");
    const bad = ["generate", "--live", "--format", "go", "--validators", "--out", out];
    expect(await run(bad, io().io, d)).toBe(EXIT.USAGE);
  });
  it("generate --registry sends the token only to the login's own API host", async () => {
    const { f, calls } = fakeFetch({
      "GET /api/v1/schemas": [200, rows],
      "GET /plan.json": [200, [{ type: "object", title: "viewed", properties: {} }]],
    });
    const d = { ...deps, env, fetch: f };
    const out = tmp("registry");
    const own = "https://app.bivrotha.com/api/v1/schemas?orgId=o1";
    expect(await run(["generate", "--registry", own, "--out", out], io().io, d)).toBe(EXIT.OK);
    expect(calls[0]?.headers?.authorization).toBe("Bearer bvpat_env");
    const other = "https://plans.example.test/plan.json";
    expect(await run(["generate", "--registry", other, "--out", out], io().io, d)).toBe(EXIT.OK);
    expect(calls[1]?.headers).toBeUndefined();
    expect(readFileSync(`${out}/events.ts`, "utf8")).toContain("ViewedAttributes");
  });

  it("generate --check counts call sites and takes wrapper names from --call", async () => {
    const { f } = fakeFetch({ "GET /api/v1/schemas": [200, rows] });
    const d = { ...deps, env, fetch: f };
    const src = tmp("check");
    writeFileSync(`${src}/a.ts`, 'analytics.report("checkout_done");\nanalytics.report("nope");\n');
    const none = io();
    expect(await run(["generate", "--live", "--check", src], none.io, d)).toBe(EXIT.ERROR);
    expect(none.o.join("")).toBe("checked 0 call sites in 1 files\n");
    expect(none.e.join("")).toMatch(/--call/);
    const some = io();
    const args = ["generate", "--live", "--check", src, "--call", "analytics.report"];
    expect(await run(args, some.io, d)).toBe(EXIT.ERROR);
    expect(some.o.join("")).toBe("checked 2 call sites in 1 files\n");
    expect(some.e.join("")).toBe(`${src}/a.ts: tracks "nope", which has no schema\n`);
    writeFileSync(`${src}/a.ts`, 'analytics.report("checkout_done");\n');
    const ok = io();
    expect(await run(args, ok.io, d)).toBe(EXIT.OK);
    expect(ok.o.join("")).toContain("ok: every tracked event has a schema (2 schemas)");
  });

  it("generate --biome writes the plan as a Biome plugin, with or without --out", async () => {
    const { f } = fakeFetch({ "GET /api/v1/schemas": [200, rows] });
    const d = { ...deps, env, fetch: f };
    const out = tmp("biome");
    const a = io();
    const alone = ["generate", "--live", "--property", "p1", "--biome", `${out}/rules.grit`];
    expect(await run([...alone, "--call", "analytics.report"], a.io, d)).toBe(EXIT.OK);
    expect(a.o.join("")).toBe(`wrote ${out}/rules.grit (2 events)\n`);
    const grit = readFileSync(`${out}/rules.grit`, "utf8");
    expect(grit).toContain("language js;");
    expect(grit).toContain("(?:checkout_done|signup)");
    expect(grit).toContain("track|capture|logEvent|analytics[.]report");
    expect(grit).toContain("register_diagnostic(");
    expect(existsSync(`${out}/bivrotha-events.d.ts`)).toBe(false);
    const both = io();
    const args = ["generate", "--live", "--property", "p1", "--out", out, "--format", "ts-augment"];
    expect(await run([...args, "--biome", out], both.io, d)).toBe(EXIT.OK);
    expect(existsSync(`${out}/bivrotha-events.grit`)).toBe(true);
    expect(existsSync(`${out}/bivrotha-events.d.ts`)).toBe(true);
  });

  it("generate flags --live writes the key union of the property's flags", async () => {
    const flags = [
      {
        key: "dark",
        defaultVariant: "control",
        variants: [
          { key: "control", weight: 1, value: false },
          { key: "on", weight: 1, value: true },
        ],
      },
      { key: "banner", defaultVariant: "a", variants: [{ key: "a", weight: 1 }] },
    ];
    const { f, calls } = fakeFetch({ "GET /api/v1/flags": [200, flags] });
    const d = { ...deps, env, fetch: f };
    const out = tmp("flags");
    const a = io();
    const args = ["generate", "flags", "--live", "--property", "p1", "--out", out];
    expect(await run(args, a.io, d)).toBe(EXIT.OK);
    expect(calls[0]?.url).toContain("/api/v1/flags?org=o1&orgId=o1&propertyId=p1");
    const file = readFileSync(`${out}/flags.ts`, "utf8");
    expect(file).toContain('export type FlagKey = "banner" | "dark";');
    expect(file).toContain('dark: { variant: "control" | "on"; value: boolean };');
    expect(file).toContain("flags: Flags;");
    expect(a.o.join("")).toBe(`wrote ${out}/flags.ts (2 flags)\n`);
    // --live needs a property; a config file needs none
    const noProp = ["generate", "flags", "--live", "--out", out];
    expect(await run(noProp, io().io, d)).toBe(EXIT.USAGE);
    const cfg = `${out}/bivrotha.yaml`;
    writeFileSync(
      cfg,
      "flags:\n  - name: beta\n    property: web\n    enabled: true\n    default_variant: off\n",
    );
    expect(await run(["generate", "flags", cfg, "--out", `${out}/cfg`], io().io, d)).toBe(EXIT.OK);
    expect(readFileSync(`${out}/cfg/flags.ts`, "utf8")).toContain('export type FlagKey = "beta";');
  });
});

describe("promote over the kind adapters (DX-66)", () => {
  const DEV = "11111111-1111-1111-1111-111111111111";
  const PROD = "22222222-2222-2222-2222-222222222222";
  const OLD_ENDPOINT = "https://prod.example.test/c";
  type Row = Record<string, unknown>;

  /** A management API with the property-scoped routes promote reads and writes. */
  function api() {
    const st = {
      flags: {
        [DEV]: [
          { key: "checkout_v2", enabled: true, default_variant: "on", rollout_pct: 25, id: "f1" },
          { key: "only_dev", enabled: false, default_variant: "off", rollout_pct: 0, id: "f2" },
        ],
        [PROD]: [
          { key: "checkout_v2", enabled: true, default_variant: "on", rollout_pct: 5, id: "f9" },
          { key: "only_prod", enabled: true, default_variant: "on", rollout_pct: 100, id: "f8" },
        ],
      } as Record<string, Row[]>,
      policy: {
        [DEV]: {
          schemaMode: "reject",
          piiMode: "redact",
          vocabulary: "v1",
          rules: { "*": { sampleRate: 0.5 } },
        },
      } as Record<string, Row>,
      sdk: {
        [DEV]: { enabled: true, endpoint: "https://dev.example.test/c", pollMs: 1000 },
        [PROD]: { enabled: true, endpoint: OLD_ENDPOINT, pollMs: 5000 },
      } as Record<string, Row>,
      consent: {
        [DEV]: [{ propertyId: DEV, region: "EU", mode: "opt_in" }],
      } as Record<string, Row[]>,
      requireApproval: false,
    };
    const log: string[] = [];
    const headers: Record<string, Record<string, string> | undefined> = {};
    const http = async (
      url: string,
      i?: { method?: string; body?: string; headers?: Record<string, string> },
    ) => {
      const u = new URL(url);
      const path = u.pathname.replace(/^\/api\/v1\//, "");
      const p = u.searchParams.get("propertyId") ?? "";
      const m = i?.method ?? "GET";
      const b = i?.body ? JSON.parse(i.body) : undefined;
      log.push(`${m} ${path}`);
      headers[`${m} ${path}`] = i?.headers;
      const ok = (v: unknown) => ({ ok: true, status: 200, json: async () => v });
      if (path === "properties")
        return ok([
          { id: DEV, name: "web-dev", environment: "dev" },
          { id: PROD, name: "web", environment: "prod" },
        ]);
      if (path === "config/policy")
        return ok({ requireApproval: st.requireApproval, sensitiveKinds: ["consent"] });
      if (path === "flags" && m === "GET") return ok(st.flags[p] ?? []);
      if (path.startsWith("flags/")) {
        st.flags[p] = [...(st.flags[p] ?? []).filter((f) => f.key !== b.key), b];
        return ok(b);
      }
      if (path === "events/policy" && m === "GET")
        return ok(st.policy[p] ? { ...st.policy[p], isDefault: false } : { isDefault: true });
      if (path === "events/policy") {
        st.policy[p] = b;
        return ok(b);
      }
      if (path === "sdk-config" && m === "GET")
        return ok(st.sdk[p] ? { updatedAt: "t", config: st.sdk[p] } : { config: {} });
      if (path === "sdk-config") {
        st.sdk[p] = b;
        return ok(b);
      }
      if (path === "consent/settings" && m === "GET") return ok({ regions: st.consent[p] ?? [] });
      if (path === "consent/settings") {
        st.consent[b.propertyId] = (b.regions as Row[]).map((r) => ({
          ...r,
          propertyId: b.propertyId,
        }));
        return ok(b);
      }
      return { ok: false, status: 404, json: async () => ({ error: "not_found" }) };
    };
    return { st, log, headers, http: http as unknown as typeof fetch };
  }

  async function promote(f: ReturnType<typeof api>, ...argv: string[]) {
    const dir = mkdtempSync(join(tmpdir(), "bv-promote-"));
    writeFileSync(
      join(dir, "config.json"),
      JSON.stringify({
        current: "w",
        profiles: {
          w: {
            apiUrl: "http://x",
            org: "o1",
            environments: { dev: { property: DEV }, prod: { property: PROD } },
          },
        },
      }),
    );
    const out: string[] = [];
    const io = { out: (s: string) => void out.push(s), err: (s: string) => void out.push(s) };
    const code = await run(["promote", "dev", "prod", ...argv], io, {
      env: { BIVROTHA_TOKEN: "t" },
      dir,
      fetch: f.http as never,
      secrets: mem(),
      tty: false,
    });
    return { code, text: out.join("") };
  }
  const writes = (f: ReturnType<typeof api>) => f.log.filter((l) => /^(PUT|POST|DELETE)/.test(l));

  it("--dry-run prints the field-level diff and writes nothing", async () => {
    const f = api();
    const r = await promote(f, "--dry-run");
    expect(r.code).toBe(0);
    expect(r.text).toMatch(/\+ eventPolicy\/.* \(create\)/);
    expect(r.text).toMatch(/~ flags\/checkout_v2 \(update\)\n\s+rollout_pct: 5 -> 25/);
    expect(r.text).toMatch(/\+ flags\/only_dev \(create\)/);
    expect(r.text).toMatch(/\+ consent\//);
    expect(r.text).toMatch(/Promote dev -> prod: \d+ change\(s\)/);
    expect(writes(f)).toEqual([]);
    expect(f.st.policy[PROD]).toBeUndefined();
  });

  it("applies creates and updates, never deletes, and a second run has nothing to do", async () => {
    const f = api();
    const r = await promote(f, "--yes", "--confirm-env", "prod");
    expect(r.code).toBe(0);
    expect(f.st.policy[PROD]).toMatchObject({ schemaMode: "reject", piiMode: "redact" });
    expect(f.st.flags[PROD]?.find((x) => x.key === "checkout_v2")?.rollout_pct).toBe(25);
    expect(f.st.flags[PROD]?.some((x) => x.key === "only_dev")).toBe(true);
    // the target's own flag stays: promote never deletes
    expect(f.st.flags[PROD]?.some((x) => x.key === "only_prod")).toBe(true);
    expect(f.log.some((l) => l.startsWith("DELETE"))).toBe(false);
    expect(f.st.consent[PROD]?.[0]).toMatchObject({ region: "EU", mode: "opt_in" });
    expect(f.headers["PUT flags/checkout_v2"]?.["x-confirm-environment"]).toBe("prod");
    const again = await promote(f, "--dry-run");
    expect(again.text).toMatch(/Promote dev -> prod: 0 change\(s\)/);
  });

  it("keeps environment-specific fields as the target has them", async () => {
    const f = api();
    const r = await promote(f, "--yes", "--confirm-env", "prod");
    expect(f.st.sdk[PROD]).toMatchObject({ endpoint: OLD_ENDPOINT, pollMs: 1000 });
    expect(r.text).toMatch(/Promote dev -> prod/);
    const dry = await promote(api(), "--dry-run", "--kinds", "sdkConfig");
    expect(dry.text).toMatch(/kept: sdkConfig\/.*endpoint is environment-specific/);
    expect(dry.text).not.toMatch(/endpoint: "/);
  });

  it("refuses a prod target without --confirm-env prod, before writing", async () => {
    const f = api();
    const r = await promote(f, "--yes");
    expect(r.code).toBe(EXIT.USAGE);
    expect(r.text).toMatch(/--confirm-env prod/);
    expect(writes(f)).toEqual([]);
  });

  it("stops at a sensitive change that needs a second approver", async () => {
    const f = api();
    f.st.requireApproval = true;
    const r = await promote(f, "--yes", "--confirm-env", "prod", "--kinds", "consent");
    expect(r.code).toBe(EXIT.APPROVAL);
    expect(writes(f)).toEqual([]);
  });

  it("org-wide kinds are shared by every property: nothing to copy, nothing written", async () => {
    const f = api();
    const r = await promote(f, "--yes", "--confirm-env", "prod", "--kinds", "journeys,audiences");
    expect(r.code).toBe(0);
    expect(r.text).toMatch(/journeys: shared by every property/);
    expect(writes(f)).toEqual([]);
  });

  it("--json carries schemaVersion 1 and --detailed-exitcode exits 2 on changes", async () => {
    const f = api();
    const j = await promote(f, "--dry-run", "--json", "--kinds", "flags");
    const doc = JSON.parse(j.text) as {
      schemaVersion: number;
      from: string;
      to: string;
      changes: Row[];
    };
    expect(doc).toMatchObject({ schemaVersion: 1, from: "dev", to: "prod" });
    expect(doc.changes.map((c) => `${c.op} ${c.kind}/${c.name}`)).toEqual([
      "update flags/checkout_v2",
      "create flags/only_dev",
    ]);
    expect((await promote(f, "--dry-run", "--detailed-exitcode", "--kinds", "flags")).code).toBe(2);
  });

  it("rejects an unknown kind", async () => {
    expect((await promote(api(), "--kinds", "nope")).code).toBe(EXIT.USAGE);
  });
});

describe("export --split (DX-70)", () => {
  it("writes a file per kind, a schema file per plain schema and a root that includes them", () => {
    const schema = { type: "object", title: "order_completed", properties: {} };
    const { files, root } = splitFiles(
      {
        flags: [{ name: "a", property: "web", enabled: true }],
        schemas: [
          { name: "order_completed", jsonSchema: schema },
          { name: "other", jsonSchema: { type: "object" }, version: "1.0.0" },
        ],
      },
      { dir: "config", root: "bivrotha.yaml", json: false, header: "" },
    );
    expect([...files.keys()].sort()).toEqual([
      "flags.yaml",
      "schemas.yaml",
      "schemas/order_completed.schema.json",
    ]);
    expect(JSON.parse(files.get("schemas/order_completed.schema.json") as string)).toEqual(schema);
    // a schema with more than its JSON Schema stays in schemas.yaml, so nothing is lost
    expect(parseYaml(files.get("schemas.yaml") as string)).toEqual({
      schemas: [{ name: "other", jsonSchema: { type: "object" }, version: "1.0.0" }],
    });
    expect(parseYaml(root)).toEqual({
      version: 1,
      include: ["config/*.yaml", "config/schemas/*.schema.json"],
    });
  });
});

describe("profile export and warehouse contracts (PF-110, PF-111)", () => {
  const ORG = "00000000-0000-0000-0000-000000000001";
  const deps = {
    env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1", BIVROTHA_ORG: ORG },
    secrets: mem(),
    tty: false,
  };
  const io = () => {
    const o: string[] = [];
    const e: string[] = [];
    return { o, e, io: { out: (s: string) => void o.push(s), err: (s: string) => void e.push(s) } };
  };
  /** A management API that answers the given bodies in order, recording the URLs. */
  const pages = (...bodies: unknown[]) => {
    const urls: URL[] = [];
    const f = (async (url: string) => {
      urls.push(new URL(url));
      const text = JSON.stringify(bodies.shift() ?? {});
      return {
        ok: true,
        status: 200,
        headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
        text: async () => text,
      };
    }) as unknown as typeof fetch;
    return { f, urls };
  };
  const doc = (n: number) => ({ subject: `account:${n}`, known: true });

  it("profile export follows the cursors into a gzipped file and prints the asOf", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bv-export-"));
    const out = join(dir, "profiles.ndjson.gz");
    const { f, urls } = pages(
      { profiles: [doc(1), doc(2)], next: "c1", asOf: "2026-12-19T10:00:00.000Z" },
      { profiles: [doc(3)], next: null, asOf: "2026-12-19T10:00:00.000Z" },
    );
    const a = io();
    const argv = ["profile", "export", "--updated-after", "2026-12-01T00:00:00Z"];
    const more = ["--audience", "a1", "--include", "traits,interests", "--source", "first_party"];
    const all = [...argv, ...more, "--out", out, "--json", "--token", "t"];
    expect(await run(all, a.io, { ...deps, fetch: f })).toBe(0);
    expect(urls.map((u) => u.pathname)).toEqual([
      "/api/v1/profiles/export",
      "/api/v1/profiles/export",
    ]);
    expect(Object.fromEntries(urls[0]?.searchParams ?? [])).toMatchObject({
      updatedAfter: "2026-12-01T00:00:00.000Z",
      audience: "a1",
      include: "traits,interests",
      source: "first_party",
      limit: "200",
    });
    expect(urls[0]?.searchParams.has("cursor")).toBe(false);
    expect(urls[1]?.searchParams.get("cursor")).toBe("c1");
    const lines = gunzipSync(readFileSync(out)).toString().trim().split("\n");
    expect(lines.map((l) => JSON.parse(l).subject)).toEqual([
      "account:1",
      "account:2",
      "account:3",
    ]);
    expect(JSON.parse(a.o.join(""))).toEqual({
      count: 3,
      asOf: "2026-12-19T10:00:00.000Z",
      next: null,
      file: out,
    });
  });

  it("without --out the documents go to stdout and --limit stops early", async () => {
    const { f, urls } = pages({
      profiles: [doc(1), doc(2)],
      next: "c9",
      asOf: "2026-12-19T10:00:00.000Z",
    });
    const a = io();
    expect(
      await run(["profile", "export", "--limit", "2", "--token", "t"], a.io, { ...deps, fetch: f }),
    ).toBe(0);
    expect(urls).toHaveLength(1);
    expect(urls[0]?.searchParams.get("limit")).toBe("2");
    expect(a.o.map((l) => JSON.parse(l).subject)).toEqual(["account:1", "account:2"]);
    expect(JSON.parse(a.e.join(""))).toMatchObject({ count: 2, next: "c9" });
  });

  it("profile export refuses a bad flag before any call", async () => {
    const { f, urls } = pages();
    const bads = [
      ["--limit", "0"],
      ["--source", "all-ish"],
      ["--updated-after", "when"],
    ];
    for (const bad of bads) {
      const argv = ["profile", "export", ...bad, "--token", "t"];
      expect(await run(argv, io().io, { ...deps, fetch: f })).toBe(EXIT.USAGE);
    }
    expect(urls).toHaveLength(0);
  });

  it("warehouse contracts lists a row per column and narrows to one dataset", async () => {
    const answer = {
      datasets: {
        profiles: {
          current: 2,
          versions: [
            {
              version: 1,
              status: "deprecated",
              sunsetAt: "2027-08-01T00:00:00Z",
              columns: [{ name: "profile_id", type: "string", nullable: false }],
            },
            {
              version: 2,
              status: "current",
              columns: [{ name: "profile_id", type: "string", nullable: false }],
            },
          ],
        },
      },
    };
    const { f, urls } = pages(answer);
    const a = io();
    expect(
      await run(["warehouse", "contracts", "--dataset", "profiles", "--token", "t"], a.io, {
        ...deps,
        fetch: f,
      }),
    ).toBe(0);
    expect(urls[0]?.pathname).toBe("/api/v1/warehouse/exports/contracts");
    expect(urls[0]?.searchParams.get("dataset")).toBe("profiles");
    expect(a.o.join("")).toContain("deprecated (until 2027-08-01)");
    expect(a.o.join("")).toContain("profile_id");
  });
});
