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
const BODY = { maxBatchEvents: 100, serverBatch: { maxEvents: 1000 }, rate: { scopes: [] } };

function cli(status = 200, body: unknown = BODY, env: Record<string, string> = {}) {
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
      env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1", ...env },
      secrets,
      tty: false,
      fetch: f as unknown as typeof fetch,
    });
  return { bv, calls, out, err };
}

describe("edge-limits", () => {
  it("reads the public document without a key", async () => {
    const c = cli();
    expect(await c.bv(["edge-limits", "-o", "json"])).toBe(EXIT.OK);
    expect(c.calls[0]?.url).toBe("https://edge.bivrotha.com/v1/limits");
    expect(c.calls[0]?.headers).toEqual({ "user-agent": "bivrotha-cli" });
    expect(JSON.parse(c.out.join(""))).toEqual(BODY);
  });

  it("sends the property and key when both are set", async () => {
    const c = cli(200, BODY, { BIVROTHA_API_KEY: "bvk_x" });
    expect(await c.bv(["edge-limits", "--property", "p1", "-o", "json"])).toBe(EXIT.OK);
    expect(c.calls[0]?.headers["x-bivrotha-property"]).toBe("p1");
    expect(c.calls[0]?.headers["x-bivrotha-secret"]).toBe("bvk_x");
  });

  it("reports a wrong key with its exit code", async () => {
    const body = { error: "bad_secret", message: "bad secret" };
    const c = cli(401, body, { BIVROTHA_API_KEY: "bvk_x" });
    expect(await c.bv(["edge-limits", "--property", "p1"])).not.toBe(EXIT.OK);
    expect(c.err.join("")).toContain("bad_secret");
  });

  it("is listed in the help", async () => {
    expect(HELP).toMatch(/\n {2}edge-limits +every limit the edge enforces/);
    const c = cli();
    expect(await c.bv(["edge-limits", "--help"])).toBe(EXIT.OK);
    expect(c.out.join("")).toContain("bivrotha edge-limits [--property <id>]");
  });
});
