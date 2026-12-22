import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { run } from "../cli.ts";
import { splitFiles } from "../commands/config.ts";
import { applyChanges, planAgainstLive, sensitive } from "./client.ts";
import { adoptYaml, checkSavedPlan, formatMarkdown, savedPlanArgs, targeted } from "./command.ts";
import { adapter, flagBody, flagGuardrailError, KINDS } from "./kinds.ts";
import {
  checkSecrets,
  expandGlob,
  loadConfig,
  loadFull,
  loadRaw,
  loadWithOrigins,
  mergeOverlay,
} from "./load.ts";
import {
  comparedFields,
  configFromRaw,
  formatPlan,
  plan,
  planDigest,
  resourceDigest,
} from "./plan.ts";
import { formatProblem, validateConfig } from "./validate.ts";
import {
  formatYaml,
  ParseError,
  parseJsonDoc,
  parseYaml,
  parseYamlDoc,
  patchJson,
  patchYaml,
  stringifyYaml,
} from "./yaml.ts";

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
    if (path.startsWith("flags/") && m === "PUT") {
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
    expect(() => checkSecrets({ connectors: [{ secret: `\${env:STRIPE_SECRET}` }] })).not.toThrow();
    expect(() => checkSecrets({ x: [{ secret: `\${var:s}` }] })).toThrow(); // variables live in git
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

  it(`reads \${vault:} from KV v2`, async () => {
    const d = dir();
    const f = join(d, "c.yaml");
    writeFileSync(
      f,
      `connectors:\n  - connector: stripe\n    sourceKey: a\n    property: web\n    secret: \${vault:kv/data/stripe#webhook}\n`,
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
        .filter(
          (k) =>
            ![
              "$schema",
              "version",
              "include",
              "defaults",
              "variables",
              "environments",
              "codegen", // settings for `generate`, not a resource kind: plan and apply skip it
              "orgs", // per-org variables of an org-group apply (OP-101), not a resource kind
            ].includes(k),
        )
        .sort(),
    ).toEqual([...KINDS].sort());
  });

  it("docs name every kind the schema has (CFG-2)", () => {
    const schema = JSON.parse(readFileSync("schema/config.v1.json", "utf8"));
    const kinds = Object.keys(schema.properties).filter(
      (k) =>
        ![
          "$schema",
          "version",
          "include",
          "defaults",
          "variables",
          "environments",
          "codegen",
          "orgs",
        ].includes(k),
    );
    const readme = readFileSync("README.md", "utf8");
    // the config-kinds facts block (tools/docs-facts), which the Config as code section points to
    const lists = [readme.match(/^\d+ config kinds: (.+)\.$/m)?.[1] ?? ""];
    expect(readme).toMatch(/^The file covers every config kind listed under \[Config as code\]/m);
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
    writeFileSync(file, "identityRules:\n  priority: [account_id]\n");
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

  it("writes purpose and bucket_by, defaulting them, and refuses a necessary flag that targets (AJ-67, AJ-68)", () => {
    expect(flagBody({ name: "f" } as never)).toMatchObject({
      purpose: "personalization",
      bucket_by: "subject",
    });
    expect(
      flagBody({ name: "f", purpose: "necessary", bucket_by: "first_seen_id" } as never),
    ).toMatchObject({ purpose: "necessary", bucket_by: "first_seen_id" });
    const check = adapter("flags").check as (r: never) => void;
    const base = { name: "f", propertyId: "p", enabled: true, default_variant: "a" };
    expect(() => check({ ...base, purpose: "necessary" } as never)).not.toThrow();
    expect(() => check({ ...base, purpose: "operational" } as never)).toThrow(/purpose/);
    expect(() => check({ ...base, purpose: "necessary", audience: "a1" } as never)).toThrow(
      /necessary flag cannot target/,
    );
    const rule = (attr: string) => [{ conditions: [{ attr, op: "eq", value: 1 }], variant: "a" }];
    for (const attr of ["audience", "trait.predicted.churn", "preference.tier"])
      expect(() => check({ ...base, purpose: "necessary", rules: rule(attr) } as never)).toThrow(
        /necessary flag cannot target/,
      );
    expect(() =>
      check({ ...base, purpose: "necessary", rules: rule("trait.plan") } as never),
    ).not.toThrow();
  });
});

/** Writes `rel` (with its directories) under `root`. */
const put = (root: string, rel: string, text: string) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
  return join(root, rel);
};
const fileIo = () => {
  const out: string[] = [];
  return {
    out,
    io: { out: (s: string) => void out.push(s), err: (s: string) => void out.push(s) },
  };
};
const noNetwork = () =>
  vi.stubGlobal("fetch", () => {
    throw new Error("the network must not be used");
  });
