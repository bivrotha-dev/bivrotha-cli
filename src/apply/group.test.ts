import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseArgs } from "../args.ts";
import type { Api } from "./client.ts";
import { argvForOrg, groupFlags, planOnly, runGroup } from "./group.ts";
import { loadRaw } from "./load.ts";
import { validateConfig } from "./validate.ts";

/** OP-101: config applied to many orgs. */

const PARENT = "11111111-1111-4111-8111-111111111111";
const A = "22222222-2222-4222-8222-222222222222";
const B = "33333333-3333-4333-8333-333333333333";

describe("group flags", () => {
  it("reads --org-group and --orgs, and refuses both", () => {
    expect(groupFlags(["f.yaml", "--org-group", PARENT])).toEqual({ orgs: [], orgGroup: PARENT });
    expect(groupFlags(["f.yaml", "--orgs", `${A},${B}`])).toEqual({
      orgs: [A, B],
      orgGroup: undefined,
    });
    expect(groupFlags(["f.yaml"])).toBeNull();
    expect(() => groupFlags(["--orgs", A, "--org-group", PARENT])).toThrow("alternatives");
  });

  it("a bare --plan is the plans only; --plan <file> is a saved plan", () => {
    expect(planOnly(["f.yaml", "--org-group", PARENT, "--plan"])).toBe(true);
    expect(planOnly(["f.yaml", "--plan", "--yes"])).toBe(true);
    expect(planOnly(["f.yaml", "--plan", "saved.json"])).toBe(false);
    expect(planOnly(["f.yaml"])).toBe(false);
    // the argument parser lets it through
    expect(
      parseArgs(["apply", "f.yaml", "--org-group", PARENT, "--plan"]).flags.get("--plan"),
    ).toBe(true);
    expect(parseArgs(["apply", "f.yaml", "--plan", "p.json"]).flags.get("--plan")).toBe("p.json");
  });

  it("builds the command line of one org", () => {
    expect(argvForOrg("apply", ["f.yaml", "--org-group", PARENT, "--plan"], A)).toEqual([
      "f.yaml",
      "--org",
      A,
      "--dry-run",
    ]);
    expect(
      argvForOrg("plan", ["f.yaml", "--orgs", `${A},${B}`, "--org", "x", "--markdown", "p.md"], B),
    ).toEqual(["f.yaml", "--markdown", `p.${B}.md`, "--org", B]);
    expect(argvForOrg("apply", ["f.yaml", "--org-group", PARENT, "--yes"], A)).toEqual([
      "f.yaml",
      "--yes",
      "--org",
      A,
    ]);
  });
});

/** A fake management API: the group of PARENT has A (writable) and B (not). */
const fake = () => {
  const calls: { method: string; url: string; body?: unknown }[] = [];
  const http: Api["http"] = async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : undefined;
    calls.push({ method: init?.method ?? "GET", url, body });
    return {
      ok: true,
      status: 200,
      json: async () => ({
        orgGroup: PARENT,
        orgs: [
          { orgId: A, displayName: "Alpha", status: "ready", requireApproval: false },
          { orgId: B, displayName: "Beta", status: "forbidden", requireApproval: false },
        ],
      }),
    };
  };
  return { calls, api: { base: "http://x", token: "t", http } as Api };
};

