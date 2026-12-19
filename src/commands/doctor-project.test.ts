import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXIT, parseArgs } from "../args.ts";
import { run } from "../cli.ts";
import { resolveCtx } from "../ctx.ts";
import type { Check } from "./doctor.ts";
import { envFileVars, projectChecks, scanProject } from "./doctor-project.ts";
import { detect, envVars } from "./init.ts";

function project(files: Record<string, unknown>): string {
  const root = mkdtempSync(join(tmpdir(), "bv-project-"));
  for (const [f, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), typeof content === "string" ? content : JSON.stringify(content));
  }
  return root;
}
const sdk = (version: string) => ({ name: "@bivrotha/sdk", version });
const noFetch = (async () => {
  throw new Error("no network in this test");
}) as unknown as typeof fetch;
const ctx = resolveCtx(parseArgs([]), {}, { profiles: {} });
const by = (checks: Check[]) => Object.fromEntries(checks.map((c) => [c.check, c]));

// two workspaces on different SDK versions, each with its own installed copy
const SPLIT = {
  "package.json": { name: "shop", private: true, workspaces: ["apps/*"] },
  "apps/web/package.json": { name: "web", dependencies: { "@bivrotha/sdk": "0.4.0", next: "15" } },
  "apps/web/.env.local": "NEXT_PUBLIC_BIVROTHA_PROPERTY_KEY=bvp_public123\n",
  "apps/admin/package.json": {
    name: "admin",
    dependencies: { "@bivrotha/sdk": "^0.3.2", react: "19" },
    devDependencies: { vite: "5" },
  },
  "node_modules/@bivrotha/sdk/package.json": sdk("0.4.0"),
  "apps/admin/node_modules/@bivrotha/sdk/package.json": sdk("0.3.2"),
  // not the project's own packages: never read as workspaces
  "node_modules/left-pad/package.json": {
    name: "left-pad",
    dependencies: { "@bivrotha/sdk": "9" },
  },
  "dist/package.json": { name: "built", dependencies: { "@bivrotha/sdk": "8" } },
};

describe("doctor --project (DX-58)", () => {
  it("fails when workspaces declare different SDK versions, listing both", async () => {
    const root = project(SPLIT);
    const checks = by(await projectChecks(root, ctx, noFetch, {}));
    expect(checks["sdk versions"]?.status).toBe("fail");
    expect(checks["sdk versions"]?.detail).toContain("@bivrotha/sdk: ");
    expect(checks["sdk versions"]?.detail).toContain("0.4.0 (apps/web)");
    expect(checks["sdk versions"]?.detail).toContain("^0.3.2 (apps/admin)");
    expect(checks["duplicate sdk"]?.status).toBe("fail");
    expect(checks["duplicate sdk"]?.detail).toContain("0.4.0 at node_modules/@bivrotha/sdk");
    expect(checks["duplicate sdk"]?.detail).toContain(
      "0.3.2 at apps/admin/node_modules/@bivrotha/sdk",
    );
    // web has its key in .env.local; admin (Vite) has none
    expect(checks.env?.status).toBe("fail");
    expect(checks.env?.detail).toContain("apps/admin (react): VITE_BIVROTHA_PROPERTY_KEY");
    expect(checks.env?.detail).not.toContain("apps/web");
    expect(checks["config drift"]?.status).toBe("skip");
  });

  it("passes a project on one version with one copy and its variables set", async () => {
    const root = project({
      "package.json": { name: "shop", workspaces: ["apps/*"] },
      "apps/web/package.json": { dependencies: { "@bivrotha/sdk": "0.4.0", next: "15" } },
      "apps/api/package.json": {
        dependencies: { "@bivrotha/node": "0.4.0", "@bivrotha/sdk": "workspace:*" },
      },
      ".env": "BIVROTHA_PROPERTY_ID=p1\nexport BIVROTHA_API_KEY='bvk_x'\nEMPTY=\n",
      ".env.example": "NEXT_PUBLIC_BIVROTHA_PROPERTY_KEY=example\n",
      "node_modules/@bivrotha/sdk/package.json": sdk("0.4.0"),
      "node_modules/@bivrotha/node/package.json": { name: "@bivrotha/node", version: "0.4.0" },
    });
    expect(scanProject(root).manifests).toHaveLength(3);
    expect([...envFileVars(root)].sort()).toEqual(["BIVROTHA_API_KEY", "BIVROTHA_PROPERTY_ID"]);
    const env = { NEXT_PUBLIC_BIVROTHA_PROPERTY_KEY: "bvp_public123" };
    const checks = by(await projectChecks(root, ctx, noFetch, env));
    expect(checks["sdk versions"]).toMatchObject({
      status: "pass",
      detail: "@bivrotha/node 0.4.0, @bivrotha/sdk 0.4.0",
    });
    expect(checks["duplicate sdk"]?.status).toBe("pass");
    expect(checks.env?.status).toBe("pass");
    // without the process variable the example file does not count
    expect(by(await projectChecks(root, ctx, noFetch, {})).env?.status).toBe("fail");
  });

  it("skips what a project without the SDK has nothing to say about", async () => {
    const root = project({ "index.html": "<html></html>" });
    const checks = by(await projectChecks(root, ctx, noFetch, {}));
    expect(checks).toMatchObject({
      "sdk versions": { status: "skip" },
      "duplicate sdk": { status: "skip" },
      env: { status: "skip" },
      "config drift": { status: "skip" },
    });
    expect(await projectChecks(join(root, "nope"), ctx, noFetch, {})).toMatchObject([
      { check: "project", status: "fail" },
    ]);
  });

  it("names the variables each kind of project reads", () => {
    const next = project({ "package.json": { dependencies: { next: "15" } } });
    expect(envVars(detect(next)).required).toEqual(["NEXT_PUBLIC_BIVROTHA_PROPERTY_KEY"]);
    const node = project({ "package.json": { dependencies: { express: "5" } } });
    expect(envVars(detect(node))).toEqual({
      required: ["BIVROTHA_PROPERTY_ID", "BIVROTHA_API_KEY"],
      optional: ["BIVROTHA_EDGE_URL"],
    });
    expect(envVars(detect(project({ "pubspec.yaml": "name: app" }))).required).toEqual([]);
  });

  it("counts the changes between bivrotha.yaml and the live workspace as a warning", async () => {
    const root = project({
      "bivrotha.yaml": "version: 1\nschemas:\n  - name: buy\n    jsonSchema:\n      type: object\n",
    });
    expect(by(await projectChecks(root, ctx, noFetch, {}))["config drift"]).toMatchObject({
      status: "skip",
      detail: "needs a token: run `bivrotha login`",
    });
    const urls: string[] = [];
    const f = (async (url: string) => {
      urls.push(url);
      const state = url.includes("/config/state");
      return {
        ok: !state,
        status: state ? 404 : 200,
        headers: { get: () => "application/json" },
        json: async () => (state ? { error: "not found" } : []),
        text: async () => "[]",
      };
    }) as unknown as typeof fetch;
    const live = { ...ctx, token: "t", org: "o1" };
    const drift = by(await projectChecks(root, live, f, {}))["config drift"];
    expect(drift?.status).toBe("warn");
    expect(drift?.detail).toContain("1 change(s) between bivrotha.yaml and the live workspace");
    expect(drift?.detail).toContain("1 to create");
    expect(urls.some((u) => u.includes("/api/v1/schemas"))).toBe(true);
  });
});