const flagYaml = (name: string, extra = "") =>
  `flags:\n  - name: ${name}\n    property: web\n    enabled: true\n    default_variant: on\n${extra}`;

describe("yaml anchors, aliases and merge keys (DX-62)", () => {
  it("resolves anchors on maps, lists and scalars, and merge keys", () => {
    const v = parseYaml(`
defaults: &d
  purposes: [analytics]
  tags: &t [a, b]
sources:
  - name: web
    <<: *d
  - name: app
    <<: [*d, {tags: [z], extra: 1}]
    tags: *t
    kMin: &k 5
  - name: other
    kMin: *k
`) as { sources: Record<string, unknown>[] };
    expect(v.sources).toEqual([
      { purposes: ["analytics"], tags: ["a", "b"], name: "web" },
      { purposes: ["analytics"], tags: ["a", "b"], extra: 1, name: "app", kMin: 5 },
      { name: "other", kMin: 5 },
    ]);
  });
  it("copies aliased values, so a later edit does not reach the anchor", () => {
    const v = parseYaml("a: &x {k: [1]}\nb: *x\n") as { a: { k: number[] }; b: { k: number[] } };
    v.b.k.push(2);
    expect(v.a.k).toEqual([1]);
  });
  it("lets explicit keys beat merged ones, and the first merge source beat the later", () => {
    expect(
      parseYaml("a: &a {x: 1, y: 1}\nb: &b {x: 2, z: 2}\nc:\n  <<: [*a, *b]\n  y: 9\n"),
    ).toMatchObject({ c: { x: 1, y: 9, z: 2 } });
  });
  it("reports line and column of what it rejects", () => {
    const at = (src: string) => {
      try {
        parseYaml(src);
      } catch (e) {
        if (e instanceof ParseError) return `${e.line}:${e.col} ${e.reason}`;
      }
      return "no error";
    };
    expect(at("a: 1\nb: !!str 5\n")).toMatch(/^2:4 .*tag/);
    expect(at("a: 1\nb: *nope\n")).toMatch(/^2:4 .*nope/);
    expect(at("a: 1\n---\nb: 2\n")).toMatch(/^2:1 .*document/);
    expect(at("a:\n  b: [1,\n    2]\n")).toMatch(/^2:/);
    expect(at("a: 1\nb:\n  <<: 5\n")).toMatch(/^3:/);
  });
  it("records where each key and item was written", () => {
    const d = parseYamlDoc("flags:\n  - name: a\n    rollout_pct: 5\n  - name: b\n");
    expect(d.at(["flags", 0, "rollout_pct"])).toMatchObject({ line: 3, col: 5 });
    expect(d.at(["flags", 1])).toMatchObject({ line: 4, col: 3 });
    expect(() => parseJsonDoc('{"a": }')).toThrow(/line 1/);
  });
  it("keeps files that parsed before parsing to the same value", () => {
    expect(parseYaml("a: \"*.x.test\"\nb: '&c'\nc: 1.5\nd: ~\ne: [a, {b: c}]\n")).toEqual({
      a: "*.x.test",
      b: "&c",
      c: 1.5,
      d: null,
      e: ["a", { b: "c" }],
    });
  });
});

