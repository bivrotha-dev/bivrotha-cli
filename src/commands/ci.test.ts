import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { problemAnnotations } from "../apply/annotations.ts";
import { checkJsonSchema } from "../apply/validate.ts";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";
import { annotate, githubFormat } from "../output.ts";
import { bundledSchema, SCHEMA_NAMES } from "./schema-of.ts";

const secrets: Secrets = { kind: "memory", get: () => undefined, set: () => {}, delete: () => {} };
const tmp = () => mkdtempSync(join(tmpdir(), "bv-ci-"));
const put = (root: string, rel: string, text: string) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
  return join(root, rel);
};
async function cli(argv: string[], fetchFn?: typeof fetch) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(
    argv,
    { out: (s) => void out.push(s), err: (s) => void err.push(s) },
    {
      env: { BIVROTHA_CONFIG_DIR: join(tmp(), "cfg"), CI: "1" },
      secrets,
      tty: false,
      ...(fetchFn ? { fetch: fetchFn } : {}),
    },
  );
  return { code, out: out.join(""), err: err.join("") };
}
const schemaOf = (name: string) => JSON.parse(bundledSchema(name)) as Record<string, unknown>;
const problemsOf = (value: unknown, schema: Record<string, unknown>) =>
  checkJsonSchema(value, schema).map((i) => `${i.path.join(".")}: ${i.message}`);
const valid = (value: unknown, name: string) => problemsOf(value, schemaOf(name));

describe("annotate (DX-64)", () => {
  it("writes workflow commands with file, line, column and title", () => {
    const rows = annotate([
      { level: "error", message: "must be boolean", file: "a/b.yaml", line: 4, col: 5, title: "x" },
      { level: "warning", message: "careful" },
    ]);
    expect(rows).toBe(
      "::error file=a/b.yaml,line=4,col=5,title=x::must be boolean\n::warning::careful\n",
    );
  });

  it("escapes %, CR and LF in the message", () => {
    expect(annotate([{ level: "notice", message: "100%\r\nnext line" }])).toBe(
      "::notice::100%25%0D%0Anext line\n",
    );
  });

  it("also escapes : and , in properties, and not in the message", () => {
    const level = "error" as const;
    const row = { level, message: "a:b,c", file: "C:\\x,y.yaml", title: "t:1,2\n" };
    expect(annotate([row])).toBe("::error file=C%3A\\x%2Cy.yaml,title=t%3A1%2C2%0A::a:b,c\n");
  });

  it("prints nothing for no rows", () => {
    expect(annotate([])).toBe("");
  });

  it("--format takes github and nothing else", () => {
    expect(githubFormat(undefined)).toBe(false);
    expect(githubFormat("github")).toBe(true);
    expect(() => githubFormat("junit")).toThrow(/github/);
  });

  it("a config problem becomes an error on its line, under the root file's directory", () => {
    const p = {
      file: "slots.yaml",
      line: 3,
      col: 7,
      path: "recommendationSlots[0].topUp",
      message: "must be boolean",
      rule: "schema",
    };
    expect(problemAnnotations([p], "ci/bivrotha.yaml")).toEqual([
      {
        level: "error",
        message: "recommendationSlots[0].topUp: must be boolean",
        file: "ci/slots.yaml",
        line: 3,
        col: 7,
        title: "schema",
      },
    ]);
  });
});

describe("schema-of and the bundled JSON Schemas (DX-64)", () => {
  it("prints each schema, with its own $id", async () => {
    for (const name of SCHEMA_NAMES) {
      const r = await cli(["schema-of", name]);
      expect(r.code).toBe(0);
      expect(JSON.parse(r.out).$id).toBe(`https://bivrotha.com/schemas/${name}.v1.json`);
    }
    expect((await cli(["schema-of", "nope"])).code).toBe(2);
    expect((await cli(["schema-of"])).code).toBe(2);
  });
});

