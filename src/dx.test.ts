import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BUILTIN_ALIASES, expandAlias, splitWords } from "./aliases.ts";
import { run } from "./cli.ts";
import type { Secrets } from "./ctx.ts";
import { EXAMPLES, resourceExamples } from "./examples.ts";
import { COMMANDS, completion } from "./meta.ts";
import { RESOURCES } from "./resources.ts";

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

/** Records requests; answers every one with `body`. */
function rec(body: unknown = []) {
  const calls: { method: string; url: string }[] = [];
  const f = async (url: string, init?: { method?: string }) => {
    calls.push({ method: init?.method ?? "GET", url });
    const text = JSON.stringify(body);
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => JSON.parse(text),
      text: async () => text,
    };
  };
  return { f: f as unknown as typeof fetch, calls };
}

function cli(f: typeof fetch, dir = mkdtempSync(join(tmpdir(), "bv-dx-"))) {
  const out: string[] = [];
  const err: string[] = [];
  const deps = {
    env: {
      BIVROTHA_CONFIG_DIR: dir,
      BIVROTHA_TOKEN: "t",
      BIVROTHA_API_URL: "https://api.test",
      BIVROTHA_ORG: "00000000-0000-0000-0000-000000000001",
      CI: "1",
    },
    dir,
    secrets: mem(),
    tty: false,
    fetch: f,
  };
  const go = (...argv: string[]) =>
    run(argv, { out: (s) => void out.push(s), err: (s) => void err.push(s) }, deps);
  return { go, out, err, dir };
}

describe("command aliases", () => {
  it("splits like a shell", () => {
    expect(splitWords(`events tail --name "page view" --x 'a b'`)).toEqual([
      "events",
      "tail",
      "--name",
      "page view",
      "--x",
      "a b",
    ]);
  });

  it("expands the first word only, and never over a real command", () => {
    const known = (n: string) => ["events", "use"].includes(n);
    expect(expandAlias(["tail", "--name", "x"], undefined, known)).toEqual([
      "events",
      "tail",
      "--name",
      "x",
    ]);
    expect(expandAlias(["ev", "-q"], { ev: "events tail" }, known)).toEqual([
      "events",
      "tail",
      "-q",
    ]);
    expect(expandAlias(["events", "send"], { events: "use" }, known)).toEqual(["events", "send"]);
    expect(expandAlias(["--json", "tail"], undefined, known)).toEqual(["--json", "tail"]);
    // one level: an alias that names another alias is left as it is
    expect(expandAlias(["a"], { a: "b", b: "use" }, known)).toEqual(["b"]);
    expect(BUILTIN_ALIASES.switch).toBe("use");
  });

  it("alias set/list/rm keep user aliases in config.json and refuse a real command", async () => {
    const { f } = rec();
    const c = cli(f);
    expect(await c.go("alias", "set", "ev", "events tail --limit 20")).toBe(0);
    expect(JSON.parse(readFileSync(join(c.dir, "config.json"), "utf8")).aliases).toEqual({
      ev: "events tail --limit 20",
    });
    c.out.length = 0;
    expect(await c.go("alias", "list", "--json")).toBe(0);
    expect(c.out.join("")).toContain('"name": "ev"');
    expect(c.out.join("")).toContain('"source": "built-in"');
    expect(await c.go("alias", "set", "events", "use")).toBe(2);
    expect(await c.go("alias", "set", "audiences", "use")).toBe(2);
    expect(await c.go("alias", "rm", "ev")).toBe(0);
    expect(await c.go("alias", "rm", "ev")).toBe(4);
  });

  it("runs the command an alias stands for", async () => {
    const { f, calls } = rec([]);
    const c = cli(f);
    await c.go("alias", "set", "aud", "audiences list");
    expect(await c.go("aud")).toBe(0);
    expect(calls.some((x) => x.method === "GET" && /\/audiences/.test(x.url))).toBe(true);
  });
});

describe("resource verb aliases", () => {
  it("ls, rm, new, edit and show are list, delete, create, update and get", async () => {
    const { f, calls } = rec({ id: "a1" });
    const c = cli(f);
    expect(await c.go("audiences", "ls")).toBe(0);
    expect(await c.go("audiences", "rm", "a1")).toBe(0);
    expect(await c.go("audiences", "show", "a1")).toBe(0);
    expect(await c.go("audiences", "new", "--data", '{"name":"vip"}')).toBe(0);
    expect(await c.go("audiences", "edit", "a1", "--data", '{"name":"vip2"}')).toBe(0);
    const seen = calls.map((x) => `${x.method} ${new URL(x.url).pathname}`);
    expect(seen).toContain("DELETE /api/v1/audiences/a1");
    expect(seen).toContain("POST /api/v1/audiences");
    expect(seen.some((s) => /^(PUT|PATCH) \/api\/v1\/audiences\/a1/.test(s))).toBe(true);
  });
});

describe("completion for PowerShell", () => {
  it("registers a native completer for bivrotha, bv and net with the command tree", () => {
    const ps = completion(
      "powershell",
      RESOURCES.map((r) => r.name),
      COMMANDS,
    );
    expect(ps).toContain("Register-ArgumentCompleter -Native -CommandName bivrotha,bv,net");
    expect(ps).toContain("'alias'");
    expect(ps).toContain("'--org'");
    expect(() => completion("nushell", [], COMMANDS)).toThrow(/powershell/);
  });
});

describe("--help examples", () => {
  it("every command of the tree has examples, and each is a runnable line", () => {
    for (const name of Object.keys(COMMANDS))
      expect(EXAMPLES[name]?.length, name).toBeGreaterThan(0);
    for (const line of Object.values(EXAMPLES).flat())
      expect(line, line).toMatch(/^(bv |source |echo )/);
  });

  it("derives a resource's examples from the verbs it has", () => {
    for (const r of RESOURCES) for (const l of resourceExamples(r)) expect(l).toContain(r.name);
    const keys = RESOURCES.find((r) => r.name === "keys");
    expect(keys && resourceExamples(keys).join("\n")).toMatch(/bv keys rm <id>/);
  });

  it("prints them under --help for a command and for a resource", async () => {
    const c = cli(rec().f);
    expect(await c.go("plan", "--help")).toBe(0);
    expect(c.out.join("")).toMatch(/Examples:\n {2}bv plan bivrotha\.yaml/);
    c.out.length = 0;
    expect(await c.go("audiences", "--help")).toBe(0);
    expect(c.out.join("")).toMatch(/Examples:\n {2}bv audiences ls/);
  });
});

describe("keys create --snippet", () => {
  it("returns the key with the code to paste and the variables to set", async () => {
    const { f, calls } = rec({ id: "k1", secret: "bvk_test" });
    const c = cli(f);
    expect(await c.go("keys", "create", "--snippet", "--property", "p1", "--json")).toBe(0);
    const j = JSON.parse(c.out.join(""));
    expect(j.id).toBe("k1");
    expect(typeof j.snippet).toBe("string");
    expect(j.env.required).toBeDefined();
    expect(calls.some((x) => x.method === "POST" && /\/keys/.test(x.url))).toBe(true);
  });
});
