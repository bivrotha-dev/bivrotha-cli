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
  query: "flushAt",
  results: [
    {
      title: "@bivrotha/node",
      heading: "Options",
      kind: "package",
      url: "https://bivrotha.com/docs/packages/node#options",
      markdownUrl: "https://bivrotha.com/md/packages/node.md",
      snippet: "flushAt 20 events per batch",
      score: 8.5,
    },
    {
      title: "POST /v1/batch",
      heading: "POST /v1/batch",
      kind: "operation",
      url: "https://bivrotha.com/docs/edge-api-reference#post-v1-batch",
      markdownUrl: "https://bivrotha.com/md/edge-api-reference.md",
      snippet: "Send up to 100 events",
      score: 3,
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

describe("docs", () => {
  it("searches without a token and prints one row per hit", async () => {
    const c = cli();
    expect(await c.bv(["docs", "flushAt", "-o", "json"])).toBe(EXIT.OK);
    expect(c.calls[0]?.url).toBe("https://app.bivrotha.com/api/v1/docs/search?q=flushAt");
    expect(c.calls[0]?.headers).toEqual({ "user-agent": "bivrotha-cli" });
    const rows = JSON.parse(c.out.join("")) as { kind: string; page: string; markdown: string }[];
    expect(rows.map((r) => [r.kind, r.page, r.markdown])).toEqual([
      ["package", "@bivrotha/node: Options", "https://bivrotha.com/md/packages/node.md"],
      ["operation", "POST /v1/batch", "https://bivrotha.com/md/edge-api-reference.md"],
    ]);
  });

  it("joins the words of the query and sends --kind and --limit", async () => {
    const c = cli();
    await c.bv(["docs", "consent", "revoke", "--kind", "operation", "--limit", "3", "-o", "json"]);
    expect(c.calls[0]?.url).toBe(
      "https://app.bivrotha.com/api/v1/docs/search?q=consent+revoke&kind=operation&limit=3",
    );
  });

  it("needs a query", async () => {
    const c = cli();
    expect(await c.bv(["docs"])).toBe(EXIT.USAGE);
    expect(c.calls).toHaveLength(0);
  });

  it("reports an API error with its exit code", async () => {
    const c = cli(400, { error: "invalid_request" });
    expect(await c.bv(["docs", "x"])).toBe(EXIT.INVALID);
    expect(c.err.join("")).toContain("invalid_request");
  });

  it("is listed in the help and has its own help text", async () => {
    expect(HELP).toMatch(/\n {2}docs +search the docs/);
    const c = cli();
    expect(await c.bv(["docs", "--help"])).toBe(EXIT.OK);
    expect(c.out.join("")).toContain("bivrotha docs <query>");
    expect(c.calls).toHaveLength(0);
  });
});
