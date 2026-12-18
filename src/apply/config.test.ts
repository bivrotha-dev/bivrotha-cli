import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { run } from "../cli.ts";
import { applyChanges, planAgainstLive, sensitive } from "./client.ts";
import { adoptYaml, checkSavedPlan, formatMarkdown, savedPlanArgs, targeted } from "./command.ts";
import { flagBody, flagGuardrailError, KINDS } from "./kinds.ts";
import { checkSecrets, loadConfig, mergeOverlay } from "./load.ts";
import {
  comparedFields,
  configFromRaw,
  formatPlan,
  plan,
  planDigest,
  resourceDigest,
} from "./plan.ts";
import { parseYaml, stringifyYaml } from "./yaml.ts";

const P1 = "11111111-1111-1111-1111-111111111111";
const dir = () => mkdtempSync(join(tmpdir(), "bv-cfg-"));

/** Fake management API covering the config-as-code routes (shapes as the real routes return them). */
function fakeApi(init: { policy?: { requireApproval: boolean; sensitiveKinds: string[] } } = {}) {
  const st = {
    properties: [{ id: P1, name: "web" }] as Record<string, unknown>[],
    flags: {} as Record<string, Record<string, unknown>[]>,
    journeys: [] as Record<string, unknown>[],
    predictions: [] as Record<string, unknown>[],
    connectors: [] as Record<string, unknown>[],
    handoff: [{ propertyId: P1, domains: [], enabled: false }] as Record<string, unknown>[],
    rules: null as Record<string, unknown> | null,
    users: [] as Record<string, unknown>[],
    state: [] as Record<string, unknown>[],
    policy: { requireApproval: false, sensitiveKinds: [] as string[] },
    approvals: [] as Record<string, unknown>[],
    statePuts: [] as Record<string, unknown>[],
    ...init,
  };
  const log: string[] = [];
  const http = async (
    url: string,
    i?: { method?: string; body?: string; headers?: Record<string, string> },
  ) => {
    const [path0 = "", qs = ""] = (url.split("/api/v1/")[1] ?? "").split("?");
    const path = path0;
    const m = i?.method ?? "GET";
    const b = i?.body ? JSON.parse(i.body) : undefined;
    const qp = new Map(
      qs.split("&").map((kv) => kv.split("=").map(decodeURIComponent) as [string, string]),
    );
    const q = { get: (k: string) => qp.get(k) ?? null };
    log.push(`${m} ${path}`);
    const ok = (v: unknown, status = 200) => ({ ok: true, status, json: async () => v });
    const p = q.get("propertyId") ?? "";
    if (path === "properties") return ok(st.properties);
    if (path === "flags" && m === "GET") return ok(st.flags[p] ?? []);
    if (path === "flags" && m === "PUT") {
      if (i?.headers?.["x-confirm-environment"] !== "prod")
        return { ok: false, status: 409, json: async () => ({ error: "confirm_environment" }) };
      st.flags[p] = [...(st.flags[p] ?? []).filter((f) => f.key !== b.key), b];
      return ok(b);
    }
    if (path === "journeys" && m === "GET") return ok(st.journeys);
    if (path === "journeys" && m === "POST") {
      st.journeys.push({ id: "j1", name: b.name, status: "draft", definition: null });
      return ok({ id: "j1" }, 201);
    }
    if (path.startsWith("journeys/") && m === "POST") {
      const j = st.journeys.find((x) => x.id === path.split("/")[1]);
      if (j && b.definition) j.definition = b.definition;
      if (j && b.status) j.status = b.status;
      return ok({});
    }
    if (path === "predictions" && m === "GET") return ok(st.predictions);
    if (path === "predictions" && m === "POST") {
      st.predictions = [
        ...st.predictions.filter((x) => x.name !== b.spec.name),
        { name: b.spec.name, spec: b.spec },
      ];
      return ok({ name: b.spec.name });
    }
    if (path === "connectors" && m === "GET") return ok(st.connectors);
    if (path === "connectors" && m === "POST") {
      st.connectors.push({
        connector: b.connector,
        sourceKey: b.sourceKey,
        propertyId: b.propertyId,
        purposes: b.purposes ?? [],
        disabled: false,
        _secret: b.secret,
      });
      return ok({}, 201);
    }
    if (path === "handoff" && m === "GET") return ok(st.handoff);
    if (path === "handoff" && m === "PUT") {
      st.handoff = st.handoff.map((h) =>
        h.propertyId === b.propertyId ? { ...h, enabled: b.enabled } : h,
      );
      return ok(b);
    }
    if (path === "identity/rules" && m === "GET") return ok({ rules: st.rules, merges: [] });
    if (path === "identity/rules" && m === "POST") {
      st.rules = { version: 2, ...b };
      return ok(st.rules);
    }
    if (path === "users" && m === "GET") return ok(st.users);
    if (path === "users" && m === "POST") {
      st.users = [
        ...st.users.filter((x) => x.email !== b.email),
        { userId: "u", email: b.email, role: b.role, propertyId: b.propertyId ?? null },
      ];
      return ok({ ok: true }, 201);
    }
    if (path === "config/state" && m === "GET") return ok(st.state);
    if (path === "config/state" && m === "PUT") {
      st.statePuts.push(b);
      st.state = b.resources;
      return ok({ recorded: b.resources.length, released: 0 });
    }
    if (path === "config/policy") return ok(st.policy);
    if (path === "config/approvals" && m === "GET")
      return ok(st.approvals.filter((a) => a.planDigest === q.get("digest")));
    if (path === "config/approvals" && m === "POST") {
      const a = { id: `a${st.approvals.length}`, status: "pending", planDigest: b.planDigest };
      st.approvals.push(a);
      return ok(a, 201);
    }
    if (path === "consent/settings")
      return { ok: false, status: 404, json: async () => ({ error: "not_found" }) };
    return ok([]);
  };
  return { st, log, http };
}

