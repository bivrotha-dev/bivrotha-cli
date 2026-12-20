import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { KINDS } from "../apply/kinds.ts";
import { parseArgs } from "../args.ts";
import { run } from "../cli.ts";
import { configDir, type Dpapi, dpapiSecrets, type Secrets } from "../ctx.ts";
import { streamLine } from "../output.ts";
import { findResource } from "../resources.ts";
import type { Env } from "./env.ts";
import { COMMAND_LIST } from "./index.generated.ts";
import {
  bodyText,
  handleDelivery,
  SAMPLE_SECRET,
  sampleRequest,
  sign,
  verify,
} from "./webhooks.ts";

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
    expect(a.o.join("")).toMatch(/^schemaVersion: 1\nok: (true|false)\nchecks:/);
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
      catalogCategoryMap: "catalog-category-map",
      catalogSynonyms: "catalog-synonyms",
      computedTraits: "computed-traits",
      warehouseExports: "warehouse-exports",
      warehouseConnections: "warehouse-connections",
      warehouseModels: "models",
      sdkConfig: "sdk-config",
      handoff: "handoff",
      experiments: "experiments",
      identityRules: "rules",
      consentGroups: "consent-region-groups",
      consent: "consent-settings",
      consentKeys: "consent-keys",
      consentCategoryMap: "consent-settings",
      preferenceDefinitions: "preference-definitions",
      memberPolicy: "member-policy",
      preferenceCentre: "preference-centre",
      profilePanel: "profile-panel",
      eventPolicy: "event-policy",
      schemaSettings: "schema-settings",
      org: "orgs",
      identityKinds: "identity-kinds",
      consentScope: "consent-settings",
      recommend_settings: "recommend-settings",
      customAspects: "custom-aspects",
      // the property's own sub-documents are written through the properties resource
      propertyWriteProof: "properties",
      logDrains: "log-drains",
      propertyGroups: "property-groups",
      explainTemplates: "explain-templates",
      journeySettings: "journey-settings",
      alertChannels: "alert-channels",
      computedTraitSets: "computed-trait-sets",
      catalog_triggers: "catalog-triggers",
      serviceAccounts: "service-accounts",
      identityPropertyRules: "rules",
    };
    // kinds the CLI serves with a command word (properties origins, profile state-rules, ...)
    const byCommand: Record<string, string> = {
      propertyOrigins: "properties",
      propertyAppClients: "properties",
      networkControls: "network",
      profileStateRules: "profile",
      profileFixtures: "dev",
      profileChanges: "profile",
      preferenceTopics: "preferences",
      rightsPolicy: "rights",
      vocabulary: "schemas",
      analyticsSettings: "analytics",
      analyticsDimensions: "analytics",
      connectorInbound: "connectors",
      lookalike: "lookalike",
      lookalikeSeeds: "lookalike",
      lookalikeUrlMap: "lookalike",
      groupBenchmarks: "group",
      attributionTouchTypes: "attribution",
      attributionCodes: "attribution",
      attributionSettings: "attribution",
      campaignLinks: "links",
      conversions: "conversions",
      mappingValues: "mappings",
      mappings: "mappings",
      aspectOverrides: "aspects",
      interestSettings: "interests",
      eventUnits: "events",
      riskFlagKeys: "profiles",
    };
    for (const k of KINDS) {
      const served =
        findResource(byKind[k] ?? k) ??
        COMMAND_LIST.find((c) => c.names.includes(byCommand[k] ?? ""));
      expect(served, k).toBeDefined();
    }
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

