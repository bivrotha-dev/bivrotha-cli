import { writeFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { run } from "../cli.ts";
import { type Api, ApplyError, applyChanges, inApplyOrder } from "./client.ts";
import { APPLY_ORDER, adapter, adapters, KINDS } from "./kinds.ts";
import { type Change, resourceDigest } from "./plan.ts";

/** DX-68 (drift marks, non-terminal default), DX-69 (order, partial failure, resume, atomic), DX-Q6. */

interface Call {
  method: string;
  path: string;
  query: string;
  body?: Record<string, unknown>;
  headers: Record<string, string>;
}

interface Opts {
  /** the nth POST to sources answers 422 invalid_request */
  failPost?: number;
  /** PUT consent/member-policy answers 422 (a kind named by its label, not by `name`) */
  failMemberPolicy?: boolean;
  state?: { kind: string; name: string; digest: string }[];
  live?: Record<string, unknown>[];
  policy?: { requireApproval: boolean; sensitiveKinds: string[] };
  /** the approval of the whole plan: its planDigest is set by the first lookup by digest */
  approval?: { id: string; status: string; planDigest: string; summary: unknown[] };
  drift?: unknown[];
  batch?: unknown;
}

function fake(o: Opts = {}) {
  const calls: Call[] = [];
  const rows = [...(o.live ?? [])];
  let posts = 0;
  const http = async (
    url: string,
    init?: { method?: string; body?: string; headers?: Record<string, string> },
  ) => {
    const [path = "", query = ""] = (url.split("/api/v1/")[1] ?? "").split("?");
    const method = init?.method ?? "GET";
    const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    calls.push({ method, path, query, ...(body ? { body } : {}), headers: init?.headers ?? {} });
    const ok = (j: unknown) => ({ ok: true, status: 200, json: async () => j });
    const fail = (status: number, error: string) => ({
      ok: false,
      status,
      json: async () => ({ error }),
    });
    if (path === "sources" && method === "POST") {
      posts++;
      if (posts === o.failPost) return fail(422, "invalid_request");
      rows.push({ id: `id${rows.length}`, ...body });
      return ok({});
    }
    if (path === "consent/member-policy" && method === "PUT" && o.failMemberPolicy)
      return fail(422, "invalid_request");
    if (path.startsWith("sources/") && method === "PUT") return ok({});
    if (path === "sources") return ok(rows);
    if (path === "config/state") return ok(method === "GET" ? (o.state ?? []) : { recorded: 1 });
    if (path === "config/policy")
      return ok(o.policy ?? { requireApproval: false, sensitiveKinds: [] });
    if (path === "config/approvals") {
      const a = o.approval;
      if (!a) return ok([]);
      const q = new URLSearchParams(query);
      const digest = q.get("digest");
      if (digest) {
        if (!a.planDigest) a.planDigest = digest;
        return ok(a.planDigest === digest ? [a] : []);
      }
      return ok(q.get("status") === a.status ? [a] : []);
    }
    if (path === "config/drift") return ok({ items: o.drift ?? [], nextCursor: null });
    if (path === "batch")
      return ok(o.batch ?? { ok: true, atomic: true, committed: true, results: [] });
    return ok([]);
  };
  return { http, calls };
}

const cfg = "/tmp/__f_p34_apply_test.yaml";
const five = `sources:\n${[1, 2, 3, 4, 5].map((n) => `  - name: s${n}\n`).join("")}`;
const args = (...more: string[]) => ["apply", cfg, "--api", "http://x", "--org", "o1", ...more];
const sink = (confirm?: boolean) => {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: {
      out: (s: string) => void out.push(s),
      err: (s: string) => void err.push(s),
      ...(confirm === undefined ? {} : { confirm: async () => confirm }),
    },
  };
};
const stub = (o: Opts = {}) => {
  const f = fake(o);
  vi.stubGlobal("fetch", f.http);
  return f;
};
const puts = (calls: Call[]) =>
  calls.filter((c) => c.method === "PUT" && c.path === "config/state");
const posts = (calls: Call[]) => calls.filter((c) => c.method === "POST" && c.path === "sources");

afterEach(() => vi.unstubAllGlobals());

