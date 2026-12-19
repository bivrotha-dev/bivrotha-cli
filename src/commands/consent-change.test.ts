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
const calls: string[] = [];
const answers: string[] = [];
const f = (async (url: string) => {
  calls.push(url);
  return {
    ok: true,
    status: 200,
    headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
    text: async () =>
      JSON.stringify({ changeId: "c 1", status: answers.shift() ?? "completed", effects: [] }),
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

describe("consent change", () => {
  it("reads the change on the management API", async () => {
    expect(await bv(["consent", "change", "c 1"])).toBe(EXIT.OK);
    expect(calls.at(-1)).toMatch(/\/api\/v1\/consent\/changes\/c%201/);
  });
  it("--wait reads until nothing is pending", async () => {
    answers.push("pending", "completed");
    const before = calls.length;
    expect(await bv(["consent", "change", "c1", "--wait", "--interval", "0"])).toBe(EXIT.OK);
    expect(calls.length - before).toBe(2);
  });
  it("--wait exits non-zero when an effect failed", async () => {
    answers.push("failed");
    expect(await bv(["consent", "change", "c1", "--wait", "--interval", "0"])).not.toBe(EXIT.OK);
  });
  it("without an id is a usage error", async () => {
    expect(await bv(["consent", "change"])).toBe(EXIT.USAGE);
  });
});
