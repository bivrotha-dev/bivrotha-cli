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

function cli(answer: (url: string, body: unknown) => unknown) {
  const calls: { url: string; method: string; body?: unknown }[] = [];
  const f = async (url: string, init?: { method?: string; body?: unknown }) => {
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ url, method: init?.method ?? "GET", body });
    return {
      ok: true,
      status: 200,
      headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
      text: async () => JSON.stringify(answer(url, body)),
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
        BIVROTHA_API_KEY: "bvk_k",
        BIVROTHA_PROPERTY_ID: "p1",
      },
      secrets,
      tty: false,
      fetch: f as unknown as typeof fetch,
    });
  return { bv, calls, out };
}

describe("audience export and membership check (AJ-19, AJ-28)", () => {
  it("starts an export with the chosen columns", async () => {
    const c = cli(() => ({ id: "e1", status: "pending" }));
    const code = await c.bv([
      "audience",
      "export",
      "a1",
      "--columns",
      "subject,trait.plan",
      "--format",
      "ndjson",
      "-o",
      "json",
    ]);
    expect(code).toBe(EXIT.OK);
    expect(c.calls[0]).toMatchObject({
      method: "POST",
      body: { columns: ["subject", "trait.plan"], format: "ndjson" },
    });
    expect(c.calls[0]?.url).toContain("/api/v1/audiences/a1/exports");
    expect(JSON.parse(c.out.join(""))).toMatchObject({ id: "e1", status: "pending" });
  });

  it("checks a file of subjects 1,000 at a time and sums the answers", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bv-"));
    const file = join(dir, "subjects.txt");
    writeFileSync(file, Array.from({ length: 1500 }, (_, i) => `u${i}`).join("\n"));
    const c = cli((_u, body) => ({
      checked: (body as { subjects: string[] }).subjects.length,
      members: [{ subject: "u1", enteredAt: null }],
      denied: 0,
    }));
    const code = await c.bv(["lookup", "membership", "a1", "--subjects-file", file, "-o", "json"]);
    expect(code).toBe(EXIT.OK);
    expect(c.calls).toHaveLength(2);
    expect(c.calls[0]?.url).toContain("/v1/audiences/a1/members:check");
    expect(JSON.parse(c.out.join(""))).toMatchObject({ audienceId: "a1", checked: 1500 });
  });
});