describe("config validate (DX-62)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("accepts anchors and merge keys with the network off", async () => {
    noNetwork();
    const file = put(
      dir(),
      "bivrotha.yaml",
      "version: 1\ndefaults: &d {purposes: [analytics]}\nsources:\n  - name: web\n    <<: *d\n  - name: app\n    <<: *d\n",
    );
    expect(await validateConfig(file)).toEqual([]);
    const { out, io } = fileIo();
    expect(await run(["config", "validate", file], io)).toBe(0);
    expect(out.join("")).toMatch(/^ok$/m);
    expect((await loadConfig(file)).sources?.map((s) => s.purposes)).toEqual([
      ["analytics"],
      ["analytics"],
    ]);
  });

  it("names the line of a flag that names a missing audience, and exits 5", async () => {
    noNetwork();
    const d = dir();
    const file = put(
      d,
      "bivrotha.yaml",
      `audiences:\n  - name: vip\n    definition: {a: 1}\n${flagYaml("checkout_v2", "    audience: ghost\n")}`,
    );
    const { out, io } = fileIo();
    expect(await run(["config", "validate", file], io)).toBe(5);
    expect(out.join("")).toMatch(/:9:5 flags\[0\]\.audience .*ghost/);
    const p = fileIo();
    expect(await run(["plan", file, "--api", "http://x", "--org", "o1"], p.io)).toBe(5);
    expect(p.out.join("")).toMatch(/:9:5 flags\[0\]\.audience/);
    // a kind the file does not manage is not checked: the audience may live in the dashboard
    const loose = put(d, "loose.yaml", flagYaml("a", "    audience: ghost\n"));
    expect(await validateConfig(loose)).toEqual([]);
  });

  it("checks the schema and each kind's own rules, with positions", async () => {
    const file = put(
      dir(),
      "bivrotha.yaml",
      "flags:\n  - name: a\n    property: web\n    enabled: yes\n    default_variant: on\n    rollout_pct: 150\nnope: []\n",
    );
    const lines = (await validateConfig(file)).map(formatProblem);
    expect(lines).toContain("bivrotha.yaml:4:5 flags[0].enabled must be boolean");
    expect(lines).toContain("bivrotha.yaml:6:5 flags[0].rollout_pct must be at most 100");
    expect(lines.some((l) => /^bivrotha.yaml:7:1 nope unknown resource kind/.test(l))).toBe(true);
  });

  it("checks a field rule and an http.template request of a destination (IN-24, IN-38)", async () => {
    const d = dir();
    const doc = (extra: string) =>
      put(
        d,
        `d${extra.length}.yaml`,
        `destinations:\n  - name: t\n    catalogId: http.template\n${extra}`,
      );
    const good = doc(
      '    events: [order_completed]\n    eventMap: {offer_made: Lead}\n    fieldMap:\n      email: {from: traits.email, hash: sha256_normalized}\n      total: attributes.total\n    template:\n      url: "https://x.test/{{ event.name }}"\n      purpose: analytics\n      auth: {type: bearer, token: "{{ secret.k }}"}\n      body: {id: "{{ event.id }}"}\n',
    );
    expect(await validateConfig(good)).toEqual([]);
    const bad = doc(
      '    fieldMap:\n      email: {from: traits.email, hash: md5}\n    template:\n      url: "http://x.test"\n      purpose: analytics\n',
    );
    const lines = (await validateConfig(bad)).map(formatProblem);
    expect(lines.some((l) => /fieldMap/.test(l))).toBe(true);
    expect(lines.some((l) => /template/.test(l))).toBe(true);
  });

  it("does not need a secret to be set, and --json lists the problems", async () => {
    noNetwork();
    const d = dir();
    const ok = put(
      d,
      "ok.yaml",
      `destinations:\n  - name: h\n    catalogId: webhook\n    config: {apiKey: "\${env:NOT_SET_ANYWHERE}"}\n`,
    );
    expect(await validateConfig(ok, { environ: {} })).toEqual([]);
    const bad = put(d, "bad.yaml", "flags:\n  - name: a\n    enabled: true\n");
    const { out, io } = fileIo();
    expect(await run(["config", "validate", bad, "--json"], io)).toBe(5);
    const doc = JSON.parse(out.join("")) as {
      schemaVersion: number;
      ok: boolean;
      problems: { line: number; path: string; rule: string }[];
    };
    expect(doc).toMatchObject({ schemaVersion: 1, ok: false });
    const rows = doc.problems;
    expect(rows.map((r) => r.path)).toEqual(expect.arrayContaining(["flags[0].default_variant"]));
    expect(rows[0]).toMatchObject({ rule: "schema" });
  });

  it("reports a syntax error with the file and place", async () => {
    const file = put(dir(), "x.yaml", "flags:\n  - name: a\n    when: !!str x\n");
    expect((await validateConfig(file)).map(formatProblem)).toEqual([
      expect.stringMatching(/^x.yaml:3:\d+ .*tag/),
    ]);
  });

  it("checks an environment overlay for the --env it is used with", async () => {
    const file = put(
      dir(),
      "c.yaml",
      `${flagYaml("a")}environments:\n  prod:\n    flags:\n      - name: a\n        rollout_pct: 500\n`,
    );
    expect(await validateConfig(file)).toEqual([]);
    expect((await validateConfig(file, { env: "prod" })).map(formatProblem)).toEqual([
      expect.stringMatching(/^c.yaml:10:9 .*rollout_pct must be at most 100/),
    ]);
  });
});

