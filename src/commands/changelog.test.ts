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
  version: "2026-12-18",
  entries: [
    {
      id: "2026-12-17:changed:SEC-25",
      date: "2026-12-17",
      kind: "changed",
      breaking: true,
      area: "api",
      ids: ["SEC-25"],
      text: "Token ids are opaque.",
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

describe("changelog", () => {
  it("reads the public changelog without a token", async () => {
    const c = cli();
    expect(await c.bv(["changelog", "-o", "json"])).toBe(EXIT.OK);
    expect(c.calls).toHaveLength(1);
    expect(c.calls[0]?.url).toBe("https://app.bivrotha.com/api/v1/changelog");
    expect(c.calls[0]?.headers).toEqual({ "user-agent": "bivrotha-cli" });
    expect(JSON.parse(c.out.join(""))).toEqual(BODY);
  });

  it("sends --breaking and --since as the API filters", async () => {
    const c = cli();
    const argv = ["changelog", "--breaking", "--since", "2026-12-01", "--api", "http://api.test"];
    expect(await c.bv([...argv, "-o", "json"])).toBe(EXIT.OK);
    const url = "http://api.test/api/v1/changelog?breaking=true&since=2026-12-01";
    expect(c.calls[0]?.url).toBe(url);
  });

  it("sends --kind, a --since time and --unreleased as the API filters", async () => {
    const c = cli();
    const argv = ["changelog", "--kind", "pricing,limits", "--since", "2026-12-18T09:00:00Z"];
    expect(await c.bv([...argv, "--unreleased", "--api", "http://api.test", "-o", "json"])).toBe(
      EXIT.OK,
    );
    const url =
      "http://api.test/api/v1/changelog?since=2026-12-18T09%3A00%3A00Z&kind=pricing%2Climits&released=false";
    expect(c.calls[0]?.url).toBe(url);
  });

  it("reports an API error with its exit code", async () => {
    const c = cli(400, { error: "invalid_request", message: "Use a date as YYYY-MM-DD." });
    expect(await c.bv(["changelog", "--since", "soon"])).toBe(EXIT.INVALID);
    expect(c.err.join("")).toContain("invalid_request");
  });

  it("is listed in the help and has its own help text", async () => {
    expect(HELP).toMatch(/\n {2}changelog +what changed and when it went live/);
    const c = cli();
    expect(await c.bv(["changelog", "--help"])).toBe(EXIT.OK);
    expect(c.out.join("")).toContain("bivrotha changelog [--breaking] [--since DAY|TIME]");
    expect(c.calls).toHaveLength(0);
  });
});
