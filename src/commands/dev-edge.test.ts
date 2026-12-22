import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseYaml, stringifyYaml } from "../apply/yaml.ts";
import { EXIT } from "../args.ts";
import { run } from "../cli.ts";
import { checkEvent, loadDevConfig, loadFixtures } from "./dev.ts";
import {
  checkFixtures,
  configDefaults,
  createDevEdge,
  type DevOptions,
  type Fixtures,
  fixtureFlag,
  PURPOSES,
  purposeName,
} from "./dev-edge.ts";

type Obj = Record<string, unknown>;

const FIXTURES = `
sdkConfig:
  sampling:
    default: 1
flags:
  new_checkout:
    variant: treatment
    value: true
  hero:
    bySubject:
      u1:
        variant: b
    default:
      variant: a
profiles:
  u1:
    traits:
      plan: pro
    features:
      affinity:commerce.footwear: 0.8
      intent.buy: 0.2
    audiences:
      - vip
    preferences:
      newsletter: true
recommendations:
  home:
    - id: sku-1
      title: Red shoe
    - sku-2
lookalike:
  query:
    conversion:
      rate: 0.04
  scores:
    vip:
      - subject: u1
        score: 0.9
    default:
      score: 0.5
consent:
  u2:
    purposes:
      - analytics
    denied:
      - advertising
groups:
  acme:
    kind: company
    traits:
      tier: gold
    members:
      - u1
messages:
  u1:
    - id: m1
      journeyId: j1
      step: s1
      template: welcome
      createdAt: "2026-12-19T00:00:00Z"
`;