afterEach(() => vi.unstubAllGlobals());

describe("config file", () => {
  it("accepts singletons, labels keyless items and rejects duplicates", () => {
    const c = configFromRaw({
      version: 1,
      identityRules: { priority: ["email"] },
      handoff: [{ property: "web", enabled: true }],
      connectors: [{ connector: "stripe", sourceKey: "acct_1", property: "web" }],
    });
    expect(c.identityRules?.[0]?.name).toBe("default");
    expect(c.handoff?.[0]?.name).toBe("web");
    expect(c.connectors?.[0]?.name).toBe("stripe/acct_1");
    expect(() =>
      configFromRaw({
        flags: [
          { name: "a", property: "web" },
          { name: "a", property: "web" },
        ],
      }),
    ).toThrow(/duplicate/);
    expect(
      configFromRaw({
        flags: [
          { name: "a", property: "web" },
          { name: "a", property: "shop" },
        ],
      }).flags,
    ).toHaveLength(2);
    expect(() => configFromRaw({ nope: [] })).toThrow(/unknown resource kind/);
  });

  it("rejects inline secrets, allows references", () => {
    expect(() => checkSecrets({ connectors: [{ secret: "whsec_live" }] })).toThrow(/never inline/);
    expect(() => checkSecrets({ destinations: [{ config: { apiKey: "k" } }] })).toThrow(
      /config\.apiKey/,
    );
    expect(() => checkSecrets({ connectors: [{ secret: "${env:STRIPE_SECRET}" }] })).not.toThrow();
    expect(() => checkSecrets({ x: [{ secret: "${var:s}" }] })).toThrow(); // variables live in git
    expect(() =>
      checkSecrets({ warehouseModels: [{ dsnEnv: "BV_WH_X", primaryKey: ["id"] }] }),
    ).not.toThrow();
  });

  it("merges overlays by item key and supports $delete", () => {
    const base = {
      variables: { rollout: 10 },
      flags: [
        { name: "a", property: "web", enabled: false, variants: [{ key: "on", weight: 1 }] },
        { name: "b", property: "web", enabled: true },
      ],
    };
    const out = mergeOverlay(base, {
      variables: { rollout: 100 },
      flags: [
        { name: "a", property: "web", enabled: true },
        { name: "b", property: "web", $delete: true },
        { name: "c", property: "web" },
      ],
    });
    expect(out.variables).toEqual({ rollout: 100 });
    expect(out.flags).toEqual([
      { name: "a", property: "web", enabled: true, variants: [{ key: "on", weight: 1 }] },
      { name: "c", property: "web" },
    ]);
  });

  it("loads environments, sibling overlay files, variables and secret refs", async () => {
    const d = dir();
    const f = join(d, "bivrotha.yaml");
    writeFileSync(join(d, "hook.secret"), "s3cret\n");
    writeFileSync(
      f,
      `variables:
  pct: 10
environments:
  prod:
    variables:
      pct: 50
connectors:
  - connector: stripe
    sourceKey: acct_\${var:env}
    property: web
    secret: \${env:STRIPE_SECRET}
    apiToken: \${file:hook.secret}
flags:
  - name: checkout
    property: web
    enabled: true
    default_variant: off
    rollout_pct: \${var:pct}
`,
    );
    writeFileSync(
      join(d, "bivrotha.prod.yaml"),
      "flags:\n  - name: checkout\n    property: web\n    enabled: false\n",
    );
    const c = await loadConfig(f, { env: "prod", environ: { STRIPE_SECRET: "whsec" } });
    expect(c.flags?.[0]).toMatchObject({ enabled: false, rollout_pct: 50 });
    expect(c.connectors?.[0]).toMatchObject({
      sourceKey: "acct_prod",
      secret: "whsec",
      apiToken: "s3cret",
    });
    await expect(loadConfig(f, { env: "prod", environ: {} })).rejects.toThrow(/STRIPE_SECRET/);
    await expect(loadConfig(f, { env: "qa", environ: { STRIPE_SECRET: "x" } })).rejects.toThrow(
      /environment "qa"/,
    );
    expect(
      (await loadConfig(f, { vars: { env: "dev" }, environ: { STRIPE_SECRET: "x" } })).flags?.[0]
        ?.rollout_pct,
    ).toBe(10);
  });

  it("reads ${vault:} from KV v2", async () => {
    const d = dir();
    const f = join(d, "c.yaml");
    writeFileSync(
      f,
      "connectors:\n  - connector: stripe\n    sourceKey: a\n    property: web\n    secret: ${vault:kv/data/stripe#webhook}\n",
    );
    const http = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ data: { data: { webhook: "whsec_v" } } }),
    }));
    const c = await loadConfig(f, {
      environ: { VAULT_ADDR: "https://v.test", VAULT_TOKEN: "t" },
      http: http as never,
    });
    expect(c.connectors?.[0]?.secret).toBe("whsec_v");
    expect(http).toHaveBeenCalledWith("https://v.test/v1/kv/data/stripe", {
      headers: { "x-vault-token": "t" },
    });
  });
});

