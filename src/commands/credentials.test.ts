import { describe, expect, it } from "vitest";
import { EXIT } from "../args.ts";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";

const mem = (): Secrets => {
  const m: Record<string, string> = {};
  return {
    kind: "memory",
    get: (k) => m[k],
    set: (k, v) => {
      m[k] = v;
    },
    delete: (k) => void delete m[k],
  };
};
const calls: { method: string; url: string; headers: Record<string, string>; body?: unknown }[] =
  [];
let answer: unknown = {};
const f = (async (
  url: string,
  init?: { method?: string; body?: string; headers?: Record<string, string> },
) => {
  calls.push({
    method: init?.method ?? "GET",
    url,
    headers: init?.headers ?? {},
    ...(init?.body ? { body: JSON.parse(init.body) } : {}),
  });
  return {
    ok: true,
    status: 200,
    headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
    text: async () => JSON.stringify(answer),
  };
}) as unknown as typeof fetch;
const io = { out: () => undefined, err: () => undefined };
const env = {
  BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
  CI: "1",
  BIVROTHA_PROPERTY_ID: "p1",
  BIVROTHA_API_KEY: "bvk_x",
};
const bv = (argv: string[]) =>
  run([...argv, "--json", "--token", "t"], io, { env, secrets: mem(), tty: false, fetch: f });
const ORG = "0b9f3c1e-5d2a-4a57-9a43-1c6f0e8d7b21";
const WID = "5b0c6f0e-6f0a-4d43-9d55-0d7c2b8d1f10";

describe("credential commands (CS-78, CS-79)", () => {
  it("security report-leak posts the value and where it was found", async () => {
    answer = { kind: "scim_token", action: "revoked", foundAt: "https://example.com/x" };
    const tok = `bvscim_${"a".repeat(43)}`;
    const found = ["--found-at", "https://example.com/x", "--org", ORG];
    expect(await bv(["security", "report-leak", tok, ...found])).toBe(EXIT.OK);
    expect(calls.at(-1)?.method).toBe("POST");
    expect(calls.at(-1)?.url).toContain("/api/v1/security/leak-reports");
    expect(calls.at(-1)?.body).toEqual({
      orgId: ORG,
      token: tok,
      foundAt: "https://example.com/x",
    });
  });

  it("security report-leak needs --found-at and an org, and says when nothing changed", async () => {
    const before = calls.length;
    expect(await bv(["security", "report-leak", "x", "--org", ORG])).toBe(EXIT.USAGE);
    expect(await bv(["security", "report-leak", "x", "--found-at", "u"])).toBe(EXIT.USAGE);
    expect(await bv(["security", "other"])).toBe(EXIT.USAGE);
    expect(calls.length).toBe(before);
    answer = { kind: "scim_token", action: "none", foundAt: "u" };
    expect(await bv(["security", "report-leak", "x", "--found-at", "u", "--org", ORG])).toBe(
      EXIT.NOT_FOUND,
    );
  });

  it("webhooks rotate-secret posts to the rotate route", async () => {
    answer = { id: WID, secret: `bvwhsec_${"a".repeat(43)}` };
    expect(await bv(["webhooks", "rotate-secret", WID])).toBe(EXIT.OK);
    expect(calls.at(-1)?.method).toBe("POST");
    expect(calls.at(-1)?.url).toContain(`/api/v1/webhooks/${WID}/secret/rotate`);
  });

  it("webhooks rotate posts the overlap to the overlap route", async () => {
    answer = { id: WID, secret: `bvwhsec_${"a".repeat(43)}`, previousSecretExpiresAt: null };
    expect(await bv(["webhooks", "rotate", WID, "--overlap-hours", "2"])).toBe(EXIT.OK);
    expect(calls.at(-1)?.method).toBe("POST");
    expect(calls.at(-1)?.url).toContain(`/api/v1/webhooks/${WID}/rotate`);
    expect(calls.at(-1)?.body).toEqual({ overlapHours: 2 });
    expect(await bv(["webhooks", "rotate", WID, "--overlap-hours", "200"])).toBe(EXIT.USAGE);
    expect(await bv(["webhooks", "rotate"])).toBe(EXIT.USAGE);
  });

  it("visitor-tokens revoke calls DELETE /v1/visitor-tokens on the edge with the server key", async () => {
    answer = { subject: "anon:t1", revokedAt: "2026-12-19T12:00:00Z", requestId: "r" };
    expect(await bv(["visitor-tokens", "revoke", "anon:t1"])).toBe(EXIT.OK);
    const c = calls.at(-1);
    expect(c?.method).toBe("DELETE");
    expect(c?.url).toMatch(/\/v1\/visitor-tokens\?subject=anon(:|%3A)t1$/);
    expect(c?.headers["x-bivrotha-secret"]).toBe("bvk_x");
    expect(await bv(["visitor-tokens", "revoke"])).toBe(EXIT.USAGE);
  });
});