function edgeWith(fixtures: Fixtures, over: Partial<DevOptions> = {}) {
  const recorded: Obj[] = [];
  const edge = createDevEdge({
    fixtures,
    config: { flags: [] },
    check: (ev) => checkEvent(ev, new Map(), false),
    record: (ev) => recorded.push(ev),
    ...over,
  });
  const call = (method: string, url: string, body?: unknown, headers?: Record<string, string>) => {
    const r = edge.handle({
      method,
      url,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = typeof r.body === "string" && r.body ? (JSON.parse(r.body) as Obj) : {};
    return { ...r, json };
  };
  return { edge, call, recorded };
}
const fixtures = () => checkFixtures(parseYaml(FIXTURES), "dev.yaml");
const event = (name: string, subject: string, purposes = ["PURPOSE_ANALYTICS"]) => ({
  eventName: name,
  occurredAt: "2026-12-19T00:00:00Z",
  purposes,
  subject: { propertyIdScoped: subject },
  attributes: { qty: 1 },
});

describe("dev edge reads (DX-59)", () => {
  it("serves the fixture flags as the ruleset the SDKs evaluate, with CORS and an ETag", () => {
    const { call } = edgeWith(fixtures());
    const r = call("GET", "/v1/flags?subject=u1", undefined, { origin: "http://localhost:3000" });
    expect(r.status).toBe(200);
    expect(r.headers["access-control-allow-origin"]).toBe("*");
    expect(r.headers["access-control-max-age"]).toBe("600");
    expect(r.headers["access-control-expose-headers"]).toContain("x-request-id");
    expect(r.headers["x-request-id"]).toBeTruthy();
    const flags = r.json.flags as Obj[];
    expect(flags.find((f) => f.key === "new_checkout")).toMatchObject({
      enabled: true,
      default_variant: "treatment",
      variants: [{ key: "treatment", weight: 100, value: true }],
      type: "boolean",
    });
    // a per-subject answer is a rule on the subject, so local evaluation picks it
    expect(flags.find((f) => f.key === "hero")).toMatchObject({
      default_variant: "a",
      rules: [{ conditions: [{ attr: "subject", op: "eq", value: "u1" }], variant: "b" }],
    });
    const etag = r.headers.etag ?? "";
    expect(call("GET", "/v1/flags?subject=u1", undefined, { "if-none-match": etag }).status).toBe(
      304,
    );
    // the caller's request id comes back
    expect(call("GET", "/v1/limits", undefined, { "x-request-id": "abc" }).headers).toMatchObject({
      "x-request-id": "abc",
    });
    expect(call("OPTIONS", "/v1/batch").status).toBe(204);
  });

  it("serves sdk-config with the kill switch off, and the config file's flags under the fixtures", () => {
    expect(edgeWith({}).call("GET", "/v1/sdk-config").json).toEqual({ enabled: true });
    const config = configDefaults({
      flags: [
        { name: "from_config", property: "web", enabled: true, default_variant: "control" },
        { name: "hero", property: "web", enabled: false, default_variant: "z" },
      ],
      sdkConfig: [{ property: "web", enabled: false, batch: { size: 5 } }],
    });
    const { call } = edgeWith(fixtures(), { config });
    expect(call("GET", "/v1/sdk-config").json).toEqual({
      enabled: false,
      batch: { size: 5 },
      sampling: { default: 1 },
    });
    const flags = call("GET", "/v1/flags").json.flags as Obj[];
    expect(flags.map((f) => f.key)).toEqual(["from_config", "hero", "new_checkout"]);
    expect(flags[0]).toEqual({ key: "from_config", enabled: true, default_variant: "control" });
    // the fixtures file wins over the config file
    expect(flags[1]).toMatchObject({ key: "hero", default_variant: "a" });
  });

  it("reads a profile after identify, and the fixture profile with its features", () => {
    const { call } = edgeWith(fixtures());
    expect(call("GET", "/v1/profiles/u9").json).toEqual({ subject: "u9", known: false });
    const id = { subject: { propertyIdScoped: "u9" }, attributes: { plan: "free" } };
    expect(call("POST", "/v1/identify", id).status).toBe(202);
    expect(call("POST", "/v1/traits", { ...id, attributes: { city: "Oslo" } }).status).toBe(202);
    expect(call("GET", "/v1/profiles/u9").json).toMatchObject({
      known: true,
      traits: { plan: "free", city: "Oslo" },
    });
    expect(call("GET", "/v1/profiles/u1?purpose=personalization").json).toMatchObject({
      known: true,
      traits: { plan: "pro" },
      preferences: { newsletter: true },
      segments: [{ id: "vip" }],
    });
    expect(call("GET", "/v1/profiles/u1/features?keys=affinity:*").json.features).toMatchObject([
      { key: "affinity:commerce.footwear", value: 0.8 },
    ]);
    expect(call("POST", "/v1/profiles/lookup", { subjects: ["u1", "nobody"] }).json).toMatchObject({
      profiles: [
        { subject: "u1", known: true },
        { subject: "nobody", known: false },
      ],
    });
    expect(call("GET", "/v1/segments/vip/membership/u1").json).toEqual({ member: true });
    expect(call("GET", "/v1/profiles/u1/messages").json.messages).toHaveLength(1);
    expect(call("POST", "/v1/profiles/u1/messages/read", { ids: ["m1"] }).json).toEqual({
      read: 1,
    });
    expect(call("GET", "/v1/profiles/u1/messages").json.messages).toHaveLength(0);
  });

  it("stores preferences for the session and keeps their history", () => {
    const { call } = edgeWith(fixtures());
    const url = "/v1/profiles/u1/preferences";
    expect(call("PUT", url, { values: { size: "M", newsletter: null } }).json.preferences).toEqual({
      size: expect.objectContaining({ value: "M", source: "stated" }),
    });
    expect((call("GET", `${url}/history`).json.history as Obj[]).map((h) => h.key)).toEqual([
      "newsletter",
      "size",
    ]);
    expect(call("GET", "/v1/profiles/changes").json.changes).toMatchObject([
      {
        subject: "u1",
        kind: "preference_changed",
        detail: { key: "size", before: null, after: "M", source: "stated", value: "M" },
      },
      {
        subject: "u1",
        kind: "preference_changed",
        detail: { key: "newsletter", before: true, after: null, source: "stated", value: null },
      },
    ]);
    expect(call("DELETE", `${url}?source=inferred`).json).toEqual({
      subject: "u1",
      cleared: 0,
      bySource: { stated: 0, inferred: 0, network: 0 },
    });
    expect(call("DELETE", url).json).toEqual({
      subject: "u1",
      cleared: 1,
      bySource: { stated: 1, inferred: 0, network: 0 },
    });
    expect(call("PUT", url, {}).status).toBe(400);
  });

  it("answers recommendations and lookalike from the fixtures", () => {
    const { call } = edgeWith(fixtures());
    const rec = call("POST", "/v1/recommend", { slot: "home", subject: "u1", limit: 1 }).json;
    expect(rec).toMatchObject({
      slot: "home",
      strategy: "for_you",
      personalized: true,
      items: [{ id: "sku-1", itemId: "sku-1", title: "Red shoe", reason: { code: "fixture" } }],
    });
    expect(call("POST", "/v1/recommend", { slot: "none" }).json).toMatchObject({
      fallback: "empty_catalog",
      personalized: false,
      items: [],
    });
    // no subject: the non-personal fallback, as the edge answers a visitor who declined
    expect(call("POST", "/v1/recommend", { slot: "home" }).json).toMatchObject({
      fallback: "no_subject",
      personalized: false,
    });
    expect(call("POST", "/v1/lookalike", {}).json).toEqual({
      status: "ok",
      scope: "site",
      conversion: { rate: 0.04 },
    });
    const score = (body: Obj) => call("POST", "/v1/lookalike/score", body).json;
    expect(score({ seed: "vip", subject: { accountId: "u1" } })).toEqual({
      status: "ok",
      score: 0.9,
      percentile: 90,
    });
    expect(score({ seed: "other" })).toEqual({ status: "ok", score: 0.5, percentile: 50 });
    expect(score({ seed: "vip", subject: { anonymousId: "u2" } }).status).toBe("no_consent");
    expect(call("POST", "/v1/lookalike/score", {}).status).toBe(400);
    expect(edgeWith({}).call("POST", "/v1/lookalike", {}).json.status).toBe("insufficient_support");
  });

  it("keeps consent for the session: a revoked subject's events go to the anonymous lane", () => {
    const { call } = edgeWith(fixtures());
    // fixture consent: an event claiming only a denied purpose keeps no purpose
    const denied = call("POST", "/v1/events", event("buy", "u2", ["advertising"])).json;
    expect(denied.receipts).toMatchObject([{ status: "anonymous", reason: "declined" }]);
    expect(call("POST", "/v1/events", event("buy", "u2")).json.accepted).toBe(1);

    expect(
      call("PUT", "/v1/consent/u3", { grant: ["analytics"], deny: ["ads"] }).json,
    ).toMatchObject({ status: "accepted", purposes: ["analytics"] });
    expect(call("GET", "/v1/consent/u3").json).toMatchObject({
      found: true,
      purposes: ["analytics"],
      denied: ["advertising"],
    });
    expect(call("PUT", "/v1/consent/u3", { grant: ["nonsense"] }).status).toBe(400);
    expect(call("POST", "/v1/events", event("buy", "u3")).json.accepted).toBe(1);

    const revoked = call("POST", "/v1/consent/revoke", { subject: "u3" });
    expect(revoked.status).toBe(202);
    expect(revoked.json).toMatchObject({ status: "accepted", revoked: ["analytics"] });
    const after = call("POST", "/v1/batch", { events: [event("buy", "u3"), event("buy", "u4")] });
    expect(after.json).toMatchObject({
      accepted: 1,
      receipts: [{ status: "anonymous", reason: "declined" }, { status: "accepted" }],
    });
    const id = String((after.json.receipts as Obj[])[0]?.eventId);
    expect(call("GET", `/v1/events/${id}`).json).toMatchObject({
      status: "anonymous",
      event: { id, eventName: "buy", status: "anonymous", reason: "declined" },
    });
    expect(call("GET", "/v1/events?status=stored&subject=u4").json.events).toHaveLength(1);
    expect(call("GET", "/v1/consent/nobody").json).toMatchObject({ found: false, purposes: [] });
    expect(call("DELETE", "/v1/consent/u2?purposes=analytics&erase=1").json).toMatchObject({
      revoked: ["analytics"],
      erase: true,
    });
  });

  it("groups, alias, limits, status, visitor tokens and the pixel", () => {
    const { call, recorded } = edgeWith(fixtures());
    expect(call("GET", "/v1/groups/acme").json).toMatchObject({
      kind: "company",
      traits: { tier: "gold" },
      members: [{ subject: "u1" }],
    });
    const group = { ...event("x", "u5"), attributes: { group_id: "acme", seats: 3 } };
    expect(call("POST", "/v1/group", group).status).toBe(202);
    expect(call("POST", "/v1/group", event("x", "u5")).status).toBe(400);
    expect(call("GET", "/v1/groups/acme").json).toMatchObject({
      traits: { tier: "gold", seats: 3 },
      memberCount: 2,
    });
    expect(call("PUT", "/v1/groups/beta", { kind: "team", addMembers: ["u1"] }).json).toEqual({
      groupId: "beta",
      ok: true,
    });
    expect((call("GET", "/v1/groups").json.groups as Obj[]).map((g) => g.groupId)).toEqual([
      "acme",
      "beta",
    ]);
    expect(call("DELETE", "/v1/groups/beta").json).toMatchObject({ deleted: true });
    expect(call("GET", "/v1/groups/beta").status).toBe(404);

    call("POST", "/v1/events", event("pv", "anon1"));
    call("POST", "/v1/identify", { subject: { propertyIdScoped: "anon1" }, attributes: { a: 1 } });
    expect(call("POST", "/v1/alias", { anonymousId: "anon1", accountId: "acct1" }).json).toEqual({
      profileId: "dev-acct1",
      merged: true,
      accountWasKnown: false,
      eventsMoved: 2,
    });
    expect(call("GET", "/v1/profiles/acct1").json).toMatchObject({ traits: { a: 1 } });
    expect(call("POST", "/v1/alias", {}).status).toBe(400);

    expect(call("GET", "/v1/limits").json).toMatchObject({ maxBatchEvents: 100 });
    expect(call("GET", "/v1/status").json).toMatchObject({ status: "ok", region: "dev" });
    expect(call("POST", "/v1/visitor-tokens", { subject: "u1" }).json).toMatchObject({
      header: "x-bivrotha-visitor",
      subject: "u1",
    });
    const before = recorded.length;
    const d = btoa(JSON.stringify({ events: [event("pixel_view", "u6")] }))
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replaceAll("=", "");
    const px = call("GET", `/v1/pixel?d=${d}&k=bvp_x`);
    expect(px.status).toBe(200);
    expect(px.headers["content-type"]).toBe("image/gif");
    expect(recorded.slice(before).map((e) => e.eventName)).toEqual(["pixel_view"]);
    expect(call("GET", "/v1/pixel?d=%%%").status).toBe(400);
    expect(call("GET", "/v1/nope").json).toMatchObject({
      error: { code: "not_found", message: "dev edge has no GET /v1/nope" },
    });
    expect(call("POST", "/v1/events", undefined).status).toBe(400);
  });

  it("records every received envelope, not dry runs", () => {
    const { call, recorded } = edgeWith({});
    call("POST", "/v1/events?dryRun=1", event("buy", "u1"));
    expect(recorded).toHaveLength(0);
    call("POST", "/v1/events", event("buy", "u1"));
    call("POST", "/v1/batch", { events: [event("view", "u1"), event("view", "u2")] });
    expect(recorded.map((e) => e.eventName)).toEqual(["buy", "view", "view"]);
  });

  it("streams flags once per document and profile changes as they happen", () => {
    const { edge, call } = edgeWith(fixtures());
    const r = call("GET", "/v1/flags/stream");
    expect(r.headers["content-type"]).toBe("text/event-stream");
    const sse = r.sse;
    if (!sse) throw new Error("no stream");
    expect(edge.poll(sse)).toMatch(/^id: "[0-9a-f]+"\nevent: flags\ndata: \{.*"new_checkout"/);
    expect(edge.poll(sse)).toBe("");
    const ch = call("GET", "/v1/profiles/changes/stream?subject=u1").sse;
    if (!ch) throw new Error("no stream");
    expect(edge.poll(ch)).toBe("");
    call("PUT", "/v1/profiles/u1/preferences", { values: { size: "M" } });
    call("PUT", "/v1/profiles/u2/preferences", { values: { size: "L" } });
    const out = edge.poll(ch);
    expect(out).toContain("event: change");
    expect(out).toContain('"subject":"u1"');
    expect(out).not.toContain('"subject":"u2"');
    expect(edge.poll(ch)).toBe("");
  });

  it("writes the session back as a fixtures file that reads back the same", () => {
    const { edge, call } = edgeWith(fixtures());
    call("POST", "/v1/identify", { subject: { propertyIdScoped: "u9" }, attributes: { p: "x" } });
    call("PUT", "/v1/consent/u9", { grant: ["analytics"] });
    call("PUT", "/v1/profiles/u9/preferences", { values: { size: "M" } });
    const snap = edge.snapshot();
    expect(snap.profiles?.u9).toEqual({ traits: { p: "x" }, preferences: { size: "M" } });
    expect(snap.consent?.u9).toEqual({ purposes: ["analytics"], denied: [] });
    expect(snap.flags).toEqual(fixtures().flags);
    expect(checkFixtures(parseYaml(stringifyYaml(snap)), "x")).toEqual(
      JSON.parse(JSON.stringify(snap)),
    );
  });
});

describe("dev fixtures and config files (DX-59)", () => {
  it("reads YAML and JSON fixtures and names a wrong key", () => {
    const dir = mkdtempSync(join(tmpdir(), "bv-dev-"));
    writeFileSync(join(dir, "dev.yaml"), FIXTURES);
    expect(Object.keys(loadFixtures(join(dir, "dev.yaml")).flags ?? {})).toEqual([
      "new_checkout",
      "hero",
    ]);
    writeFileSync(join(dir, "dev.json"), JSON.stringify({ flags: { a: { variant: "x" } } }));
    expect(loadFixtures(join(dir, "dev.json")).flags).toEqual({ a: { variant: "x" } });
    writeFileSync(join(dir, "bad.yaml"), "flagz:\n  a: 1\n");
    expect(() => loadFixtures(join(dir, "bad.yaml"))).toThrow(/unknown key "flagz"/);
    expect(() => checkFixtures({ flags: [] }, "f")).toThrow(/flags must be a map/);
  });

  it("flag shorthands and purpose spellings", () => {
    expect(fixtureFlag("f", "b")).toMatchObject({ default_variant: "b", variants: [{ key: "b" }] });
    expect(fixtureFlag("f", { value: 3 })).toMatchObject({ default_variant: "3", type: "number" });
    const full = { enabled: false, default_variant: "x", variants: [{ key: "x", weight: 1 }] };
    expect(fixtureFlag("f", full)).toEqual({ ...full, key: "f" });
    expect(["PURPOSE_ANALYTICS", "ads", "clean-room", "necessary"].map(purposeName)).toEqual([
      "analytics",
      "advertising",
      "clean_room",
      "security",
    ]);
    expect(["PURPOSE_AI_ASSIST", "ai", "ai_training", "ai-improvement"].map(purposeName)).toEqual([
      "ai_assist",
      "ai_assist",
      "ai_improvement",
      "ai_improvement",
    ]);
    expect(PURPOSES).toEqual(expect.arrayContaining(["ai_assist", "ai_improvement"]));
  });

  it("loads flags and schemas from a config file whose secrets are not set", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bv-dev-"));
    const file = join(dir, "bivrotha.yaml");
    writeFileSync(
      file,
      [
        "version: 1",
        "flags:",
        "  - name: from_config",
        "    property: web",
        "    enabled: true",
        "    default_variant: control",
        "schemas:",
        "  - name: buy",
        "    jsonSchema:",
        "      type: object",
        "      required: [qty]",
        "destinations:",
        "  - name: hook",
        `    secret: \${env:BV_TEST_NOT_SET_ANYWHERE}`,
        "",
      ].join("\n"),
    );
    const cfg = await loadDevConfig(file);
    expect(cfg.flags).toEqual([{ key: "from_config", enabled: true, default_variant: "control" }]);
    expect(cfg.schemas.get("buy")).toEqual({ type: "object", required: ["qty"] });
  });

  it("refuses a fixtures file that does not exist", async () => {
    const err: string[] = [];
    const io = { out: () => undefined, err: (s: string) => void err.push(s) };
    const deps = { env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" }, tty: false };
    expect(await run(["dev", "--fixtures", "/tmp/__bv_no_such_fixtures.yaml"], io, deps)).toBe(
      EXIT.USAGE,
    );
    expect(err.join("")).toContain("--fixtures: no file");
  });
});

// The edge's OpenAPI document and the SDK surface are in the monorepo, not in the published CLI.
const OPENAPI = "../../network/internal/edge/openapi.json";
const SURFACE = "../surface.json";

describe("dev edge parity with the edge OpenAPI (DX-59)", () => {
  it.skipIf(!existsSync(OPENAPI) || !existsSync(SURFACE))(
    "answers every method of every path the SDKs call",
    () => {
      const api = JSON.parse(readFileSync(OPENAPI, "utf8")) as { paths: Record<string, Obj> };
      const surface = JSON.parse(readFileSync(SURFACE, "utf8")) as {
        routes: Record<string, string>;
      };
      // parameter names differ between the two files ({id} and {segment}); positions do not
      const shape = (p: string) => p.replace(/\{[^}]+\}/g, "{}");
      const called = new Set(Object.values(surface.routes).map(shape));
      expect(called.size).toBeGreaterThan(20);
      const { edge } = edgeWith({});
      const missing: string[] = [];
      const documented = new Set<string>();
      for (const [path, ops] of Object.entries(api.paths)) {
        if (!called.has(shape(path))) continue;
        documented.add(shape(path));
        for (const method of Object.keys(ops))
          if (
            ["get", "post", "put", "delete", "patch"].includes(method) &&
            !edge.answers(method, path.replace(/\{[^}]+\}/g, "x1"))
          )
            missing.push(`${method.toUpperCase()} ${path}`);
      }
      expect(missing).toEqual([]);
      // a route the SDKs call that the edge document lacks would be skipped above: none is
      expect([...called].filter((p) => !documented.has(p))).toEqual([]);
    },
  );
});