describe("adapters", () => {
  const api = (http: never, confirmEnv?: string) => ({
    base: "http://x",
    org: "o1",
    http,
    confirmEnv,
  });

  it("plans and applies flags, journeys, predictions, connectors, handoff, identity rules and users idempotently", async () => {
    const f = fakeApi();
    const cfg = configFromRaw({
      flags: [{ name: "checkout", property: "web", enabled: true, default_variant: "off" }],
      journeys: [{ name: "welcome", status: "live", definition: { steps: [] } }],
      predictions: [
        {
          name: "churn",
          features: ["visits"],
          purpose: "PURPOSE_ANALYTICS",
          l2: 1,
          learning_rate: 0.1,
          epochs: 10,
          holdout_pct: 20,
          min_examples: 100,
        },
      ],
      connectors: [
        {
          connector: "stripe",
          sourceKey: "acct",
          property: "web",
          secret: "whsec",
          purposes: ["PURPOSE_ANALYTICS"],
        },
      ],
      handoff: [{ property: "web", enabled: true }],
      identityRules: { priority: ["account_id", "contact_token"], limits: {} },
      users: [{ email: "a@x.test", role: "approver" }],
    });
    const a = api(f.http as never, "prod");
    const first = await planAgainstLive(a, cfg, false);
    expect(first.map((c) => `${c.op} ${c.kind}`)).toEqual([
      "create flags",
      "create journeys",
      "create predictions",
      "create connectors",
      "create identityRules",
      "create users",
      "update handoff",
    ]);
    await applyChanges(a, first);
    expect(f.st.flags[P1]?.[0]).toMatchObject({ key: "checkout", rollout_pct: 100, variants: [] });
    expect(f.st.journeys[0]).toMatchObject({ status: "live", definition: { steps: [] } });
    expect(f.st.connectors[0]).toMatchObject({ propertyId: P1, _secret: "whsec" });
    expect(f.st.handoff[0]?.enabled).toBe(true);
    expect(await planAgainstLive(a, cfg, false)).toEqual([]);
  });

  it("sends x-confirm-environment on flag writes only when asked", async () => {
    const f = fakeApi();
    const cfg = configFromRaw({
      flags: [{ name: "x", property: "web", enabled: true, default_variant: "off" }],
    });
    await expect(
      applyChanges(api(f.http as never), await planAgainstLive(api(f.http as never), cfg, false)),
    ).rejects.toThrow(/409 confirm_environment/);
  });

  it("says which endpoint is missing for kinds the server lacks", async () => {
    const f = fakeApi();
    await expect(
      planAgainstLive(
        api(f.http as never),
        configFromRaw({ consent: [{ propertyId: P1 }] }),
        false,
      ),
    ).rejects.toThrow(/consent settings API \(CON-2/);
  });

  it("never compares write-only secrets", () => {
    const cfg = configFromRaw({
      connectors: [{ connector: "s", sourceKey: "k", propertyId: P1, secret: "a", purposes: [] }],
    });
    expect(comparedFields("connectors", cfg.connectors?.[0] as never)).toEqual([
      "propertyId",
      "purposes",
    ]);
    expect(
      plan(cfg, {
        connectors: [{ name: "s/k", connector: "s", sourceKey: "k", propertyId: P1, purposes: [] }],
      }),
    ).toEqual([]);
  });

  it("has an adapter per documented kind", () => {
    const schema = JSON.parse(readFileSync("schema/config.v1.json", "utf8"));
    expect(
      Object.keys(schema.properties)
        .filter((k) => !["$schema", "version", "variables", "environments"].includes(k))
        .sort(),
    ).toEqual([...KINDS].sort());
  });

  it("docs name every kind the schema has (CFG-2)", () => {
    const schema = JSON.parse(readFileSync("schema/config.v1.json", "utf8"));
    const kinds = Object.keys(schema.properties).filter(
      (k) => !["$schema", "version", "variables", "environments"].includes(k),
    );
    const readme = readFileSync("README.md", "utf8");
    const lists = [
      readme.match(/^Kinds: (.+)\.$/m)?.[1] ?? "",
      readme.match(/^The file covers every kind listed above: (.+)\.$/m)?.[1] ?? "",
    ];
    // The monorepo guide; absent in the published CLI mirror.
    const guide = "../../docs/ai-agents.md";
    const covers = /^The file covers every kind in the schema: (.+?)\. /m;
    if (existsSync(guide)) lists.push(readFileSync(guide, "utf8").match(covers)?.[1] ?? "");
    for (const l of lists) {
      const named = new Set(l.split(/,\s*|\s+and\s+/).map((x) => x.replace(/`/g, "").trim()));
      expect([...kinds].filter((k) => !named.has(k))).toEqual([]);
    }
    expect(schema.description).not.toMatch(/`net (plan|apply)`/);
  });
});

describe("state, drift and approvals", () => {
  const item = { name: "vip", definition: { a: 1 }, kMin: 50 };
  const cfg = configFromRaw({ audiences: [item] });
  const fs = comparedFields("audiences", cfg.audiences?.[0] as never);

  it("flags drift when live moved away from what the last apply wrote", () => {
    const state = new Map([["audiences/vip", resourceDigest("audiences", fs, item)]]);
    const live = { audiences: [{ id: "1", name: "vip", definition: { a: 2 }, kMin: 50 }] };
    const [c] = plan(configFromRaw({ audiences: [item] }), live, false, state);
    expect(c?.drift).toBe(true);
    expect(formatPlan([c as never])).toMatch(/drift/);
    // A plain code change (live still matches the last apply) is not drift.
    const [c2] = plan(
      configFromRaw({ audiences: [{ ...item, kMin: 80 }] }),
      { audiences: [{ id: "1", ...item }] },
      false,
      state,
    );
    expect(c2?.drift).toBeUndefined();
    // Recorded but deleted in the dashboard.
    expect(plan(cfg, { audiences: [] }, false, state)[0]).toMatchObject({
      op: "create",
      drift: true,
    });
    expect(adoptYaml([c as never])).toContain("kMin: 50");
  });

  it("binds the plan digest to content and finds sensitive changes", () => {
    const a = plan(cfg, {});
    const b = plan(configFromRaw({ audiences: [{ ...item, kMin: 51 }] }), {});
    expect(planDigest(a)).not.toBe(planDigest(b));
    expect(planDigest(a)).toBe(planDigest(plan(cfg, {})));
    const ch = plan(
      configFromRaw({ properties: [{ name: "web", sharingMode: "network", domains: ["a"] }] }),
      { properties: [{ id: "p", name: "web", sharingMode: "private", domains: ["a"] }] },
    );
    expect(
      sensitive({ requireApproval: true, sensitiveKinds: ["properties.sharingMode"] }, ch),
    ).toHaveLength(1);
    expect(
      sensitive({ requireApproval: true, sensitiveKinds: ["properties.domains"] }, ch),
    ).toHaveLength(0);
  });

  it("apply refuses sensitive changes without an approval, then applies and records state", async () => {
    const f = fakeApi({ policy: { requireApproval: true, sensitiveKinds: ["handoff"] } });
    vi.stubGlobal("fetch", f.http);
    const d = dir();
    const file = join(d, "c.yaml");
    writeFileSync(file, "handoff:\n  - property: web\n    enabled: true\n");
    const out: string[] = [];
    const io = { out: (s: string) => out.push(s), err: (s: string) => out.push(s) };
    const args = [file, "--api", "http://x", "--org", "o1", "--yes"];
    expect(await run(["apply", ...args], io)).toBe(7);
    expect(f.log.some((l) => l === "PUT handoff")).toBe(false);
    expect(await run(["approval", "request", ...args], io)).toBe(0);
    expect(await run(["apply", ...args], io)).toBe(7); // still pending
    (f.st.approvals[0] as Record<string, unknown>).status = "approved";
    expect(await run(["apply", ...args], io)).toBe(0);
    expect(f.log).toContain("PUT handoff");
    expect(f.st.statePuts[0]).toMatchObject({
      approvalId: "a0",
      locked: true,
      resources: [{ kind: "handoff", name: P1 }],
    });
    expect(await run(["plan", ...args, "--detailed-exitcode"], io)).toBe(0);
  });

  it("plan --detailed-exitcode exits 2 on changes and writes a markdown summary", async () => {
    const f = fakeApi();
    vi.stubGlobal("fetch", f.http);
    const d = dir();
    const file = join(d, "c.yaml");
    const md = join(d, "plan.md");
    writeFileSync(file, "identityRules:\n  priority: [email]\n");
    const io = { out: () => {}, err: () => {} };
    expect(
      await run(
        ["plan", file, "--api", "http://x", "--org", "o1", "--detailed-exitcode", "--markdown", md],
        io,
      ),
    ).toBe(2);
    expect(readFileSync(md, "utf8")).toMatch(/identityRules\/default/);
    expect(formatMarkdown([], { digest: "a".repeat(64) })).toMatch(/No changes/);
  });
});

describe("stringifyYaml", () => {
  it("round-trips through parseYaml", () => {
    const v = {
      flags: [
        {
          name: "a",
          enabled: true,
          variants: [{ key: "on", weight: 1 }],
          tags: [],
          n: 3,
          s: "x: y",
          e: "",
        },
      ],
      m: { "k k": null },
    };
    expect(parseYaml(stringifyYaml(v))).toEqual(v);
  });
});

describe("plan --target and saved plans (CLI-11)", () => {
  const ch = (kind: string, name: string) => ({ op: "create", kind, name }) as never;
  it("keeps only targeted kinds and resources", () => {
    const all = [ch("flags", "a"), ch("flags", "b"), ch("audiences", "x")];
    expect(targeted(all, [])).toHaveLength(3);
    expect(targeted(all, ["flags"]).map((c: { name: string }) => c.name)).toEqual(["a", "b"]);
    expect(targeted(all, ["flags/b", "audiences"])).toHaveLength(2);
    expect(() => targeted(all, ["nope/x"])).toThrow(/unknown kind/);
  });
  it("refuses a stale or malformed saved plan", () => {
    expect(() => checkSavedPlan('{"digest":"abc"}', "abc")).not.toThrow();
    expect(() => checkSavedPlan('{"digest":"abc"}', "def")).toThrow(/stale/);
    expect(() => checkSavedPlan("{}", "abc")).toThrow(/not a saved plan/);
  });
  it("fills file, env and targets the apply command line leaves out", () => {
    const t = JSON.stringify({ file: "b.yaml", env: "prod", targets: ["flags/a"] });
    expect(savedPlanArgs(t, ["--plan", "p.json"])).toEqual([
      "b.yaml",
      "--env",
      "prod",
      "--target",
      "flags/a",
    ]);
    expect(savedPlanArgs(t, ["c.yaml", "--env", "dev", "--target", "flags"])).toEqual([]);
  });
});

describe("flag rollout guardrails in config (FLG-7)", () => {
  it("validates like the API and never writes read-only fields", () => {
    const ok = { guardrails: [{ event: "purchase", max_drop_pct: 5 }], guardrail_baseline_days: 7 };
    expect(flagGuardrailError(ok)).toBeNull();
    expect(flagGuardrailError({ guardrail_baseline_days: 40 })).toMatch(/1 to 28/);
    expect(flagGuardrailError({ guardrails: [{ event: "a", max_drop_pct: 0 }] })).toMatch(
      /above 0/,
    );
    const dup = [
      { event: "a", max_drop_pct: 1 },
      { event: "a", max_drop_pct: 2 },
    ];
    expect(flagGuardrailError({ guardrails: dup })).toMatch(/duplicate/);
    const b = flagBody({ name: "f", ...ok, guardrail_result: {}, killed_at: "x" } as never);
    expect(b).toMatchObject({ key: "f", guardrails: ok.guardrails, guardrail_baseline_days: 7 });
    expect(b).not.toHaveProperty("guardrail_result");
    expect(b).not.toHaveProperty("killed_at");
  });
});