describe("apply order (DX-69)", () => {
  it("APPLY_ORDER is a permutation of the kinds and every `after` comes earlier", () => {
    expect([...APPLY_ORDER].sort()).toEqual([...KINDS].sort());
    for (const k of KINDS)
      for (const dep of adapter(k).after ?? []) {
        expect(KINDS, `${k} runs after ${dep}`).toContain(dep);
        expect(
          APPLY_ORDER.indexOf(dep as (typeof KINDS)[number]),
          `${dep} before ${k}`,
        ).toBeLessThan(APPLY_ORDER.indexOf(k));
      }
    expect(adapters.warehouseExports.after).toContain("warehouseConnections");
  });

  it("creates and updates go in APPLY_ORDER, then deletes in the reverse order", () => {
    const c = (op: Change["op"], kind: Change["kind"], name: string): Change => ({
      op,
      kind,
      name,
    });
    const out = inApplyOrder([
      c("delete", "sources", "old-s"),
      c("create", "audiences", "a"),
      c("delete", "destinations", "old-d"),
      c("update", "sources", "s"),
      c("create", "audiences", "b"),
      c("create", "properties", "p"),
    ]).map((x) => `${x.op} ${x.kind}/${x.name}`);
    expect(out).toEqual([
      "create properties/p",
      "update sources/s",
      "create audiences/a",
      "create audiences/b",
      "delete destinations/old-d",
      "delete sources/old-s",
    ]);
  });

  it("every write carries x-config-apply: the plan digest, else `cli`", async () => {
    const f = fake();
    const api = (extra: Partial<Api> = {}): Api => ({
      base: "http://x",
      org: "o1",
      http: f.http,
      ...extra,
    });
    const ch: Change[] = [{ op: "create", kind: "sources", name: "s1", desired: { name: "s1" } }];
    await applyChanges(api(), ch);
    await applyChanges(api({ applyDigest: "d1" }), ch);
    expect(posts(f.calls).map((c) => c.headers["x-config-apply"])).toEqual(["cli", "d1"]);
  });

  it("stops at the first failure with an ApplyError that says what was applied", async () => {
    const f = fake({ failPost: 3 });
    const ch: Change[] = [1, 2, 3, 4, 5].map((n) => ({
      op: "create",
      kind: "sources",
      name: `s${n}`,
      desired: { name: `s${n}` },
    }));
    const e = await applyChanges({ base: "http://x", org: "o1", http: f.http }, ch).then(
      () => null,
      (x: unknown) => x,
    );
    expect(e).toBeInstanceOf(ApplyError);
    const err = e as ApplyError;
    expect(err.done.map((c) => c.name)).toEqual(["s1", "s2"]);
    expect(err.failed.name).toBe("s3");
    expect(err.pending.map((c) => c.name)).toEqual(["s4", "s5"]);
    expect(err.message).toMatch(/HTTP 422 invalid_request/);
    expect(posts(f.calls)).toHaveLength(3);
  });
});

