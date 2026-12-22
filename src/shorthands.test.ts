import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { run } from "./cli.ts";
import type { Secrets } from "./ctx.ts";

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

type Handler = (url: URL, method: string) => unknown;
/** A fetch that answers by path; the first matching `[pattern, answer]` wins, else 404. */
function routes(table: [RegExp, unknown | Handler][]) {
  const calls: string[] = [];
  const f = async (u: string, init?: { method?: string }) => {
    const url = new URL(u);
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url.pathname}${url.search}`);
    const hit = table.find(([re]) => re.test(`${method} ${url.pathname}`));
    const body = hit
      ? typeof hit[1] === "function"
        ? (hit[1] as Handler)(url, method)
        : hit[1]
      : undefined;
    const text = JSON.stringify(body ?? {});
    return {
      ok: !!hit,
      status: hit ? 200 : 404,
      headers: { get: () => null },
      json: async () => JSON.parse(text),
      text: async () => text,
    };
  };
  return { f: f as unknown as typeof fetch, calls };
}

/** The edge needs a property and its secret key; management calls need neither. */
const EDGE = { BIVROTHA_PROPERTY_ID: "p1", BIVROTHA_API_KEY: "bvk_test" };

function cli(f: typeof fetch, extra: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "bv-sh-"));
  const out: string[] = [];
  const err: string[] = [];
  const deps = {
    env: {
      BIVROTHA_CONFIG_DIR: dir,
      BIVROTHA_TOKEN: "t",
      BIVROTHA_API_URL: "https://api.test",
      BIVROTHA_EDGE_URL: "https://edge.test",
      BIVROTHA_ORG: "00000000-0000-0000-0000-000000000001",
      CI: "1",
      ...extra,
    },
    dir,
    secrets: mem(),
    tty: false,
    fetch: f,
  };
  const go = (...argv: string[]) =>
    run(argv, { out: (s) => void out.push(s), err: (s) => void err.push(s) }, deps);
  return { go, out, err, dir, text: () => out.join("") };
}

describe("events last", () => {
  it("lists the newest n events (default 10)", async () => {
    const r = routes([[/GET \/v1\/events$/, { events: [] }]]);
    const c = cli(r.f, EDGE);
    expect(await c.go("events", "last", "3", "--json")).toBe(0);
    expect(await c.go("events", "last", "--json")).toBe(0);
    expect(r.calls[0]).toMatch(/\/v1\/events\?.*limit=3/);
    expect(r.calls[1]).toMatch(/limit=10/);
    expect(await c.go("events", "last", "zero")).toBe(2);
  });
});

describe("profile <subject>", () => {
  it("is profile get <subject>", async () => {
    const r = routes([[/GET \/v1\/profiles\/user_1$/, { subject: "user_1" }]]);
    const c = cli(r.f, EDGE);
    expect(await c.go("profile", "user_1", "--json")).toBe(0);
    expect(JSON.parse(c.text()).subject).toBe("user_1");
    expect(r.calls[0]).toContain("/v1/profiles/user_1");
    expect(await c.go("profile")).toBe(2);
  });
});

describe("consent get and set", () => {
  it("read and write one subject's consent", async () => {
    const r = routes([
      [/GET \/v1\/consent/, { purposes: ["analytics"] }],
      [/(PUT|POST|PATCH) \/v1\/consent/, { ok: true }],
    ]);
    const c = cli(r.f, EDGE);
    expect(await c.go("consent", "get", "user_1", "--json")).toBe(0);
    expect(await c.go("consent", "set", "user_1", "--purpose", "analytics", "--json")).toBe(0);
    expect(r.calls.some((x) => /^GET .*consent.*user_1/.test(x))).toBe(true);
    expect(r.calls.some((x) => /^(PUT|POST|PATCH) .*consent/.test(x))).toBe(true);
  });
});

describe("audience size", () => {
  const table: [RegExp, unknown][] = [
    [/GET \/api\/v1\/audiences$/, [{ id: "a1", name: "vip" }]],
    [/GET \/api\/v1\/audiences\/a1$/, { id: "a1", name: "vip", size: 42 }],
  ];
  it("finds an audience by name or id and prints its size", async () => {
    const c = cli(routes(table).f);
    expect(await c.go("audience", "size", "vip", "--json")).toBe(0);
    expect(JSON.parse(c.text())).toEqual({ id: "a1", name: "vip", size: 42 });
    c.out.length = 0;
    expect(await c.go("audiences", "size", "a1", "--json")).toBe(0);
    expect(JSON.parse(c.text()).size).toBe(42);
  });
  it("says what to run when there is none", async () => {
    const c = cli(routes(table).f);
    expect(await c.go("audience", "size", "nope")).toBe(4);
    expect(c.err.join("")).toContain("bivrotha audiences ls");
    expect(await c.go("audience", "size")).toBe(2);
  });
});

describe("status", () => {
  it("shows the service, the edge, the context and the plan usage", async () => {
    const r = routes([
      [/GET \/api\/v1\/status$/, { status: "operational" }],
      [/GET \/healthz$/, { ok: true }],
      [/GET \/api\/v1\/billing\/usage$/, { plan: "growth" }],
    ]);
    const c = cli(r.f);
    expect(await c.go("status", "--json")).toBe(0);
    const j = JSON.parse(c.text());
    expect(j.api).toEqual({ ok: true, status: "operational" });
    expect(j.edge.ok).toBe(true);
    expect(j.usage.plan).toBe("growth");
    expect(j.context.org).toBe("00000000-0000-0000-0000-000000000001");
    expect(j.next).toMatch(/doctor/);
  });
  it("reports a down edge and still exits 0", async () => {
    const c = cli(routes([[/GET \/api\/v1\/status$/, { status: "operational" }]]).f);
    expect(await c.go("status", "--json")).toBe(0);
    expect(JSON.parse(c.text()).edge.ok).toBe(false);
  });
});

describe("diff is plan", () => {
  it("runs the plan of the file", async () => {
    const c = cli(routes([]).f);
    const f = join(c.dir, "c.yaml");
    writeFileSync(f, "flags:\n  - name: a\n    property: web\n    renamedFrom: b\n");
    // the file is invalid for flags, so both stop with the same exit code before any request
    const code = await c.go("diff", f);
    expect(code).toBe(5);
    expect(c.err.join("")).toMatch(/renamedFrom is not supported/);
  });
});

describe("open and where", () => {
  it("where prints the list page of a kind without opening anything", async () => {
    const r = routes([[/GET \/api\/v1\/properties$/, []]]);
    const c = cli(r.f);
    expect(await c.go("where", "audience", "--json")).toBe(0);
    expect(JSON.parse(c.text()).url).toBe(
      "https://app.bivrotha.com/audiences?orgId=00000000-0000-0000-0000-000000000001",
    );
  });
  it("takes the dashboard origin from a property link, or from BIVROTHA_DASHBOARD_URL", async () => {
    const r = routes([
      [
        /GET \/api\/v1\/properties$/,
        [{ id: "p", dashboardUrl: "https://dash.example.com/properties/p?orgId=o" }],
      ],
    ]);
    const c = cli(r.f);
    await c.go("where", "monitor", "--json");
    expect(JSON.parse(c.text()).url).toMatch(
      /^https:\/\/dash\.example\.com\/analytics\?orgId=.*#monitors$/,
    );
    const d = cli(routes([]).f, { BIVROTHA_DASHBOARD_URL: "https://x.test/" });
    await d.go("where", "dsr", "--json");
    expect(JSON.parse(d.text()).url).toMatch(/^https:\/\/x\.test\/privacy\?orgId=.*#requests$/);
  });
  it("with an id it prints the resource's own link; an unknown kind is a usage error", async () => {
    const r = routes([
      [
        /GET \/api\/v1\/destinations\/d1$/,
        { dashboardUrl: "https://dash/integrations?destination=d1" },
      ],
    ]);
    const c = cli(r.f);
    expect(await c.go("where", "destination", "d1", "--json")).toBe(0);
    expect(JSON.parse(c.text()).url).toBe("https://dash/integrations?destination=d1");
    expect(await c.go("where", "nope")).toBe(2);
    expect(await c.go("open", "audience", "--no-browser", "--json")).toBe(0);
  });
});

describe("export --property and --check", () => {
  const props = [
    { id: "11111111-1111-1111-1111-111111111111", name: "web" },
    { id: "22222222-2222-2222-2222-222222222222", name: "app" },
  ];
  const world = () =>
    routes([
      [/GET \/api\/v1\/properties$/, props],
      [/GET \/api\/v1\/transformations$/, [{ id: "t1", name: "org-wide", kind: "dsl" }]],
      [
        /GET \/api\/v1\/flags$/,
        (u: URL) =>
          u.searchParams.get("propertyId") === "11111111-1111-1111-1111-111111111111"
            ? [{ key: "f-web", propertyId: "11111111-1111-1111-1111-111111111111", enabled: true }]
            : [{ key: "f-app", propertyId: "22222222-2222-2222-2222-222222222222", enabled: true }],
      ],
    ]);

  it("--property keeps that property's resources only", async () => {
    const c = cli(world().f);
    expect(
      await c.go(
        "export",
        "--kinds",
        "transformations,flags",
        "--property",
        "web",
        "--format",
        "json",
      ),
    ).toBe(0);
    const j = JSON.parse(c.text());
    expect(j.transformations).toBeUndefined();
    expect(JSON.stringify(j)).toContain("f-web");
    expect(JSON.stringify(j)).not.toContain("f-app");
    expect(await c.go("export", "--property", "ghost")).not.toBe(0);
  });

  it("--check is 0 when the file matches, 2 when it differs or is missing", async () => {
    const c = cli(world().f);
    const file = join(c.dir, "bivrotha.yaml");
    expect(await c.go("export", "--kinds", "transformations", "--out", file)).toBe(0);
    expect(await c.go("export", "--kinds", "transformations", "--out", file, "--check")).toBe(0);
    writeFileSync(file, readFileSync(file, "utf8").replace("org-wide", "changed"));
    expect(await c.go("export", "--kinds", "transformations", "--out", file, "--check")).toBe(2);
    expect(c.err.join("")).toMatch(/differs/);
    expect(
      await c.go(
        "export",
        "--kinds",
        "transformations",
        "--out",
        join(c.dir, "none.yaml"),
        "--check",
      ),
    ).toBe(2);
    c.out.length = 0;
    await c.go("export", "--kinds", "transformations", "--out", file, "--check", "--json");
    expect(JSON.parse(c.text()).differ[0].file).toBe(file);
  });

  it("--check on a split directory also notices a file the account no longer has", async () => {
    const c = cli(world().f);
    const dir = join(c.dir, "cfg");
    const root = join(c.dir, "root.yaml");
    expect(await c.go("export", "--kinds", "transformations", "--split", dir, "--out", root)).toBe(
      0,
    );
    expect(
      await c.go("export", "--kinds", "transformations", "--split", dir, "--out", root, "--check"),
    ).toBe(0);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "gone.yaml"), "flags: []\n");
    expect(
      await c.go("export", "--kinds", "transformations", "--split", dir, "--out", root, "--check"),
    ).toBe(2);
    expect(c.err.join("")).toMatch(/gone\.yaml: not in the account/);
  });
});

describe("plan --property", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
  it("keeps only the changes of that property", async () => {
    const r = routes([
      [
        /GET \/api\/v1\/properties$/,
        [
          { id: "11111111-1111-1111-1111-111111111111", name: "web" },
          { id: "22222222-2222-2222-2222-222222222222", name: "app" },
        ],
      ],
      [/GET \/api\/v1\/flags$/, []],
      [/GET \/api\/v1\/config\/(state|policy)/, {}],
      [/GET \/api\/v1\/transformations$/, []],
    ]);
    // plan and apply call the global fetch with the process environment
    vi.stubGlobal("fetch", r.f);
    vi.stubEnv("BIVROTHA_TOKEN", "t");
    vi.stubEnv("BIVROTHA_API_URL", "https://api.test");
    vi.stubEnv("BIVROTHA_ORG", "00000000-0000-0000-0000-000000000001");
    const c = cli(r.f);
    const f = join(c.dir, "c.yaml");
    writeFileSync(
      f,
      "transformations:\n  - name: org-wide\n    kind: dsl\nflags:\n  - name: f-web\n    property: web\n    enabled: true\n    default_variant: off\n  - name: f-app\n    property: app\n    enabled: true\n    default_variant: off\n",
    );
    const code = await c.go("plan", f, "--json");
    expect(code, c.err.join("")).toBe(0);
    const all = JSON.parse(c.text())
      .changes.map((x: { name: string }) => x.name)
      .sort();
    expect(all).toEqual(["f-app", "f-web", "org-wide"]);
    c.out.length = 0;
    expect(await c.go("plan", f, "--property", "web", "--json")).toBe(0);
    expect(JSON.parse(c.text()).changes.map((x: { name: string }) => x.name)).toEqual(["f-web"]);
  });
});

describe("quickstart", () => {
  const cwd = process.cwd();
  // the CLI's node typings leave chdir out
  const chdir = (d: string) => (process as unknown as { chdir(d: string): void }).chdir(d);
  afterEach(() => chdir(cwd));

  it("runs init, then waits for the test event to arrive", async () => {
    const proj = mkdtempSync(join(tmpdir(), "bv-qs-"));
    writeFileSync(join(proj, "package.json"), "{}");
    chdir(proj);
    const r = routes([
      [/POST \/api\/v1\/properties$/, { id: "p1", publicKey: "pk_1" }],
      [/POST \/api\/v1\/keys$/, { id: "k1", secret: "bvk_test" }],
      [/POST \/v1\/events$/, { status: "accepted" }],
      [/GET \/v1\/events\/.+/, { status: "stored" }],
    ]);
    const c = cli(r.f);
    expect(await c.go("quickstart", "--no-install", "--timeout", "2")).toBe(0);
    expect(c.err.join("")).toMatch(/The test event arrived: stored/);
    expect(r.calls.findIndex((x) => x.startsWith("POST /v1/events"))).toBeLessThan(
      r.calls.findIndex((x) => /^GET \/v1\/events\//.test(x)),
    );
  });

  it("exits 1 and points at doctor when the event never arrives", async () => {
    const proj = mkdtempSync(join(tmpdir(), "bv-qs-"));
    writeFileSync(join(proj, "package.json"), "{}");
    chdir(proj);
    const r = routes([
      [/POST \/api\/v1\/properties$/, { id: "p1" }],
      [/POST \/api\/v1\/keys$/, { id: "k1", secret: "bvk_test" }],
      [/POST \/v1\/events$/, { status: "accepted" }],
    ]);
    const c = cli(r.f);
    expect(await c.go("quickstart", "--no-install", "--timeout", "0")).toBe(1);
    expect(c.err.join("")).toContain("bivrotha doctor");
  });
});
