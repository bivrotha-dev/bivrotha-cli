import { describe, expect, it, vi } from "vitest";
import { parseArgs } from "../args.ts";
import type { Env } from "./env.ts";
import { sandbox } from "./sandbox.ts";

/** An Env whose management calls go to a recording fake fetch. */
function env(argv: string[], answers: unknown[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return Response.json(answers.shift() ?? {});
  });
  const e = {
    args: parseArgs(argv),
    fetch,
    ctx: () => ({ apiUrl: "http://a", token: "tok", dryRun: false }),
    io: { out: () => {} },
  } as unknown as Env;
  return { e, calls };
}

describe("sandbox command", () => {
  it("create posts sandbox: { seed } and returns the answer", async () => {
    const { e, calls } = env(["sandbox", "create", "--seed", "commerce"], [{ token: "bvpat_x" }]);
    expect(await sandbox(e)).toEqual({ token: "bvpat_x" });
    expect(calls[0]?.url).toBe("http://a/api/v1/agents/tokens");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      name: "sandbox-commerce",
      sandbox: { seed: "commerce" },
    });
  });

  it("create needs a known seed", async () => {
    await expect(sandbox(env(["sandbox", "create"], []).e)).rejects.toMatchObject({ code: 2 });
    await expect(
      sandbox(env(["sandbox", "create", "--seed", "retail"], []).e),
    ).rejects.toMatchObject({ code: 2 });
  });

  it("reset posts the other dataset when asked", async () => {
    const { e, calls } = env(["sandbox", "reset", "--seed", "saas"], [{ status: "running" }]);
    await sandbox(e);
    expect(calls[0]?.url).toBe("http://a/api/v1/agents/sandbox/reset");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ seed: "saas" });
  });

  it("status reads GET /agents/sandbox", async () => {
    const { e, calls } = env(["sandbox", "status"], [{ status: "ready" }]);
    expect(await sandbox(e)).toEqual({ status: "ready" });
    expect(calls[0]?.url).toBe("http://a/api/v1/agents/sandbox");
  });
});
