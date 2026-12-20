import { writeFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { run } from "../cli.ts";
import { approvalDetail, emergencyFrom, expiresInHours, notifiedLine } from "./approval-op-p38.ts";
import { type Api, call, decideApproval, findApproval, requestApproval } from "./client.ts";

/** OP-29: `approval request --expires-in`, `approval review`, `apply --emergency --reason`. */

interface Call {
  method: string;
  path: string;
  body?: Record<string, unknown>;
  headers: Record<string, string>;
}

const fake = (o: { policy?: unknown; approvals?: unknown[] } = {}) => {
  const calls: Call[] = [];
  const http = async (
    url: string,
    init?: { method?: string; body?: string; headers?: Record<string, string> },
  ) => {
    const [path = "", query = ""] = (url.split("/api/v1/")[1] ?? "").split("?");
    const method = init?.method ?? "GET";
    const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    calls.push({ method, path, ...(body ? { body } : {}), headers: init?.headers ?? {} });
    const ok = (j: unknown) => ({ ok: true, status: 200, json: async () => j });
    if (path === "config/policy")
      return ok(o.policy ?? { requireApproval: true, sensitiveKinds: ["sources"] });
    if (path === "config/state") return ok(method === "GET" ? [] : { recorded: 1 });
    if (path === "config/approvals" && method === "GET") {
      const status = new URLSearchParams(query).get("status");
      const all = (o.approvals ?? []) as { status: string }[];
      return ok(status ? all.filter((a) => a.status === status) : all);
    }
    if (path === "config/approvals")
      return ok({
        id: "a1",
        status: "pending",
        planDigest: "d",
        expiresAt: "2026-12-20T00:00:00Z",
      });
    if (path.startsWith("config/approvals/"))
      return ok({ id: "a1", status: "approved", planDigest: "d" });
    return ok([]);
  };
  return { http, calls };
};

const sink = () => {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: { out: (s: string) => void out.push(s), err: (s: string) => void err.push(s) },
  };
};

afterEach(() => vi.unstubAllGlobals());

describe("expiresInHours", () => {
  it("reads hours, days and a bare number of hours", () => {
    expect(expiresInHours("48h")).toBe(48);
    expect(expiresInHours("3d")).toBe(72);
    expect(expiresInHours("12")).toBe(12);
    expect(expiresInHours("30d")).toBe(720);
  });
  it("refuses what the API would", () => {
    for (const bad of ["0h", "31d", "721", "1.5h", "soon", "-2h", ""])
      expect(() => expiresInHours(bad), bad).toThrow(/--expires-in/);
  });
});

describe("emergencyFrom", () => {
  it("needs a reason and only with --emergency", () => {
    expect(emergencyFrom(["--yes"], undefined)).toBeUndefined();
    expect(emergencyFrom(["--emergency"], " outage ")).toEqual({ reason: "outage" });
    expect(() => emergencyFrom(["--emergency"], undefined)).toThrow(/--reason/);
    expect(() => emergencyFrom(["--emergency"], "  ")).toThrow(/--reason/);
    expect(() => emergencyFrom([], "why")).toThrow(/--emergency/);
    expect(() => emergencyFrom(["--emergency"], "x".repeat(501))).toThrow(/500/);
    expect(() => emergencyFrom(["--emergency"], "caf\u00e9")).toThrow(/ASCII/);
  });
});

describe("terminal lines", () => {
  it("says approvals so far, the expiry and the review date", () => {
    expect(
      approvalDetail({
        id: "a1",
        status: "pending",
        planDigest: "d",
        requiredApprovals: 2,
        approvals: 1,
        expiresAt: "2026-12-20T00:00:00Z",
      }),
    ).toBe("Approval pending: a1, 1 of 2 approvals, expires 2026-12-20T00:00:00Z");
    expect(
      approvalDetail({
        id: "a2",
        status: "applied",
        planDigest: "d",
        emergency: true,
        reviewDueAt: "2026-12-20T00:00:00Z",
      }),
    ).toBe("Approval applied: a2, emergency, review due 2026-12-20T00:00:00Z");
    expect(
      notifiedLine({
        id: "a",
        status: "pending",
        planDigest: "d",
        notified: { emails: 2, webhooks: 1 },
      }),
    ).toBe("2 emailed, 1 webhook queued");
  });
});

