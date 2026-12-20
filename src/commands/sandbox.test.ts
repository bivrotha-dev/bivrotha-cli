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

  // EV-110: sandbox seed and clear fill and empty a dev property
  const PROP = "0197e0a0-5a11-7c3e-9d2f-3b6a4c8e1f21";

  it("seed posts the property and the flags to /sandbox/seed", async () => {
    const accepted = { jobId: "j1", status: "queued", estimate: { events: 100, subjects: 10 } };
    const { e, calls } = env(
      [
        ...["sandbox", "seed", "--property", PROP, "--scenario", "storefront"],
        ...["--subjects", "50", "--days", "7", "--seed", "3"],
      ],
      [accepted],
    );
    expect(await sandbox(e)).toEqual(accepted);
    expect(calls[0]?.url).toBe("http://a/api/v1/sandbox/seed");
    expect(calls[0]?.init.method).toBe("POST");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      propertyId: PROP,
      scenario: "storefront",
      subjects: 50,
      days: 7,
      seed: 3,
    });
  });

  it("seed sends only the property when no flag is given", async () => {
    const { e, calls } = env(["sandbox", "seed", "--property", PROP], [{ jobId: "j1" }]);
    await sandbox(e);
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ propertyId: PROP });
  });

  it("seed needs a property and refuses a bad scenario or size", async () => {
    await expect(sandbox(env(["sandbox", "seed"], []).e)).rejects.toMatchObject({ code: 2 });
    await expect(
      sandbox(env(["sandbox", "seed", "--property", PROP, "--scenario", "retail"], []).e),
    ).rejects.toMatchObject({ code: 2 });
    await expect(
      sandbox(env(["sandbox", "seed", "--property", PROP, "--subjects", "5"], []).e),
    ).rejects.toMatchObject({ code: 2 });
    await expect(
      sandbox(env(["sandbox", "seed", "--property", PROP, "--days", "91"], []).e),
    ).rejects.toMatchObject({ code: 2 });
  });

  it("seed --wait follows the job until it has succeeded", async () => {
    const { e, calls } = env(
      ["sandbox", "seed", "--property", PROP, "--wait"],
      [
        { jobId: "j1", status: "queued" },
        { status: "succeeded", result: { events: 100 } },
      ],
    );
    const out = (await sandbox(e)) as { job: { status: string } };
    expect(out.job.status).toBe("succeeded");
    expect(calls[1]?.url).toBe("http://a/api/v1/jobs/j1");
  });

  it("seed --wait fails when the job failed", async () => {
    const { e } = env(
      ["sandbox", "seed", "--property", PROP, "--wait"],
      [{ jobId: "j1" }, { status: "failed", error: "events_not_stored" }],
    );
    await expect(sandbox(e)).rejects.toThrow("failed: events_not_stored");
  });

  it("clear deletes /sandbox/seed with the property in the query", async () => {
    const { e, calls } = env(["sandbox", "clear", "--property", PROP], [{ jobId: "j2" }]);
    expect(await sandbox(e)).toEqual({ jobId: "j2" });
    expect(calls[0]?.init.method).toBe("DELETE");
    expect(calls[0]?.url).toBe(`http://a/api/v1/sandbox/seed?propertyId=${PROP}`);
  });
});