describe("a failed apply (DX-69, DX-Q6)", () => {
  it("records the two that succeeded with one partial state PUT, reports and exits 1", async () => {
    writeFileSync(cfg, five);
    const f = stub({ failPost: 3 });
    const { io, err } = sink();
    expect(await run(args("--yes"), io)).toBe(1);
    const text = err.join("");
    expect(text).toMatch(
      /applied 2 of 5; failed at sources\/s3 \(POST sources: HTTP 422 invalid_request\); not attempted: 2/,
    );
    expect(text).toMatch(/applied:\n {2}\+ sources\/s1\n {2}\+ sources\/s2\n/);
    expect(text).toMatch(/not attempted:\n {2}\+ sources\/s4\n {2}\+ sources\/s5\n/);
    expect(text).toMatch(new RegExp(`Resume: bivrotha apply ${cfg} --resume [0-9a-f]{64}\\n`));
    const [put, ...more] = puts(f.calls);
    expect(more).toHaveLength(0);
    expect(put?.body).toMatchObject({ partial: true, locked: true });
    expect((put?.body?.resources as { name: string }[])?.map((r) => r.name)).toEqual(["s1", "s2"]);
    expect((put?.body?.changes as { name: string }[])?.map((r) => r.name)).toEqual(["s1", "s2"]);
  });

  it("leaves a failed item of a label-named kind out of the partial state PUT", async () => {
    writeFileSync(cfg, "sources:\n  - name: s1\nmemberPolicy:\n  allowedPurposes: [analytics]\n");
    const f = stub({ failMemberPolicy: true });
    const { io } = sink();
    expect(await run(args("--yes"), io)).toBe(1);
    const [put] = puts(f.calls);
    expect((put?.body?.resources as { kind: string }[])?.map((r) => r.kind)).toEqual(["sources"]);
  });

  it("--json prints applied, failed {kind, name, status, code}, pending and resume.digest", async () => {
    writeFileSync(cfg, five);
    stub({ failPost: 3 });
    const { io, out } = sink();
    expect(await run(args("--yes", "--json"), io)).toBe(1);
    // the plan document is printed first (as before), the failure report is the last document
    const j = JSON.parse(out.at(-1) ?? "") as Record<string, unknown>;
    expect(j).toMatchObject({
      applied: [
        { kind: "sources", name: "s1" },
        { kind: "sources", name: "s2" },
      ],
      failed: { kind: "sources", name: "s3", status: 422, code: "invalid_request" },
      pending: [{ name: "s4" }, { name: "s5" }],
    });
    expect((j.resume as { digest: string }).digest).toMatch(/^[0-9a-f]{64}$/);
  });

  it("still exits 1, and says so, when the state PUT fails too", async () => {
    writeFileSync(cfg, five);
    const f = stub({ failPost: 1 });
    const http = f.http;
    vi.stubGlobal("fetch", async (u: string, i?: { method?: string }) =>
      u.includes("config/state") && i?.method === "PUT"
        ? { ok: false, status: 500, json: async () => ({}) }
        : http(u, i),
    );
    const { io, err } = sink();
    expect(await run(args("--yes"), io)).toBe(1);
    expect(err.join("")).toMatch(/state not recorded: PUT config\/state: HTTP 500/);
  });

  it("--resume applies the rest, records the whole plan under the original digest, exit 0", async () => {
    writeFileSync(cfg, five);
    const first = stub({ failPost: 3 });
    const a = sink();
    expect(await run(args("--yes"), a.io)).toBe(1);
    const digest = /--resume ([0-9a-f]{64})/.exec(a.err.join(""))?.[1] as string;
    // the same fake API, the rows it now holds, and no failure this time
    const second = stub({
      live: [
        { id: "i1", name: "s1" },
        { id: "i2", name: "s2" },
      ],
    });
    const b = sink();
    expect(await run(args("--yes", "--resume", digest), b.io)).toBe(0);
    expect(posts(second.calls).map((c) => c.body?.name)).toEqual(["s3", "s4", "s5"]);
    const [put] = puts(second.calls);
    expect(put?.body?.partial).toBeUndefined();
    expect(put?.body?.planDigest).toBe(digest);
    expect((put?.body?.resources as unknown[])?.length).toBe(5);
    expect(puts(first.calls)).toHaveLength(1);
  });

  it("--resume refuses a change the original plan did not hold (it needs a saved plan or an approval)", async () => {
    writeFileSync(cfg, five);
    const digest = "a".repeat(64);
    const approval = {
      id: "a1",
      status: "approved",
      planDigest: digest,
      summary: [{ op: "create", kind: "sources", name: "s3", fields: [] }],
    };
    stub({ approval, policy: { requireApproval: false, sensitiveKinds: [] } });
    const a = sink();
    expect(await run(args("--yes", "--resume", digest), a.io)).toBe(1);
    expect(a.err.join("")).toMatch(
      /--resume: create sources\/s1, .* not part of plan aaaaaaaaaaaa/,
    );
    const b = sink();
    expect(await run(args("--yes", "--resume", "xyz"), b.io)).toBe(1);
    expect(b.err.join("")).toMatch(/--resume: expected/);
  });

  it("under an approval policy the rest applies under the approval of the whole plan", async () => {
    writeFileSync(cfg, five);
    const summary = [1, 2, 3, 4, 5].map((n) => ({
      op: "create",
      kind: "sources",
      name: `s${n}`,
      fields: [],
    }));
    const approval = { id: "a1", status: "approved", planDigest: "", summary };
    const policy = { requireApproval: true, sensitiveKinds: ["sources"] };
    const first = stub({ failPost: 3, approval, policy });
    expect(await run(args("--yes"), sink().io)).toBe(1);
    expect(puts(first.calls)[0]?.body).toMatchObject({ approvalId: "a1", partial: true });
    // the rest has another digest: the approval is found by the changes it lists
    const second = stub({
      approval,
      policy,
      live: [
        { id: "i1", name: "s1" },
        { id: "i2", name: "s2" },
      ],
    });
    expect(await run(args("--yes"), sink().io)).toBe(0);
    expect(posts(second.calls).map((c) => c.headers["x-config-approval"])).toEqual([
      "a1",
      "a1",
      "a1",
    ]);
    expect(puts(second.calls)[0]?.body).toMatchObject({ approvalId: "a1" });
  });
});