describe("machine output carries schemaVersion and matches its schema (DX-64)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("config validate --json, valid and invalid", async () => {
    const d = tmp();
    const ok = put(d, "ok.yaml", "version: 1\n");
    const good = JSON.parse((await cli(["config", "validate", ok, "--json"])).out);
    expect(good).toEqual({ schemaVersion: 1, ok: true, problems: [] });
    expect(valid(good, "validate")).toEqual([]);
    const bad = put(d, "bad.yaml", "recommendationSlots:\n  - name: a\n    topUp: true\n");
    const r = await cli(["config", "validate", bad, "--json"]);
    expect(r.code).toBe(5);
    const doc = JSON.parse(r.out);
    expect(doc.ok).toBe(false);
    expect(doc.problems.length).toBeGreaterThan(0);
    expect(valid(doc, "validate")).toEqual([]);
  });

  it("config validate --format github prints an error annotation on the line", async () => {
    const bad = put(tmp(), "bad.yaml", "recommendationSlots:\n  - name: a\n    topUp: true\n");
    const r = await cli(["config", "validate", bad, "--format", "github"]);
    expect(r.code).toBe(5);
    expect(r.out).toMatch(/^::error file=.*bad\.yaml,line=\d+,col=\d+,title=schema::/m);
  });

  it("doctor --json and --format github", async () => {
    const down = (async () => new Response("nf", { status: 404 })) as typeof fetch;
    const r = await cli(["doctor", "--json", "--only", "account"], down);
    const doc = JSON.parse(r.out);
    expect(doc.schemaVersion).toBe(1);
    expect(doc.ok).toBe(false);
    expect(valid(doc, "doctor")).toEqual([]);
    const g = await cli(["doctor", "--only", "account", "--format", "github"], down);
    expect(g.code).toBe(1);
    expect(g.out).toMatch(/^::error title=doctor token::no token/m);
  });

  const audiences = () =>
    vi.stubGlobal("fetch", async (url: string) => {
      const path = (url.split("/api/v1/")[1] ?? "").split("?")[0];
      return path === "audiences"
        ? { ok: true, status: 200, json: async () => [] }
        : { ok: false, status: 404, json: async () => ({ error: "not_found" }) };
    });
  const config = (text = "audiences:\n  - name: vip\n    definition: {a: 1}\n") =>
    put(tmp(), "bivrotha.yaml", text);
  const flags = ["--api", "http://x", "--org", "o1"];

  it("plan --json and plan --out", async () => {
    audiences();
    const file = config();
    const saved = join(dirname(file), "plan.json");
    const r = await cli(["plan", file, ...flags, "--json", "--out", saved]);
    expect(r.code).toBe(0);
    const doc = JSON.parse(r.out);
    expect(doc.schemaVersion).toBe(1);
    expect(doc.changes).toMatchObject([{ op: "create", kind: "audiences", name: "vip" }]);
    expect(valid(doc, "plan")).toEqual([]);
    const file2 = JSON.parse(readFileSync(saved, "utf8"));
    expect(file2).toMatchObject({ version: 1, schemaVersion: 1 });
    const savedSchema = { $defs: schemaOf("plan").$defs, $ref: "#/$defs/savedPlan" };
    expect(problemsOf(file2, savedSchema)).toEqual([]);
  });

  it("plan --format github puts a notice on the line where the item starts", async () => {
    audiences();
    const r = await cli(["plan", config(), ...flags, "--format", "github"]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(
      /^::notice file=.*bivrotha\.yaml,line=2,col=\d+,title=plan create::create audiences\/vip$/m,
    );
  });

  it("an invalid file with --format github gives error annotations and exit 5", async () => {
    audiences();
    const file = config("recommendationSlots:\n  - name: a\n    topUp: true\n");
    const r = await cli(["plan", file, ...flags, "--format", "github"]);
    expect(r.code).toBe(5);
    expect(r.out).toMatch(/^::error file=.*bivrotha\.yaml,line=\d+,col=\d+,title=schema::/m);
  });

  it("an unknown --format is a usage error", async () => {
    audiences();
    const r = await cli(["plan", config(), ...flags, "--format", "junit"]);
    expect(r.code).toBe(2);
  });

  const event = (title: string, extra: object = {}, version = "1.0.0") =>
    JSON.stringify({
      title,
      "x-version": version,
      type: "object",
      properties: { a: { type: "string" } },
      required: ["a"],
      ...extra,
    });

  it("schema validate prints an annotation on the schema file", async () => {
    const d = tmp();
    put(d, "ok.schema.json", event("ok"));
    put(d, "bad.schema.json", event("Bad Title"));
    const r = await cli(["schema", "validate", d, "--format", "github"]);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(
      /^::error file=.*bad\.schema\.json,line=1,title=schema validate::Bad Title: \$: title must be snake_case/m,
    );
    expect(r.out).not.toMatch(/ok\.schema\.json/);
  });

  it("schema compat annotates a change that needs a bigger bump, and a removed schema", async () => {
    const d = tmp();
    put(join(d, "base"), "signup.schema.json", event("signup"));
    put(join(d, "base"), "gone.schema.json", event("gone"));
    const wider = event(
      "signup",
      { properties: { a: { type: "string" }, b: { type: "string" } }, required: ["a", "b"] },
      "1.1.0",
    );
    put(join(d, "next"), "signup.schema.json", wider);
    const argv = ["schema", "compat", join(d, "base"), join(d, "next"), "--format", "github"];
    const r = await cli(argv);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(
      /^::error file=.*next\/signup\.schema\.json,line=\d+,title=schema compat::signup: major change \(version bump insufficient\)/m,
    );
    expect(r.out).toMatch(
      /^::error file=.*base\/gone\.schema\.json,line=1,title=schema compat::gone: removed/m,
    );
  });

  it("generate --check --format github annotates the call that has no schema", async () => {
    const d = tmp();
    put(d, "schemas/signup.schema.json", event("signup"));
    const lines = ['import a from "a";', "", 'analytics.track("purchase", {});'];
    put(d, "src/app.ts", `${[...lines, 'analytics.track("signup", {});'].join("\n")}\n`);
    const argv = ["generate", join(d, "schemas"), "--check", join(d, "src")];
    const r = await cli([...argv, "--call", "analytics.track", "--format", "github"]);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(
      /^::error file=.*src\/app\.ts,line=3,title=generate check::tracks "purchase", which has no schema$/m,
    );
    expect(r.out).not.toMatch(/"signup"/);
  });
});
