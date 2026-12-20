import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
const calls: { method: string; url: string; body?: unknown }[] = [];
let statuses: string[] = [];
const answer = (url: string, method: string) => {
  if (url.includes("/results")) return '{"subject":"a1"}\n{"subject":"a2"}\n';
  if (method === "POST") return JSON.stringify({ id: "r1", status: "queued", total: 2 });
  const status = statuses.shift() ?? "done";
  return JSON.stringify({
    id: "r1",
    status,
    total: 2,
    done: 2,
    skipped: 0,
    error: status === "failed" ? "boom" : null,
    resultUrl:
      status === "done" ? "https://app/api/v1/recommend/bulk/r1/results?org=o1&exp=1&sig=s" : null,
  });
};
const f = (async (url: string, init?: { method?: string; body?: string }) => {
  const method = init?.method ?? "GET";
  calls.push({ method, url: String(url), ...(init?.body ? { body: JSON.parse(init.body) } : {}) });
  const json = !String(url).includes("/results");
  return {
    ok: true,
    status: 200,
    headers: { get: (k: string) => (k === "content-type" && json ? "application/json" : null) },
    text: async () => answer(String(url), method),
  };
}) as unknown as typeof fetch;
const out: string[] = [];
const io = { out: (s: string) => void out.push(s), err: () => undefined };
const env = { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" };
const bv = (argv: string[]) =>
  run([...argv, "--token", "t", "--org", "o1"], io, { env, secrets: mem(), tty: false, fetch: f });
const subjects = (text: string) => {
  const p = join(mkdtempSync(join(tmpdir(), "bv-bulk-")), "subjects.txt");
  writeFileSync(p, text);
  return p;
};

describe("recommend bulk (RC-49)", () => {
  it("creates a run from a subjects file with the flags laid into the request", async () => {
    calls.length = 0;
    const p = subjects("acct-1\n\n acct-2 \n");
    expect(
      await bv([
        "recommend",
        "bulk",
        "create",
        "--slot",
        "digest",
        "--limit",
        "5",
        "--purpose",
        "marketing",
        "--subjects",
        p,
        "--skip-non-personal",
        "--key",
        "k1",
        "--json",
      ]),
    ).toBe(EXIT.OK);
    const c = calls.at(-1);
    expect(c?.method).toBe("POST");
    expect(new URL(String(c?.url)).pathname).toBe("/api/v1/recommend/bulk");
    expect(c?.body).toEqual({
      request: { slot: "digest", limit: 5, purpose: "marketing" },
      subjects: ["acct-1", "acct-2"],
      skipNonPersonal: true,
      idempotencyKey: "k1",
    });
  });

  it("sends an audience and a destination instead of subjects", async () => {
    calls.length = 0;
    await bv([
      "recommend",
      "bulk",
      "create",
      "--slot",
      "digest",
      "--audience",
      "a-1",
      "--destination",
      "c-1",
      "--prefix",
      "out",
      "--json",
    ]);
    expect(calls.at(-1)?.body).toEqual({
      request: { slot: "digest" },
      audienceId: "a-1",
      destination: { connectionId: "c-1", prefix: "out" },
    });
  });

  it("needs exactly one of --audience and --subjects", async () => {
    calls.length = 0;
    expect(await bv(["recommend", "bulk", "create", "--slot", "digest"])).toBe(EXIT.USAGE);
    expect(
      await bv([
        "recommend",
        "bulk",
        "create",
        "--slot",
        "d",
        "--audience",
        "a",
        "--subjects",
        subjects("x"),
      ]),
    ).toBe(EXIT.USAGE);
    expect(calls).toHaveLength(0);
  });

  it("--wait polls until done and exits 1 when the run failed", async () => {
    statuses = ["queued", "running", "done"];
    out.length = 0;
    expect(
      await bv([
        "recommend",
        "bulk",
        "create",
        "--slot",
        "d",
        "--audience",
        "a",
        "--wait",
        "--interval",
        "0",
      ]),
    ).toBe(EXIT.OK);
    expect(out.join("")).toContain("2 rows, 0 skipped of 2");
    statuses = ["running", "failed"];
    expect(
      await bv([
        "recommend",
        "bulk",
        "create",
        "--slot",
        "d",
        "--audience",
        "a",
        "--wait",
        "--interval",
        "0",
      ]),
    ).toBe(EXIT.ERROR);
  });

  it("download prints the NDJSON of the result link and sends no token to it", async () => {
    calls.length = 0;
    out.length = 0;
    statuses = ["done"];
    expect(await bv(["recommend", "bulk", "download", "r1"])).toBe(EXIT.OK);
    expect(out.join("")).toBe('{"subject":"a1"}\n{"subject":"a2"}\n');
    expect(calls.at(-1)?.url).toContain("/results?org=o1&exp=1&sig=s");
  });

  it("status, list and cancel use the run routes", async () => {
    calls.length = 0;
    statuses = ["running"];
    await bv(["recommend", "bulk", "status", "r1", "--json"]);
    await bv(["recommend", "bulk", "list", "--json"]);
    await bv(["recommend", "bulk", "cancel", "r1", "--json"]);
    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      "GET /api/v1/recommend/bulk/r1",
      "GET /api/v1/recommend/bulk",
      "DELETE /api/v1/recommend/bulk/r1",
    ]);
  });
});
