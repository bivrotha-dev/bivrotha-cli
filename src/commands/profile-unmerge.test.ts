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
const calls: { method: string; url: string; body: Record<string, unknown> }[] = [];
const f = (async (url: string, init?: { method?: string; body?: string }) => {
  calls.push({
    method: init?.method ?? "GET",
    url,
    body: init?.body ? JSON.parse(init.body) : {},
  });
  return {
    ok: true,
    status: 200,
    headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
    text: async () => JSON.stringify({ eventsMoved: 3, traitsMoved: 2 }),
  };
}) as unknown as typeof fetch;
const io = { out: () => undefined, err: () => undefined };
const env = { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" };
const bv = (argv: string[]) =>
  run([...argv, "--json", "--token", "t"], io, { env, secrets: mem(), tty: false, fetch: f });

describe("profile unmerge", () => {
  it("--dry-run sends the engine's dryRun, not a rolled-back management write", async () => {
    expect(await bv(["profile", "unmerge", "u1", "4", "--dry-run"])).toBe(EXIT.OK);
    const c = calls.at(-1);
    expect(c?.method).toBe("POST");
    expect(c?.url).toMatch(/\/api\/v1\/identity\/unmerge/);
    expect(c?.url).not.toContain("dryRun=1");
    expect(c?.body).toEqual({ subject: "u1", mergeId: 4, dryRun: true });
  });
  it("--yes unmerges at once", async () => {
    expect(await bv(["profile", "unmerge", "u1", "4", "--yes"])).toBe(EXIT.OK);
    expect(calls.at(-1)?.body).toEqual({ subject: "u1", mergeId: 4, dryRun: false });
  });
  it("without a terminal it asks for --yes and sends nothing; a bad id is a usage error", async () => {
    const before = calls.length;
    expect(await bv(["profile", "unmerge", "u1", "4"])).toBe(EXIT.ERROR);
    expect(await bv(["profile", "unmerge", "u1", "x"])).toBe(EXIT.USAGE);
    expect(calls.length).toBe(before);
  });
});
