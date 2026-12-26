import { describe, expect, it } from "vitest";
import { EXIT } from "../args.ts";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";
import { formatPlanned } from "./promote.ts";

// OP-16: `promote --from <property> --to <property>` prints the server's plan and its digest, and a real
// run sends that digest back with the approval and the production confirmation.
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
const FROM = "0197e0a0-5a11-7c3e-9d2f-3b6a4c8e1f21";
const TO = "0197e0a0-5a11-7c3e-9d2f-3b6a4c8e1f22";
const DIGEST = "ab".repeat(32);
const plan = (applied: boolean) => ({
  changes: [{ op: "update", kind: "eventPolicy", name: `${TO}/checkout`, fields: ["rollout_pct"] }],
  planDigest: DIGEST,
  applied,
  kept: [],
});

function fakeFetch(routes: Record<string, [number, unknown]>) {
  const calls: { method: string; path: string; headers: Record<string, string>; body?: unknown }[] =
    [];
  const f = async (
    url: string,
    init?: { method?: string; body?: string; headers?: Record<string, string> },
  ) => {
    const method = init?.method ?? "GET";
    const path = new URL(url).pathname;
    calls.push({
      method,
      path,
      headers: init?.headers ?? {},
      body: init?.body ? JSON.parse(init.body) : undefined,
    });
    const [status, body] = routes[`${method} ${path}`] ?? [404, { error: "not_found" }];
    return {
      ok: status < 300,
      status,
      headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
      text: async () => JSON.stringify(body),
      json: async () => body,
    };
  };
  return { f: f as unknown as typeof fetch, calls };
}
const io = () => {
  const o: string[] = [];
  const e: string[] = [];
  return { o, e, io: { out: (s: string) => void o.push(s), err: (s: string) => void e.push(s) } };
};
const deps = {
  env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
  secrets: mem(),
  tty: false,
};
const bv = (argv: string[], f: typeof fetch, out = io()) =>
  run([...argv, "--token", "t", "--org", "o1"], out.io, { ...deps, fetch: f });
const PATH = `/api/v1/properties/${FROM}/promote`;

describe("promote --from --to (OP-16)", () => {
  it("--dry-run prints the server's plan with its digest and writes nothing", async () => {
    const { f, calls } = fakeFetch({ [`POST ${PATH}`]: [200, plan(false)] });
    const out = io();
    expect(await bv(["promote", "--from", FROM, "--to", TO, "--dry-run"], f, out)).toBe(EXIT.OK);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body).toEqual({ to: TO, dryRun: true });
    const text = out.o.join("");
    expect(text).toContain(`~ eventPolicy/${TO}/checkout (update): rollout_pct`);
    expect(text).toContain(`planDigest ${DIGEST}`);
  });

  it("--only narrows the sections, and refuses an unknown one", async () => {
    const { f, calls } = fakeFetch({ [`POST ${PATH}`]: [200, plan(false)] });
    await bv(
      ["promote", "--from", FROM, "--to", TO, "--only", "consent,sdkConfig", "--dry-run"],
      f,
    );
    expect(calls[0]?.body).toEqual({ to: TO, only: ["consent", "sdkConfig"], dryRun: true });
    expect(await bv(["promote", "--from", FROM, "--to", TO, "--only", "keys"], f)).toBe(EXIT.USAGE);
  });

  it("--yes writes the plan that was shown, with the production confirmation", async () => {
    const { f, calls } = fakeFetch({
      [`POST ${PATH}`]: [200, plan(false)],
      "GET /api/v1/config/policy": [200, { requireApproval: false, sensitiveKinds: [] }],
    });
    expect(
      await bv(["promote", "--from", FROM, "--to", TO, "--yes", "--confirm-env", "prod"], f),
    ).toBe(EXIT.OK);
    const posts = calls.filter((c) => c.method === "POST");
    expect(posts).toHaveLength(2);
    expect(posts[1]?.body).toEqual({ to: TO, dryRun: false, planDigest: DIGEST });
    expect(posts[1]?.headers["x-confirm-environment"]).toBe("prod");
  });

  it("a sensitive change without an approved approval exits 7 and writes nothing", async () => {
    const sensitive = {
      ...plan(false),
      changes: [{ op: "update", kind: "consent", name: TO, fields: ["regions"] }],
    };
    const { f, calls } = fakeFetch({
      [`POST ${PATH}`]: [200, sensitive],
      "GET /api/v1/config/policy": [200, { requireApproval: true, sensitiveKinds: ["consent"] }],
      "GET /api/v1/config/approvals": [200, []],
    });
    const out = io();
    expect(await bv(["promote", "--from", FROM, "--to", TO, "--yes"], f, out)).toBe(EXIT.APPROVAL);
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
    expect(out.e.join("")).toContain("--request-approval");
  });

  it("an empty plan says so and exits 0", async () => {
    const { f } = fakeFetch({ [`POST ${PATH}`]: [200, { ...plan(false), changes: [] }] });
    const out = io();
    expect(await bv(["promote", "--from", FROM, "--to", TO, "--yes"], f, out)).toBe(EXIT.OK);
    expect(out.o.join("")).toContain("No changes");
  });

  it("formatPlanned counts creates and updates", () => {
    const p = {
      ...plan(false),
      changes: [
        { op: "create" as const, kind: "eventPolicy", name: "a", fields: [] },
        { op: "update" as const, kind: "eventPolicy", name: "b", fields: ["enabled"] },
      ],
    };
    expect(formatPlanned(p, "a", "b")).toContain("1 to create, 1 to update");
  });
});