describe("client", () => {
  const api = (f: ReturnType<typeof fake>, more: Partial<Api> = {}): Api => ({
    base: "http://x",
    org: "o1",
    http: f.http,
    ...more,
  });

  it("sends expiresInHours only when given", async () => {
    const f = fake();
    await requestApproval(api(f), "d".repeat(64), [
      { op: "update", kind: "destinations", name: "x" },
    ]);
    await requestApproval(
      api(f),
      "d".repeat(64),
      [{ op: "update", kind: "destinations", name: "x" }],
      "",
      48,
    );
    expect(f.calls[0]?.body).not.toHaveProperty("expiresInHours");
    expect(f.calls[1]?.body?.expiresInHours).toBe(48);
  });

  it("decides with review", async () => {
    const f = fake();
    await decideApproval(api(f), "a1", "review", "seen");
    expect(f.calls[0]).toMatchObject({
      method: "POST",
      path: "config/approvals/a1",
      body: { decision: "review", comment: "seen" },
    });
  });

  it("carries the emergency headers on writes, not reads", async () => {
    const f = fake();
    const a = api(f, { emergency: { reason: "outage" } });
    await call(a, "GET", "config/state");
    await call(a, "PUT", "config/state", {});
    expect(f.calls[0]?.headers["x-config-emergency"]).toBeUndefined();
    expect(f.calls[1]?.headers["x-config-emergency"]).toBe("true");
    expect(f.calls[1]?.headers["x-config-reason"]).toBe("outage");
  });

  it("finds an expired request only when no open one covers the plan", async () => {
    const expired = { id: "e1", status: "expired", planDigest: "d".repeat(64), summary: [] };
    expect((await findApproval(api(fake({ approvals: [expired] })), "d".repeat(64)))?.status).toBe(
      "expired",
    );
    const open = { id: "p1", status: "pending", planDigest: "d".repeat(64), summary: [] };
    expect(
      (await findApproval(api(fake({ approvals: [expired, open] })), "d".repeat(64)))?.id,
    ).toBe("p1");
  });
});

describe("commands", () => {
  const cfg = "/tmp/__op_p38_cli_test.yaml";
  const base = ["--api", "http://x", "--org", "o1"];

  it("approval request --expires-in 48h asks for 48 hours", async () => {
    const f = fake();
    vi.stubGlobal("fetch", f.http);
    const s = sink();
    const code = await run(
      [
        "approval",
        "request",
        "--kind",
        "destinations",
        "--name",
        "x",
        "--expires-in",
        "48h",
        ...base,
      ],
      s.io,
    );
    expect(code).toBe(0);
    const post = f.calls.find((c) => c.method === "POST" && c.path === "config/approvals");
    expect(post?.body?.expiresInHours).toBe(48);
    expect(s.out.join("")).toContain("Approval pending: a1");
  });

  it("approval request refuses a bad --expires-in before any call", async () => {
    const f = fake();
    vi.stubGlobal("fetch", f.http);
    const s = sink();
    const code = await run(
      [
        "approval",
        "request",
        "--kind",
        "destinations",
        "--name",
        "x",
        "--expires-in",
        "9000h",
        ...base,
      ],
      s.io,
    );
    expect(code).not.toBe(0);
    expect(f.calls).toEqual([]);
  });

  it("approval review <id> posts the review decision", async () => {
    const f = fake();
    vi.stubGlobal("fetch", f.http);
    const code = await run(["approval", "review", "a1", "--comment", "seen", ...base], sink().io);
    expect(code).toBe(0);
    expect(f.calls[0]?.body).toEqual({ decision: "review", comment: "seen" });
  });

  it("apply --emergency --reason sends the headers instead of stopping for an approval", async () => {
    writeFileSync(cfg, "sources:\n  - name: s1\n");
    const f = fake();
    vi.stubGlobal("fetch", f.http);
    const s = sink();
    const code = await run(
      ["apply", cfg, "--yes", "--emergency", "--reason", "outage", ...base],
      s.io,
    );
    expect(code).not.toBe(7);
    const put = f.calls.find((c) => c.method === "PUT" && c.path === "config/state");
    expect(put?.headers["x-config-emergency"]).toBe("true");
    expect(put?.headers["x-config-reason"]).toBe("outage");
  });

  it("apply --emergency without --reason fails", async () => {
    writeFileSync(cfg, "sources:\n  - name: s1\n");
    const f = fake();
    vi.stubGlobal("fetch", f.http);
    const s = sink();
    const code = await run(["apply", cfg, "--yes", "--emergency", ...base], s.io);
    expect(code).not.toBe(0);
    expect(f.calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  it("apply without --emergency still stops at a sensitive change (exit 7)", async () => {
    writeFileSync(cfg, "sources:\n  - name: s1\n");
    const f = fake();
    vi.stubGlobal("fetch", f.http);
    const code = await run(["apply", cfg, "--yes", ...base], sink().io);
    expect(code).toBe(7);
  });
});
