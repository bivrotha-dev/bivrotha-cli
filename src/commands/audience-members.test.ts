import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXIT } from "../args.ts";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";

const secrets: Secrets = {
  kind: "memory",
  get: () => undefined,
  set: () => undefined,
  delete: () => undefined,
};

function cli(answers: unknown[]) {
  const calls: { url: string; method: string; body?: unknown; type?: string | undefined }[] = [];
  const f = async (
    url: string,
    init?: { method?: string; body?: unknown; headers?: Record<string, string> },
  ) => {
    calls.push({
      url,
      method: init?.method ?? "GET",
      body: init?.body,
      type: init?.headers?.["content-type"],
    });
    const a = answers.shift();
    return {
      ok: true,
      status: 200,
      headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
      text: async () => JSON.stringify(a),
    };
  };
  const out: string[] = [];
  const io = { out: (s: string) => void out.push(s), err: () => undefined };
  const bv = (argv: string[]) =>
    run(argv, io, {
      env: {
        BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
        CI: "1",
        BIVROTHA_TOKEN: "t",
        BIVROTHA_ORG: "o1",
      },
      secrets,
      tty: false,
      fetch: f as unknown as typeof fetch,
    });
  return { bv, calls, out };
}

describe("audience members add and remove (AJ-26)", () => {
  it("adds subjects with an expiry through POST /audiences/{id}/members", async () => {
    const c = cli([
      { added: 2, removed: 0, unchanged: 0, updated: 0, unresolved: [], expiring: 2 },
    ]);
    const code = await c.bv([
      "audience",
      "members",
      "add",
      "a1",
      "u1",
      "ann@example.com",
      "--expires-at=2030-01-01T00:00:00Z",
      "-o",
      "json",
    ]);
    expect(code).toBe(EXIT.OK);
    expect(c.calls[0]?.method).toBe("POST");
    expect(new URL(c.calls[0]?.url ?? "").pathname).toBe("/api/v1/audiences/a1/members");
    expect(JSON.parse(String(c.calls[0]?.body))).toEqual({
      add: ["u1", "ann@example.com"],
      expiresAt: "2030-01-01T00:00:00Z",
    });
  });

  it("removes subjects", async () => {
    const c = cli([{ added: 0, removed: 1, unchanged: 0 }]);
    await c.bv(["audience", "members", "remove", "a1", "u1", "-o", "json"]);
    expect(JSON.parse(String(c.calls[0]?.body))).toEqual({ remove: ["u1"] });
  });

  it("sends a file as text/csv to the import route and follows the job with --wait", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bv-aud-"));
    const file = join(dir, "list.csv");
    writeFileSync(file, "email\nann@example.com\n");
    const c = cli([
      { importId: "j1", status: "queued", total: 1, invalid: 0 },
      { importId: "j1", status: "succeeded", total: 1, added: 1, unresolved: 0, invalid: 0 },
    ]);
    const code = await c.bv([
      "audience",
      "members",
      "add",
      "a1",
      `--file=${file}`,
      "--wait",
      "--column=email",
      "-o",
      "json",
    ]);
    expect(code).toBe(EXIT.OK);
    const first = new URL(c.calls[0]?.url ?? "");
    expect(first.pathname).toBe("/api/v1/audiences/a1/members/import");
    expect(first.searchParams.get("column")).toBe("email");
    expect(c.calls[0]?.type).toBe("text/csv");
    expect(new URL(c.calls[1]?.url ?? "").pathname).toBe("/api/v1/audiences/a1/members/imports/j1");
  });
});
