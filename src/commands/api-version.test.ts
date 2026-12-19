import { describe, expect, it } from "vitest";
import { parseArgs } from "../args.ts";
import { run } from "../cli.ts";
import { resolveCtx } from "../ctx.ts";

const reply = (body: unknown, status = 200) =>
  ({
    ok: status < 300,
    status,
    headers: { get: () => "application/json" },
    text: async () => JSON.stringify(body),
  }) as unknown;

function call(
  argv: string[],
  env: Record<string, string> = {},
  answer: unknown = {},
  status = 200,
) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const f = (async (url: string, init?: { headers?: Record<string, string> }) => {
    calls.push({ url, headers: init?.headers ?? {} });
    return reply(answer, status);
  }) as unknown as typeof fetch;
  const out: string[] = [];
  const done = run(
    argv,
    { out: (s: string) => void out.push(s), err: () => {} },
    {
      env: {
        BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
        CI: "1",
        BIVROTHA_TOKEN: "bvpat_t",
        ...env,
      },
      secrets: { kind: "memory" as const, get: () => undefined, set: () => {}, delete: () => {} },
      tty: false,
      fetch: f,
    },
  );
  return { calls, out, done };
}

describe("API-Version pin (DX-85)", () => {
  it("--api-version and BIVROTHA_API_VERSION resolve, the flag first", () => {
    const none = { profiles: {} };
    expect(resolveCtx(parseArgs(["--api-version", "2026-12-19"]), {}, none).apiVersion).toBe(
      "2026-12-19",
    );
    expect(
      resolveCtx(parseArgs([]), { BIVROTHA_API_VERSION: "2026-12-01" }, none).apiVersion,
    ).toBe("2026-12-01");
    expect(
      resolveCtx(parseArgs(["--api-version", "2026-12-19"]), { BIVROTHA_API_VERSION: "x" }, none)
        .apiVersion,
    ).toBe("2026-12-19");
    expect(resolveCtx(parseArgs([]), {}, none).apiVersion).toBeUndefined();
  });

  it("every management call carries it, and none without it", async () => {
    const pinned = call(["api", "GET", "/orgs", "--api-version", "2026-12-19", "--json"]);
    expect(await pinned.done).toBe(0);
    expect(pinned.calls[0]?.headers["api-version"]).toBe("2026-12-19");
    const plain = call(["api", "GET", "/orgs", "--json"]);
    await plain.done;
    expect(plain.calls[0]?.headers["api-version"]).toBeUndefined();
  });

  it("api diff reads GET /changelog/diff without a login", async () => {
    const diff = { from: "2026-12-18", to: "2026-12-19", changes: [] };
    const r = call(
      ["api", "diff", "--from", "2026-12-18", "--to", "2026-12-19", "--json"],
      { BIVROTHA_TOKEN: "" },
      diff,
    );
    expect(await r.done).toBe(0);
    expect(r.calls[0]?.url).toBe(
      "https://app.bivrotha.com/api/v1/changelog/diff?from=2026-12-18&to=2026-12-19",
    );
    expect(JSON.parse(r.out.join(""))).toEqual(diff);
  });

  it("api diff needs --from, and a refused date is an error", async () => {
    expect(await call(["api", "diff", "--json"]).done).not.toBe(0);
    const r = call(
      ["api", "diff", "--from", "2031-01-01", "--json"],
      {},
      { error: "invalid_request", fields: [{ path: "query.from", rule: "invalid_format:date" }] },
      400,
    );
    expect(await r.done).not.toBe(0);
  });
});
