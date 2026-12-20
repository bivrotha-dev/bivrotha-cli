import { describe, expect, it, vi } from "vitest";
import { parseArgs } from "../args.ts";
import { agents, agentsTokenBody } from "./agents.ts";
import type { Env } from "./env.ts";

const ORG = "8e1c1d0e-8f43-4d5e-9a57-0d7f0d7d4b8a";

function env(argv: string[], answers: unknown[] = [{}], org?: string) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return Response.json(answers.shift() ?? {});
  });
  const e = {
    args: parseArgs(argv),
    fetch,
    ctx: () => ({ apiUrl: "http://a", token: "tok", dryRun: false, ...(org ? { org } : {}) }),
    io: { out: () => {} },
  } as unknown as Env;
  return { e, calls };
}

describe("agents command (OP-105)", () => {
  it("sandboxes list reads GET /agents/sandboxes", async () => {
    const { e, calls } = env(["agents", "sandboxes", "list"], [[]]);
    expect(await agents(e)).toEqual([]);
    expect(calls[0]?.url).toBe("http://a/api/v1/agents/sandboxes");
    expect(calls[0]?.init.method).toBe("GET");
  });

  it("sandboxes delete sends DELETE for the org id and needs one", async () => {
    const { e, calls } = env(
      ["agents", "sandboxes", "delete", ORG],
      [{ orgId: ORG, deleted: true }],
    );
    await agents(e);
    expect(calls[0]?.url).toBe(`http://a/api/v1/agents/sandboxes/${ORG}`);
    expect(calls[0]?.init.method).toBe("DELETE");
    await expect(agents(env(["agents", "sandboxes", "delete"]).e)).rejects.toMatchObject({
      code: 2,
    });
  });

  it("token --sandbox --ttl-hours posts the lifetime and the parent org", async () => {
    const { e, calls } = env(
      ["agents", "token", "ci", "--sandbox", "--ttl-hours", "1"],
      [{ token: "bvpat_x" }],
      ORG,
    );
    await agents(e);
    expect(calls[0]?.url).toContain("http://a/api/v1/agents/tokens");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      name: "ci",
      sandbox: true,
      ttlHours: 1,
      orgId: ORG,
    });
  });

  it("--ttl-hours is a whole number of hours from 1 to 720", () => {
    for (const v of ["0", "721", "1.5", "x"])
      expect(() =>
        agentsTokenBody(parseArgs(["agents", "token", "ci", "--ttl-hours", v]), undefined),
      ).toThrow(/ttl-hours/);
  });

  it("an unknown sub-command prints the usage", async () => {
    await expect(agents(env(["agents", "nope"]).e)).rejects.toMatchObject({ code: 2 });
  });
});