describe("runGroup", () => {
  it("runs the plan once per writable child and skips the ones the caller may not write", async () => {
    const { api, calls } = fake();
    const out: string[] = [];
    const err: string[] = [];
    const ran: { argv: string[]; name: string }[] = [];
    const code = await runGroup(
      "apply",
      ["f.yaml", "--org-group", PARENT, "--plan"],
      { orgs: [], orgGroup: PARENT },
      {
        api,
        out: (s) => out.push(s),
        err: (s) => err.push(s),
        run: async (_c, argv, org) => {
          ran.push({ argv, name: org.name });
          return 0;
        },
      },
    );
    expect(ran).toEqual([{ argv: ["f.yaml", "--org", A, "--dry-run"], name: "Alpha" }]);
    expect(out.join("")).toContain("== Alpha (");
    expect(err.join("")).toContain("skipped Beta");
    expect(code).toBe(1); // one org was not run
    // a plan-only run records nothing
    expect(calls.filter((c) => (c.body as { results?: unknown })?.results)).toEqual([]);
  });

  it("goes on after a failing org, exits with its code and records the outcomes on the parent", async () => {
    const { api, calls } = fake();
    const code = await runGroup(
      "apply",
      ["f.yaml", "--orgs", `${A},${B}`, "--yes"],
      { orgs: [A, B], orgGroup: undefined },
      { api, out: () => {}, err: () => {}, run: async (_c, _a, org) => (org.orgId === A ? 5 : 0) },
    );
    expect(code).toBe(5);
    // --orgs has no parent to record on
    expect(calls.some((c) => c.method === "POST")).toBe(false);

    const g = fake();
    await runGroup(
      "apply",
      ["f.yaml", "--org-group", PARENT, "--yes"],
      { orgs: [], orgGroup: PARENT },
      {
        api: g.api,
        out: () => {},
        err: () => {},
        run: async () => {
          throw new Error("boom");
        },
      },
    );
    const last = g.calls.at(-1);
    expect(last?.url).toContain(`orgGroup=${PARENT}`);
    expect(last?.body).toEqual({ results: [{ orgId: A, ok: false, error: "boom" }] });
  });

  it("refuses a saved plan and --resume in a group run", async () => {
    const { api } = fake();
    const deps = { api, out: () => {}, err: () => {}, run: async () => 0 };
    const f = { orgs: [], orgGroup: PARENT };
    await expect(runGroup("apply", ["f.yaml", "--plan", "p.json"], f, deps)).rejects.toThrow(
      "saved plan",
    );
    await expect(runGroup("apply", ["f.yaml", "--resume", "x"], f, deps)).rejects.toThrow(
      "--resume",
    );
  });
});

describe("per-org variables in the file", () => {
  const file = () => {
    const dir = mkdtempSync(join(tmpdir(), "bv-grp-"));
    const f = join(dir, "bivrotha.yaml");
    writeFileSync(
      f,
      [
        "version: 1",
        "variables: {region: eu, tier: base}",
        `orgs:`,
        `  ${A}: {variables: {tier: gold}}`,
        "  Beta: {variables: {tier: silver, region: us}}",
        "sources:",
        `  - name: web-\${var:region}-\${var:tier}`,
        "",
      ].join("\n"),
    );
    return f;
  };
  const names = async (o?: { id: string; name?: string }) =>
    ((await loadRaw(file(), o ? { org: o } : {})).sources as { name: string }[]).map((s) => s.name);

  it("merges the org's variables over the base, by id or by name", async () => {
    expect(await names()).toEqual(["web-eu-base"]);
    expect(await names({ id: A })).toEqual(["web-eu-gold"]);
    expect(await names({ id: B, name: "Beta" })).toEqual(["web-us-silver"]);
  });

  it("--var still wins, and the orgs block is not a resource", async () => {
    const raw = await loadRaw(file(), { org: { id: A }, vars: { tier: "cli" } });
    expect((raw.sources as { name: string }[])[0]?.name).toBe("web-eu-cli");
    expect(raw).not.toHaveProperty("orgs");
  });

  it("validates: an orgs block holds variables only", async () => {
    expect(await validateConfig(file())).toEqual([]);
    const dir = mkdtempSync(join(tmpdir(), "bv-grp-"));
    const f = join(dir, "bad.yaml");
    writeFileSync(f, `version: 1\norgs:\n  ${A}:\n    sources: []\n`);
    const problems = await validateConfig(f);
    expect(problems.length).toBeGreaterThan(0);
  });
});