describe("webhooks event-types, sample, redeliver, replay (DX-41, DX-90)", () => {
  const WID = "11111111-1111-4111-8111-111111111111";
  const DID = "22222222-2222-4222-8222-222222222222";
  const types = {
    items: [
      {
        type: "key.rotate",
        family: "management",
        summary: "An API key was rotated.",
        since: "2026-12-17",
        deprecated: false,
        example: { id: DID, type: "key.rotate" },
      },
      {
        type: "segment_entered",
        family: "data",
        summary: "Old name.",
        since: "2026-12-17",
        deprecated: true,
        successor: "audience_entered",
        example: { audience_id: "a1" },
      },
    ],
  };

  it("event-types lists the catalog; json keeps the samples", async () => {
    const { f, calls } = rec(types);
    const t = io();
    expect(await run(["webhooks", "event-types"], t.io, deps(f))).toBe(0);
    expect(calls[0]?.url).toContain("/api/v1/webhooks/event-types");
    expect(t.o.join("")).toContain("key.rotate");
    expect(t.o.join("")).toContain("deprecated: use audience_entered");
    const j = io();
    expect(await run(["webhooks", "event-types", "--json"], j.io, deps(f))).toBe(0);
    expect(JSON.parse(j.o.join(""))[0].example).toEqual({ id: DID, type: "key.rotate" });
  });

  it("events lists the management events a subscription can name (AJ-76)", async () => {
    const { f, calls } = rec({
      items: [
        {
          type: "flag.kill",
          summary: "A feature flag's kill switch was used.",
          description: "when",
          detail: ["propertyId", "reason", "automatic"],
          since: "2026-12-17",
          automatic: true,
          deprecated: false,
        },
      ],
    });
    const t = io();
    expect(await run(["webhooks", "events"], t.io, deps(f))).toBe(0);
    expect(calls[0]?.url).toContain("/api/v1/webhooks/events");
    expect(t.o.join("")).toContain("flag.kill");
    expect(t.o.join("")).toContain("propertyId, reason, automatic");
    const j = io();
    expect(await run(["webhooks", "events", "--json"], j.io, deps(f))).toBe(0);
    expect(JSON.parse(j.o.join(""))[0].automatic).toBe(true);
  });

  it("sample prints a request whose signature verifies over its body", async () => {
    const { f } = rec(types);
    const t = io();
    const args = ["webhooks", "sample", "key.rotate", "--secret", "s3cret", "--json"];
    expect(await run(args, t.io, deps(f))).toBe(0);
    const r = JSON.parse(t.o.join("")) as { headers: Record<string, string>; body: string };
    expect(r.headers["x-bivrotha-event"]).toBe("key.rotate");
    expect(r.headers["x-bivrotha-delivery"]).toBe(DID);
    const sig = r.headers["x-bivrotha-signature"] ?? "";
    expect(verify("s3cret", sig, r.body, Math.floor(Date.now() / 1000)).ok).toBe(true);
    // without --secret the sample names the secret it signed with
    const d = sampleRequest({ type: "x", family: "data", example: { a: 1 } }, SAMPLE_SECRET, 5);
    expect(d.secret).toBe("whsec_sample");
    expect(verify(SAMPLE_SECRET, d.headers["x-bivrotha-signature"] ?? "", d.body, 5).ok).toBe(true);
    expect(d.headers["x-bivrotha-delivery"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(await run(["webhooks", "sample", "nope"], io().io, deps(f))).toBe(4);
  });

  it("redeliver and replay call the management API", async () => {
    const { f, calls } = rec({ queued: 2, skipped: 0, nextSince: null });
    expect(await run(["webhooks", "redeliver", WID, DID], io().io, deps(f))).toBe(0);
    expect(calls[0]?.method).toBe("POST");
    expect(calls[0]?.url).toContain(`/api/v1/webhooks/${WID}/deliveries/${DID}/redeliver`);
    const args = ["webhooks", "replay", WID, "--since", "2026-12-18T00:00:00Z"];
    const more = ["--types", "key.*,flag.update", "--status", "all"];
    expect(await run([...args, ...more], io().io, deps(f))).toBe(0);
    expect(calls[1]?.url).toContain(`/api/v1/webhooks/${WID}/replay`);
    expect(calls[1]?.body).toEqual({
      since: "2026-12-18T00:00:00Z",
      types: ["key.*", "flag.update"],
      status: "all",
    });
    expect(await run(["webhooks", "replay", WID], io().io, deps(f))).toBe(2);
  });
});

/** A reversible stand-in for DPAPI: the blob is the secret reversed, never the secret itself. */
const fakeDpapi: Dpapi = {
  protect: (v) => [...v].reverse().join(""),
  unprotect: (b) => [...b].reverse().join(""),
};

describe("Windows token store and config dir (DX-57)", () => {
  it("keeps the config under %APPDATA%\\bivrotha on win32 unless a variable says otherwise", () => {
    const env = { APPDATA: "/nonexistent/AppData/Roaming", HOME: "/nonexistent/h" };
    expect(configDir(env, "win32")).toBe("/nonexistent/AppData/Roaming/bivrotha");
    expect(configDir({ ...env, XDG_CONFIG_HOME: "/x" }, "win32")).toBe("/x/bivrotha");
    expect(configDir({ ...env, BIVROTHA_CONFIG_DIR: "/c" }, "win32")).toBe("/c");
    expect(configDir(env, "linux")).toBe("/nonexistent/h/.config/bivrotha");
    expect(configDir({ HOME: "/nonexistent/h" }, "win32")).toBe("/nonexistent/h/.config/bivrotha");
  });

  it("moves an existing ~/.config/bivrotha to %APPDATA% once, so profiles survive", () => {
    const root = mkdtempSync(join(tmpdir(), "bv-win-"));
    const legacy = join(root, "home", ".config", "bivrotha");
    mkdirSync(legacy, { recursive: true });
    writeFileSync(join(legacy, "config.json"), '{"profiles":{"default":{}}}');
    const env = { APPDATA: join(root, "AppData", "Roaming"), HOME: join(root, "home") };
    const dir = configDir(env, "win32");
    expect(dir).toBe(join(env.APPDATA, "bivrotha"));
    expect(existsSync(join(dir, "config.json"))).toBe(true);
    expect(existsSync(legacy)).toBe(false);
    expect(configDir(env, "win32")).toBe(dir); // second run: nothing left to move
  });

  it("encrypts every token and never writes the secret to disk", () => {
    const dir = mkdtempSync(join(tmpdir(), "bv-dpapi-"));
    const store = dpapiSecrets(dir, fakeDpapi);
    expect(store.kind).toBe(`Windows DPAPI (${join(dir, "credentials.dpapi.json")})`);
    store.set("token:default", "bvr_pat_secret123");
    expect(store.get("token:default")).toBe("bvr_pat_secret123");
    const onDisk = readFileSync(join(dir, "credentials.dpapi.json"), "utf8");
    expect(onDisk).not.toContain("bvr_pat_");
    expect(onDisk).not.toContain("secret123");
    store.delete("token:default");
    expect(store.get("token:default")).toBeUndefined();
  });

  it("migrates a plain credentials.json into the encrypted file and deletes it", () => {
    const dir = mkdtempSync(join(tmpdir(), "bv-mig-"));
    writeFileSync(
      join(dir, "credentials.json"),
      JSON.stringify({ "token:default": "bvr_pat_old", "key:p1": "bvk_old" }),
    );
    const store = dpapiSecrets(dir, fakeDpapi);
    expect(existsSync(join(dir, "credentials.json"))).toBe(false);
    expect(store.get("token:default")).toBe("bvr_pat_old");
    expect(store.get("key:p1")).toBe("bvk_old");
    expect(readFileSync(join(dir, "credentials.dpapi.json"), "utf8")).not.toContain("bvk_old");
  });

  it("keeps the plain file when encryption fails", () => {
    const dir = mkdtempSync(join(tmpdir(), "bv-mig-fail-"));
    writeFileSync(join(dir, "credentials.json"), JSON.stringify({ "token:default": "t" }));
    dpapiSecrets(dir, { protect: () => undefined, unprotect: () => undefined });
    expect(existsSync(join(dir, "credentials.json"))).toBe(true);
  });

  it("whoami says where the token is stored and which directory holds the config", async () => {
    const { f } = rec([]);
    const out = io();
    // a token from the environment: the secret store is never asked for its kind
    let asked = false;
    const secrets = {
      ...mem(),
      get kind() {
        asked = true;
        return "memory";
      },
    } as Secrets;
    const code = await run(["whoami", "--json"], out.io, { ...deps(f), secrets, dir: "/d" });
    expect(code).toBe(0);
    const j = JSON.parse(out.o.join("")) as { tokenStore: string; configDir: string };
    expect(j.tokenStore).toBe("environment (BIVROTHA_TOKEN)");
    expect(j.configDir).toBe("/d");
    expect(asked).toBe(false);
  });
});