describe("config fmt (DX-62)", () => {
  const messy = `# yaml-language-server: $schema=https://bivrotha.com/schemas/config.v1.json
# my workspace

flags:
    - name:   a
      property: web
      # about rollout
      rules:
          x: 1
      text: |
          line1

            indented


# who is in
audiences:
- name: vip
  definition: {a: 1}
version:   1
include: ["a/*.yaml"]
`;
  const kinds = [...KINDS] as string[];
  it("puts keys in canonical order, keeps comments, and is idempotent", () => {
    const out = formatYaml(messy, kinds);
    expect(out.indexOf("version")).toBeLessThan(out.indexOf("include:"));
    expect(out.indexOf("include:")).toBeLessThan(out.indexOf("audiences:"));
    expect(out.indexOf("audiences:")).toBeLessThan(out.indexOf("flags:"));
    expect(out).toContain("# who is in\naudiences:");
    expect(out).toContain("# about rollout");
    expect(out.startsWith("# yaml-language-server:")).toBe(true);
    expect(out.endsWith("\n")).toBe(true);
    expect(formatYaml(out, kinds)).toBe(out);
    const norm = (v: unknown) => JSON.stringify(v, Object.keys(v as object).sort());
    expect(Object.keys(parseYaml(out) as object).sort()).toEqual(
      Object.keys(parseYaml(messy) as object).sort(),
    );
    expect(norm({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
    expect(parseYaml(out)).toEqual(parseYaml(messy));
  });
  it("keeps anchors and merge keys as written", () => {
    const src = "defaults: &d {purposes: [analytics]}\nsources:\n  - name: a\n    <<: *d\n";
    expect(formatYaml(src, kinds)).toBe(src.replace("\nsources:", "\n\nsources:"));
  });
  it("--check, --write and printing through the command", async () => {
    const d = dir();
    const file = put(d, "c.yaml", messy);
    expect(await run(["config", "fmt", file, "--check"], fileIo().io)).toBe(1);
    expect(readFileSync(file, "utf8")).toBe(messy);
    const b = fileIo();
    expect(await run(["config", "fmt", file], b.io)).toBe(0);
    expect(b.out.join("")).toBe(formatYaml(messy, kinds));
    expect(await run(["config", "fmt", file, "--write"], fileIo().io)).toBe(0);
    expect(await run(["config", "fmt", file, "--check"], fileIo().io)).toBe(0);
    expect(await run(["config", "fmt", file, "--check", "--write"], fileIo().io)).toBe(2);
    expect(await run(["config", "fmt", put(d, "bad.yaml", "a: !x 1\n")], fileIo().io)).toBe(5);
  });
  it("sorts the top-level keys of a JSON file", async () => {
    const file = put(dir(), "c.json", '{"flags": [], "version": 1}');
    expect(await run(["config", "fmt", file, "--write"], fileIo().io)).toBe(0);
    expect(Object.keys(JSON.parse(readFileSync(file, "utf8")))).toEqual(["version", "flags"]);
  });
});

describe("include (DX-70)", () => {
  afterEach(() => vi.unstubAllGlobals());
  const SCHEMA = {
    type: "object",
    title: "order_completed",
    properties: { total: { type: "number" } },
  };
  const split = (d: string) => {
    put(d, "bivrotha.yaml", 'version: 1\ninclude: ["config/*.yaml", "schemas/*.schema.json"]\n');
    put(d, "config/flags.yaml", flagYaml("checkout_v2"));
    put(d, "config/audiences.yaml", "audiences:\n  - name: vip\n    definition: {a: 1}\n");
    put(d, "schemas/order_completed.schema.json", JSON.stringify(SCHEMA));
    return join(d, "bivrotha.yaml");
  };

  it("expands globs in sorted order and records the file of every item", async () => {
    const d = dir();
    const file = split(d);
    const { config, loaded } = await loadWithOrigins(file);
    expect(loaded.parts.map((p) => p.rel)).toEqual([
      "bivrotha.yaml",
      "config/audiences.yaml",
      "config/flags.yaml",
      "schemas/order_completed.schema.json",
    ]);
    expect(Object.keys(config).sort()).toEqual(["audiences", "flags", "schemas"]);
    expect(
      loaded.origins.get("flags/web/checkout_v2") ?? loaded.origins.get("flags/checkout_v2"),
    ).toBe("config/flags.yaml");
    expect(expandGlob(d, "config/*.yaml").map((f) => f.slice(d.length))).toEqual([
      "/config/audiences.yaml",
      "/config/flags.yaml",
    ]);
  });

  it("plan prints the file of each item, and --target-file limits the plan to one file", async () => {
    vi.stubGlobal("fetch", fakeApi().http);
    const file = split(dir());
    const a = fileIo();
    expect(await run(["plan", file, "--api", "http://x", "--org", "o1"], a.io)).toBe(0);
    expect(a.out.join("")).toContain("+ flags/checkout_v2 (config/flags.yaml)");
    expect(a.out.join("")).toContain("(schemas/order_completed.schema.json)");
    const b = fileIo();
    const target = join(dirname(file), "config/flags.yaml");
    expect(
      await run(["plan", file, "--api", "http://x", "--org", "o1", "--target-file", target], b.io),
    ).toBe(0);
    expect(b.out.join("")).toContain("flags/checkout_v2");
    expect(b.out.join("")).not.toContain("audiences/vip");
    const c = fileIo();
    expect(
      await run(
        ["plan", file, "--api", "http://x", "--org", "o1", "--target-file", "nope.yaml"],
        c.io,
      ),
    ).toBe(1);
  });

  it("turns a *.schema.json file into the same schemas item as writing it inline", async () => {
    const d = dir();
    const file = split(d);
    const inline = put(
      d,
      "inline.yaml",
      `schemas:\n  - name: order_completed\n    jsonSchema: ${JSON.stringify(SCHEMA)}\n`,
    );
    const a = (await loadConfig(file)).schemas;
    const b = (await loadConfig(inline)).schemas;
    expect(a).toEqual(b);
    expect(
      plan({ schemas: b ?? [] }, { schemas: [{ name: "order_completed", jsonSchema: SCHEMA }] }),
    ).toEqual([]);
  });

  it("refuses an item defined in two files, naming both, with exit 1 from plan", async () => {
    const d = dir();
    put(d, "bivrotha.yaml", 'include: ["config/*.yaml"]\n');
    put(d, "config/a.yaml", flagYaml("checkout_v2"));
    put(d, "config/b.yaml", flagYaml("checkout_v2"));
    const file = join(d, "bivrotha.yaml");
    await expect(loadConfig(file)).rejects.toThrow(
      /checkout_v2 defined in both config\/a.yaml and config\/b.yaml/,
    );
    const { out, io } = fileIo();
    vi.stubGlobal("fetch", fakeApi().http);
    expect(await run(["plan", file, "--api", "http://x", "--org", "o1"], io)).toBe(1);
    expect(out.join("")).toMatch(/config\/a.yaml and config\/b.yaml/);
  });

  it("stops at an include cycle and at too deep a nest", async () => {
    const d = dir();
    put(d, "a.yaml", 'include: ["b.yaml"]\n');
    put(d, "b.yaml", 'include: ["a.yaml"]\n');
    await expect(loadConfig(join(d, "a.yaml"))).rejects.toThrow(/cycle/);
    const deep = dir();
    for (let i = 0; i < 7; i++) put(deep, `l${i}.yaml`, `include: ["l${i + 1}.yaml"]\n`);
    put(deep, "l7.yaml", "version: 1\n");
    await expect(loadConfig(join(deep, "l0.yaml"))).rejects.toThrow(/deep/);
  });

  it("will not leave the root directory unless allowed", async () => {
    const d = dir();
    put(d, "shared/flags.yaml", flagYaml("shared_flag"));
    put(d, "app/bivrotha.yaml", 'include: ["../shared/*.yaml"]\n');
    const file = join(d, "app/bivrotha.yaml");
    await expect(loadConfig(file)).rejects.toThrow(/--allow-outside/);
    expect((await loadConfig(file, { allowOutside: true })).flags?.[0]?.name).toBe("shared_flag");
  });

  it("errors on a missing literal include and a titleless schema, and warns on an empty glob", async () => {
    const d = dir();
    put(d, "a.yaml", 'include: ["missing.yaml"]\n');
    await expect(loadConfig(join(d, "a.yaml"))).rejects.toThrow(/missing.yaml/);
    put(d, "g.yaml", 'include: ["nothing/*.yaml"]\n');
    expect((await loadFull(join(d, "g.yaml"))).warnings.join("\n")).toMatch(/nothing\/\*.yaml/);
    put(d, "s/untitled.schema.json", '{"type":"object"}');
    put(d, "h.yaml", 'include: ["s/*.schema.json"]\n');
    await expect(loadConfig(join(d, "h.yaml"))).rejects.toThrow(/title/);
  });

  it("applies --env overlays to included files, and a glob skips the overlay itself", async () => {
    const d = dir();
    put(d, "bivrotha.yaml", 'include: ["config/*.yaml"]\n');
    put(d, "config/flags.yaml", flagYaml("a", "    rollout_pct: 5\n"));
    put(
      d,
      "config/flags.prod.yaml",
      "flags:\n  - name: a\n    property: web\n    rollout_pct: 50\n",
    );
    const file = join(d, "bivrotha.yaml");
    const base = await loadConfig(file);
    expect(base.flags).toHaveLength(1);
    expect(base.flags?.[0]?.rollout_pct).toBe(5);
    expect((await loadConfig(file, { env: "prod" })).flags?.[0]?.rollout_pct).toBe(50);
  });

  it("export --split output loads back to the same config", async () => {
    const live = {
      flags: [{ name: "a", property: "web", enabled: true, default_variant: "on" }],
      schemas: [{ name: "order_completed", jsonSchema: SCHEMA }],
    };
    const d = dir();
    const { files, root } = splitFiles(live, {
      dir: join(d, "cfg"),
      root: join(d, "bivrotha.yaml"),
      json: false,
      header: "",
    });
    for (const [f, t] of files) put(join(d, "cfg"), f, t);
    const file = put(d, "bivrotha.yaml", root);
    expect(await loadRaw(file)).toMatchObject(live);
  });
});

describe("patchYaml and adopt --write (DX-72)", () => {
  const src = `# yaml-language-server: $schema=x
version: 1

# the flags
flags:
  - name: checkout_v2   # the flag
    property: web
    enabled: true
    rollout_pct: 10   # ramp slowly

    default_variant: on
    rules:
      x: 1
    audience: vip
  - name: other
    property: web
    enabled: true
    default_variant: on
    rollout_pct: \${var:pct}
audiences:
  - name: vip
    definition: {a: 1}
`;
  const lines = (t: string) => t.split("\n");
  const named = (n: string) => (i: Record<string, unknown>) => i.name === n;

  it("changes only the lines of the field and keeps a trailing comment", () => {
    const r = patchYaml(src, "flags", named("checkout_v2"), { rollout_pct: 25 });
    expect(r.matched).toBe(true);
    expect(r.skipped).toEqual([]);
    const a = lines(src);
    const b = lines(r.text);
    expect(b).toHaveLength(a.length);
    expect(a.map((l, i) => [l, b[i]]).filter(([x, y]) => x !== y)).toEqual([
      ["    rollout_pct: 10   # ramp slowly", "    rollout_pct: 25   # ramp slowly"],
    ]);
  });
  it("replaces list and nested map values, and appends a field that is absent", () => {
    const r = patchYaml(src, "flags", named("checkout_v2"), {
      rules: { x: 2, y: [1, 2] },
      variants: [{ key: "on", weight: 1 }],
    });
    expect(parseYaml(r.text)).toMatchObject({
      flags: [
        {
          name: "checkout_v2",
          rules: { x: 2, y: [1, 2] },
          variants: [{ key: "on", weight: 1 }],
          audience: "vip",
        },
        { name: "other" },
      ],
    });
    expect(lines(r.text)).toContain("  - name: other");
  });
  it("leaves a variable reference, a flow-style item and write-only fields alone", () => {
    const r = patchYaml(src, "flags", named("other"), { rollout_pct: 5 });
    expect(r.text).toBe(src);
    expect(r.skipped).toEqual(["rollout_pct"]);
    const w = patchYaml(
      src,
      "flags",
      named("checkout_v2"),
      { token: "x" },
      { writeOnly: ["token"] },
    );
    expect(w.text).toBe(src);
    const flow = "flags:\n  - {name: a, rollout_pct: 1}\n";
    expect(patchYaml(flow, "flags", named("a"), { rollout_pct: 2 })).toMatchObject({
      text: flow,
      skipped: ["rollout_pct"],
    });
  });
  it("is idempotent", () => {
    const once = patchYaml(src, "flags", named("checkout_v2"), {
      rollout_pct: 25,
      enabled: false,
    }).text;
    expect(
      patchYaml(once, "flags", named("checkout_v2"), { rollout_pct: 25, enabled: false }).text,
    ).toBe(once);
  });
  it("patches a singleton map, a nested overlay block and CRLF files", () => {
    const one = "eventPolicy:\n  property: web # p\n  piiMode: flag\n";
    expect(patchYaml(one, "eventPolicy", () => true, { piiMode: "redact" }).text).toBe(
      "eventPolicy:\n  property: web # p\n  piiMode: redact\n",
    );
    const env = "environments:\n  prod:\n    flags:\n      - name: a\n        rollout_pct: 5\n";
    expect(
      patchYaml(env, "flags", named("a"), { rollout_pct: 7 }, { under: ["environments", "prod"] })
        .text,
    ).toBe(env.replace("5", "7"));
    const crlf = "flags:\r\n  - name: a\r\n    n: 1\r\n";
    expect(patchYaml(crlf, "flags", named("a"), { n: 2 }).text).toBe(
      "flags:\r\n  - name: a\r\n    n: 2\r\n",
    );
  });
  it("patches a JSON file", () => {
    const r = patchJson('{"flags":[{"name":"a","n":1}]}', "flags", named("a"), { n: 2 });
    expect(JSON.parse(r.text)).toEqual({ flags: [{ name: "a", n: 2 }] });
  });

  const flagFile = (extra = "") =>
    flagYaml("checkout_v2", `    rollout_pct: 10   # ramp slowly\n${extra}`);
  async function drifted(file: string, extra: string[] = []) {
    const f = fakeApi();
    vi.stubGlobal("fetch", f.http);
    const args = [file, "--api", "http://x", "--org", "o1", ...extra];
    expect(await run(["apply", ...args, "--yes", "--confirm-env", "prod"], fileIo().io)).toBe(0);
    (f.st.flags[P1]?.[0] as Record<string, unknown>).rollout_pct = 25;
    return { f, args };
  }

  it("--on-drift adopt --write puts the live value in the file and the next plan has no changes", async () => {
    const file = put(dir(), "bivrotha.yaml", flagFile());
    const { args } = await drifted(file);
    const before = readFileSync(file, "utf8");
    const { out, io } = fileIo();
    expect(
      await run(["plan", ...args, "--on-drift", "adopt", "--write", "--detailed-exitcode"], io),
    ).toBe(0);
    expect(out.join("")).toMatch(
      /adopted 1 field\(s\) in .*bivrotha.yaml: flags\/checkout_v2.*rollout_pct/,
    );
    const after = readFileSync(file, "utf8");
    expect(
      lines(before)
        .map((l, i) => [l, lines(after)[i]])
        .filter(([x, y]) => x !== y),
    ).toEqual([["    rollout_pct: 10   # ramp slowly", "    rollout_pct: 25   # ramp slowly"]]);
    expect(await run(["plan", ...args, "--detailed-exitcode"], fileIo().io)).toBe(0);
  });

  it("--write without --on-drift adopt is an error", async () => {
    const file = put(dir(), "c.yaml", flagFile());
    vi.stubGlobal("fetch", fakeApi().http);
    const { out, io } = fileIo();
    expect(await run(["plan", file, "--api", "http://x", "--org", "o1", "--write"], io)).toBe(1);
    expect(out.join("")).toMatch(/--write needs --on-drift adopt/);
  });

  it("writes to the overlay that set the value", async () => {
    const file = put(
      dir(),
      "bivrotha.yaml",
      `${flagFile()}environments:\n  prod:\n    flags:\n      - name: checkout_v2\n        property: web\n        rollout_pct: 40   # prod ramp\n`,
    );
    const { args } = await drifted(file, ["--env", "prod"]);
    expect(await run(["plan", ...args, "--on-drift", "adopt", "--write"], fileIo().io)).toBe(0);
    const text = readFileSync(file, "utf8");
    expect(text).toContain("        rollout_pct: 25   # prod ramp");
    expect(text).toContain("    rollout_pct: 10   # ramp slowly");
  });

  it("writes to the included file the item came from", async () => {
    const d = dir();
    put(d, "bivrotha.yaml", 'include: ["config/*.yaml"]\n');
    const inc = put(d, "config/flags.yaml", flagFile());
    const { args } = await drifted(join(d, "bivrotha.yaml"));
    expect(await run(["plan", ...args, "--on-drift", "adopt", "--write"], fileIo().io)).toBe(0);
    expect(readFileSync(inc, "utf8")).toContain("rollout_pct: 25   # ramp slowly");
    expect(readFileSync(join(d, "bivrotha.yaml"), "utf8")).toBe('include: ["config/*.yaml"]\n');
  });

  it("skips a field written as a variable, prints it as YAML and leaves the file alone", async () => {
    const file = put(
      dir(),
      "c.yaml",
      flagFile().replace("rollout_pct: 10", `rollout_pct: \${var:pct}`),
    );
    const { args } = await drifted(file, ["--var", "pct=10"]);
    const before = readFileSync(file, "utf8");
    const { out, io } = fileIo();
    expect(await run(["plan", ...args, "--on-drift", "adopt", "--write"], io)).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(out.join("")).toMatch(/rollout_pct: 25/);
  });

  it("adoptYaml carries the identity fields of label-keyed kinds", () => {
    const c = (kind: string, desired: Record<string, unknown>, live: Record<string, unknown>) =>
      ({ op: "update", kind, name: desired.name, desired, live, fields: {}, drift: true }) as never;
    const doc = parseYaml(
      adoptYaml([
        c(
          "connectors",
          {
            name: "stripe/acct_1",
            connector: "stripe",
            sourceKey: "acct_1",
            propertyId: P1,
            purposes: ["analytics"],
          },
          { purposes: ["ads"] },
        ),
        c("users", { name: "a@b.co", email: "a@b.co", role: "viewer" }, { role: "admin" }),
      ]),
    ) as Record<string, Record<string, unknown>[]>;
    expect(doc.connectors?.[0]).toMatchObject({
      connector: "stripe",
      sourceKey: "acct_1",
      purposes: ["ads"],
    });
    expect(doc.connectors?.[0]).not.toHaveProperty("name");
    expect(doc.users).toEqual([{ email: "a@b.co", role: "admin" }]);
  });
});