describe("drift (DX-68)", () => {
  const live = [{ id: "i1", name: "web", tags: ["dashboard"] }];
  const state = [
    {
      kind: "sources",
      name: "web",
      digest: resourceDigest("sources", ["tags"], { tags: ["old"] }),
    },
  ];
  const write = () => writeFileSync(cfg, "sources:\n  - name: web\n    tags: [new]\n");

  it("without a terminal an apply fails on a resource edited outside config and names it", async () => {
    write();
    const f = stub({ live, state });
    const { io, err } = sink();
    expect(await run(args("--yes"), io)).toBe(1);
    expect(err.join("")).toMatch(/1 resource\(s\) edited outside config: sources\/web/);
    expect(err.join("")).toMatch(/--on-drift overwrite.*--on-drift adopt/);
    expect(f.calls.some((c) => c.method === "PUT" && c.path.startsWith("sources/"))).toBe(false);
  });

  it("--on-drift overwrite applies it, and a terminal defaults to overwrite", async () => {
    write();
    const a = stub({ live, state });
    expect(await run(args("--yes", "--on-drift", "overwrite"), sink().io)).toBe(0);
    expect(a.calls.some((c) => c.method === "PUT" && c.path === "sources/i1")).toBe(true);
    const b = stub({ live, state });
    expect(await run(args("--yes"), sink(true).io)).toBe(0);
    expect(b.calls.some((c) => c.method === "PUT" && c.path === "sources/i1")).toBe(true);
  });

  it("plan keeps overwrite as its default: it writes nothing", async () => {
    write();
    stub({ live, state });
    expect(await run(["plan", cfg, "--api", "http://x", "--org", "o1"], sink().io)).toBe(0);
  });

  it("`drift` prints what the server marked; --exit-code exits 2 when there is any", async () => {
    const item = {
      kind: "audiences",
      name: "vip",
      source: "bivrotha.yaml",
      editedAt: "2026-12-19T10:00:00.000Z",
      editedBy: "u1",
      editedVia: "token",
    };
    const f = stub({ drift: [item] });
    const a = sink();
    expect(await run(["drift", "--api", "http://x", "--org", "o1", "--exit-code"], a.io)).toBe(2);
    expect(a.out.join("")).toMatch(
      /audiences\/vip {2}edited outside config by u1 \(token\) at 2026-12-19/,
    );
    expect(f.calls[0]?.path).toBe("config/drift");
    const j = sink();
    expect(await run(["drift", "--api", "http://x", "--org", "o1", "--json"], j.io)).toBe(0);
    expect(JSON.parse(j.out.join(""))).toMatchObject({
      drifted: [{ kind: "audiences", name: "vip" }],
    });
    stub({ drift: [] });
    const none = sink();
    expect(await run(["drift", "--api", "http://x", "--org", "o1", "--exit-code"], none.io)).toBe(
      0,
    );
    expect(none.out.join("")).toMatch(/No resource was edited outside config/);
  });

  it("`drift <file>` adds the resources whose live value no longer matches the last apply", async () => {
    write();
    stub({ live, state, drift: [] });
    const { io, out } = sink();
    expect(await run(["drift", cfg, "--api", "http://x", "--org", "o1", "--exit-code"], io)).toBe(
      2,
    );
    expect(out.join("")).toMatch(/sources\/web/);
  });
});

describe("apply --atomic (DX-69)", () => {
  it("stops before any write naming the kinds that cannot take part", async () => {
    writeFileSync(cfg, "sources:\n  - name: s1\njourneys:\n  - name: j1\n");
    const f = stub();
    const { io, err } = sink();
    expect(await run(args("--yes", "--atomic"), io)).toBe(1);
    expect(err.join("")).toMatch(/--atomic: cannot include journeys/);
    expect(f.calls.filter((c) => c.method !== "GET")).toHaveLength(0);
  });

  it("sends every change as one atomic POST /batch with the apply header", async () => {
    writeFileSync(cfg, "sources:\n  - name: s1\n  - name: s2\n");
    const f = stub();
    expect(await run(args("--yes", "--atomic"), sink().io)).toBe(0);
    const batch = f.calls.filter((c) => c.path === "batch");
    expect(batch).toHaveLength(1);
    expect(batch[0]?.body).toEqual({
      atomic: true,
      requests: [
        { id: "0", method: "POST", path: "/sources?org=o1&orgId=o1", body: { name: "s1" } },
        { id: "1", method: "POST", path: "/sources?org=o1&orgId=o1", body: { name: "s2" } },
      ],
    });
    expect(batch[0]?.headers["x-config-apply"]).toBeTruthy();
    expect(posts(f.calls)).toHaveLength(0);
  });

  it("exits 1 when the API does not answer with `atomic`, and names the failed change when it rolls back", async () => {
    writeFileSync(cfg, "sources:\n  - name: s1\n");
    stub({ batch: { ok: true, results: [] } });
    const a = sink();
    expect(await run(args("--yes", "--atomic"), a.io)).toBe(1);
    expect(a.err.join("")).toMatch(/the API does not support atomic batches/);
    stub({
      batch: {
        ok: false,
        atomic: true,
        committed: false,
        results: [{ id: "0", status: 422, body: { error: "invalid_request" } }],
      },
    });
    const b = sink();
    expect(await run(args("--yes", "--atomic"), b.io)).toBe(1);
    expect(b.err.join("")).toMatch(/sources\/s1: HTTP 422 invalid_request; nothing was applied/);
  });
});
