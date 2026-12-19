import { describe, expect, it } from "vitest";
import { EXIT } from "../args.ts";
import { HELP, run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";

const secrets: Secrets = {
  kind: "memory",
  get: () => undefined,
  set: () => undefined,
  delete: () => undefined,
};
const BODY = {
  checkedAt: "2026-12-19T10:00:00.000Z",
  sdks: [
    {
      id: "py",
      package: "bivrotha",
      repoVersion: "0.4.2",
      published: true,
      publishedVersion: "0.4.2",
      publishedAt: "2026-12-19T03:12:12.000Z",
      installHint: "`pip install bivrotha`",
    },
    {
      id: "ruby",
      package: "bivrotha",
      repoVersion: "0.4.1",
      published: false,
      publishedVersion: null,
      publishedAt: null,
      installHint: '`gem "bivrotha", git: "https://github.com/bivrotha-dev/bivrotha-ruby"`',
    },
  ],
};

function cli(status = 200, body: unknown = BODY) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const f = async (url: string, init?: { headers?: Record<string, string> }) => {
    calls.push({ url, headers: init?.headers ?? {} });
    const text = JSON.stringify(body);
    return { ok: status < 300, status, headers: { get: () => null }, text: async () => text };
  };
  const out: string[] = [];
  const err: string[] = [];
  const io = { out: (s: string) => void out.push(s), err: (s: string) => void err.push(s) };
  const bv = (argv: string[]) =>
    run(argv, io, {
      env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
      secrets,
      tty: false,
      fetch: f as unknown as typeof fetch,
    });
  return { bv, calls, out, err };
}

describe("sdks", () => {
  it("reads the public list without a token and prints one row per package", async () => {
    const c = cli();
    expect(await c.bv(["sdks", "-o", "json"])).toBe(EXIT.OK);
    expect(c.calls).toHaveLength(1);
    expect(c.calls[0]?.url).toBe("https://app.bivrotha.com/api/v1/sdks");
    expect(c.calls[0]?.headers).toEqual({ "user-agent": "bivrotha-cli" });
    expect(JSON.parse(c.out.join(""))).toEqual([
      {
        sdk: "py",
        package: "bivrotha",
        repo: "0.4.2",
        published: "0.4.2 (2026-12-19)",
        install: "`pip install bivrotha`",
      },
      {
        sdk: "ruby",
        package: "bivrotha",
        repo: "0.4.1",
        published: "git only",
        install: '`gem "bivrotha", git: "https://github.com/bivrotha-dev/bivrotha-ruby"`',
      },
    ]);
  });

  it("--published and --unpublished keep one half", async () => {
    const a = cli();
    await a.bv(["sdks", "--published", "-o", "json"]);
    expect((JSON.parse(a.out.join("")) as { sdk: string }[]).map((r) => r.sdk)).toEqual(["py"]);
    const b = cli();
    await b.bv(["sdks", "--unpublished", "--api", "http://api.test", "-o", "json"]);
    expect((JSON.parse(b.out.join("")) as { sdk: string }[]).map((r) => r.sdk)).toEqual(["ruby"]);
    expect(b.calls[0]?.url).toBe("http://api.test/api/v1/sdks");
  });

  it("reports an API error with its exit code", async () => {
    const c = cli(503, { error: "unavailable" });
    expect(await c.bv(["sdks"])).toBe(EXIT.UNAVAILABLE);
    expect(c.err.join("")).toContain("unavailable");
  });

  it("is listed in the help and has its own help text", async () => {
    expect(HELP).toMatch(/\n {2}sdks +which SDKs are published/);
    const c = cli();
    expect(await c.bv(["sdks", "--help"])).toBe(EXIT.OK);
    expect(c.out.join("")).toContain("bivrotha sdks [--published | --unpublished]");
    expect(c.calls).toHaveLength(0);
  });
});