describe("doctor flags (DX-58)", () => {
  const io = () => {
    const o: string[] = [];
    const e: string[] = [];
    return { o, e, io: { out: (s: string) => void o.push(s), err: (s: string) => void e.push(s) } };
  };
  const deps = { env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" }, tty: false };

  it("--only project runs the project group alone and exits 1 on a failure", async () => {
    const root = project(SPLIT);
    const a = io();
    const code = await run(["doctor", "--project", root, "--only", "project", "--json"], a.io, {
      ...deps,
      fetch: noFetch,
    });
    expect(code).toBe(EXIT.ERROR);
    const out = JSON.parse(a.o.join("")) as { ok: boolean; checks: Check[] };
    expect(out.ok).toBe(false);
    expect(out.checks.map((c) => c.check)).toEqual([
      "sdk versions",
      "duplicate sdk",
      "env",
      "config drift",
    ]);
    expect(out.checks[0]).toMatchObject({ check: "sdk versions", status: "fail" });
  });

  it("--only page with --url runs the page group; a wrong group is a usage error", async () => {
    const html = `<html><head><script src="https://cdn.example/npm/@bivrotha/sdk@0.4.0/dist/bivrotha.global.js"></script></head></html>`;
    const f = (async (url: string) => ({
      ok: url === "https://shop.example/",
      status: url === "https://shop.example/" ? 200 : 404,
      headers: {
        get: (k: string) => (k === "content-security-policy" ? "connect-src 'self'" : null),
      },
      text: async () => html,
      json: async () => ({}),
    })) as unknown as typeof fetch;
    const a = io();
    const argv = ["doctor", "--url", "https://shop.example/", "--only", "page", "--json"];
    expect(await run(argv, a.io, { ...deps, fetch: f })).toBe(EXIT.ERROR);
    const out = JSON.parse(a.o.join("")) as { checks: Check[] };
    expect(out.checks.map((c) => c.check)).toEqual([
      "page",
      "csp connect",
      "csp script",
      "sdk version",
      "sri",
      "preflight",
      "secret leak",
    ]);
    expect(out.checks[1]).toMatchObject({ check: "csp connect", status: "fail" });
    expect(out.checks[1]?.detail).toContain("https://edge.bivrotha.com");
    expect(await run(["doctor", "--only", "pages"], io().io, deps)).toBe(EXIT.USAGE);
    expect(await run(["doctor", "--only", "page"], io().io, deps)).toBe(EXIT.USAGE);
  });
});
