import { describe, expect, it } from "vitest";
import { EXIT } from "../args.ts";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";

const org = "0197e0a0-0000-7000-8000-000000000001";
const secrets: Secrets = { kind: "memory", get: () => undefined, set: () => {}, delete: () => {} };

/** Runs the CLI against a fake management API; returns the exit code and the one request it made. */
async function call(...argv: string[]) {
  const seen: { method?: string | undefined; url: URL; body?: unknown }[] = [];
  const f = (async (u: string, init?: { method?: string; body?: string }) => {
    seen.push({
      method: init?.method,
      url: new URL(u),
      ...(init?.body ? { body: JSON.parse(init.body) } : {}),
    });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as never;
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(
    [...argv, "--json"],
    { out: (s) => void out.push(s), err: (s) => void err.push(s) },
    {
      env: {
        BIVROTHA_TOKEN: "t",
        BIVROTHA_ORG: org,
        BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
        CI: "1",
      },
      fetch: f,
      secrets,
      tty: false,
    },
  );
  return { code, seen, err: err.join("") };
}

describe("rights (CS-44)", () => {
  it("policy reads GET /consent/rights-policy", async () => {
    const r = await call("rights", "policy");
    expect(r.code).toBe(EXIT.OK);
    expect(r.seen[0]?.method).toBe("GET");
    expect(r.seen[0]?.url.pathname).toBe("/api/v1/consent/rights-policy");
  });

  it("policy set sends the mode, the window and the contact page", async () => {
    const r = await call(
      "rights",
      "policy",
      "set",
      "--mode",
      "notify_then_auto",
      "--after-days",
      "3",
      "--contact-url",
      "https://example.test/privacy",
    );
    expect(r.code).toBe(EXIT.OK);
    expect(r.seen[0]?.method).toBe("PUT");
    expect(r.seen[0]?.body).toEqual({
      orgId: org,
      mode: "notify_then_auto",
      autoAfterDays: 3,
      contactUrl: "https://example.test/privacy",
    });
  });

  it("policy set refuses a mode that does not exist, a window out of range and an http link", async () => {
    for (const bad of [
      ["--mode", "never"],
      ["--mode", "auto", "--after-days", "31"],
      ["--mode", "auto", "--contact-url", "http://example.test"],
    ]) {
      const r = await call("rights", "policy", "set", ...bad);
      expect(r.code).toBe(EXIT.USAGE);
      expect(r.seen).toHaveLength(0);
    }
  });

  it("refuse and hold need a reason; approve needs none", async () => {
    expect((await call("rights", "refuse", "c1")).code).toBe(EXIT.USAGE);
    const approve = await call("rights", "approve", "c1");
    expect(approve.seen[0]?.url.pathname).toBe("/api/v1/rights/c1/decision");
    expect(approve.seen[0]?.body).toEqual({ orgId: org, decision: "approve" });
    const refuse = await call(
      "rights",
      "refuse",
      "c1",
      "--reason",
      "legal_obligation",
      "--note",
      "tax records",
    );
    expect(refuse.seen[0]?.body).toEqual({
      orgId: org,
      decision: "refuse",
      reasonCode: "legal_obligation",
      note: "tax records",
    });
    const hold = await call(
      "rights",
      "hold",
      "c1",
      "--reason",
      "other",
      "--until",
      "2027-01-05T00:00:00Z",
    );
    expect(hold.seen[0]?.body).toMatchObject({
      decision: "hold",
      reasonCode: "other",
      holdUntil: "2027-01-05T00:00:00.000Z",
    });
  });
});
