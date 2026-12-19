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
const RECEIPT = {
  id: "0b6f1f6e-3c1d-4f0e-9a52-6a8f1f2f7a10",
  status: "received",
  trackingUrl: "https://app.bivrotha.com/api/v1/docs/feedback/0b6f1f6e-3c1d-4f0e-9a52-6a8f1f2f7a10",
};

function cli(status = 201, body: unknown = RECEIPT) {
  const calls: { url: string; init: { method?: string; headers?: object; body?: string } }[] = [];
  const f = async (
    url: string,
    init: { method?: string; headers?: object; body?: string } = {},
  ) => {
    calls.push({ url, init });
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

describe("feedback docs", () => {
  it("posts the report without a token and prints the receipt", async () => {
    const c = cli();
    const text = "step 3 names a flag that does not exist";
    expect(await c.bv(["feedback", "docs", "quickstart", "-m", text, "-o", "json"])).toBe(EXIT.OK);
    expect(c.calls[0]?.url).toBe("https://app.bivrotha.com/api/v1/docs/feedback");
    expect(c.calls[0]?.init.method).toBe("POST");
    expect(JSON.parse(c.calls[0]?.init.body ?? "{}")).toEqual({
      page: "quickstart",
      kind: "wrong",
      message: text,
    });
    expect(JSON.parse(c.out.join(""))).toEqual(RECEIPT);
  });

  it("sends the kind and the optional fields", async () => {
    const c = cli();
    await c.bv([
      "feedback",
      "docs",
      "packages/node",
      "--message",
      "flushAt is documented as 20 but the default is 10",
      "--kind",
      "wrong",
      "--sdk",
      "@bivrotha/node",
      "--sdk-version",
      "0.4.1",
      "--request-id",
      "req_12345678",
      "--email",
      "dev@example.com",
    ]);
    expect(JSON.parse(c.calls[0]?.init.body ?? "{}")).toEqual({
      page: "packages/node",
      kind: "wrong",
      message: "flushAt is documented as 20 but the default is 10",
      sdk: "@bivrotha/node",
      sdkVersion: "0.4.1",
      requestId: "req_12345678",
      email: "dev@example.com",
    });
  });

  it("needs a page and a message, and a known kind", async () => {
    const c = cli();
    expect(await c.bv(["feedback", "docs", "quickstart"])).toBe(EXIT.USAGE);
    expect(await c.bv(["feedback", "docs", "-m", "a long enough message"])).toBe(EXIT.USAGE);
    expect(
      await c.bv(["feedback", "docs", "q", "-m", "a long enough message", "--kind", "x"]),
    ).toBe(EXIT.USAGE);
    expect(c.calls).toHaveLength(0);
  });

  it("reports the rate limit with its exit code", async () => {
    const c = cli(429, { error: "rate_limited", retryAfter: 600 });
    expect(await c.bv(["feedback", "docs", "q", "-m", "a long enough message"])).toBe(
      EXIT.UNAVAILABLE,
    );
    expect(c.err.join("")).toContain("rate_limited");
  });

  it("is listed in the help and has its own help text", async () => {
    expect(HELP).toMatch(/\n {2}feedback +report a problem with a docs page/);
    const c = cli();
    expect(await c.bv(["feedback", "--help"])).toBe(EXIT.OK);
    expect(c.out.join("")).toContain("bivrotha feedback docs <page> -m <text>");
  });
});
