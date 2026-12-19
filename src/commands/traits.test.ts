import { describe, expect, it } from "vitest";
import { EXIT, parseArgs } from "../args.ts";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";
import { operators } from "./traits.ts";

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
const calls: { method: string; url: string; body?: Record<string, unknown> }[] = [];
const f = (async (url: string, init?: { method?: string; body?: string }) => {
  calls.push({
    method: init?.method ?? "GET",
    url,
    ...(init?.body ? { body: JSON.parse(init.body) } : {}),
  });
  return {
    ok: true,
    status: 202,
    headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
    text: async () => JSON.stringify({ accepted: 1 }),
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
  run([...argv, "--json"], io, { env, secrets: mem(), tty: false, fetch: f });

describe("traits set (EV-74)", () => {
  it("reads the operators from the flags", () => {
    const a = parseArgs([
      "traits",
      "set",
      "account:u1",
      "--inc",
      "listings_count=1",
      "--set-once",
      "first_connected=alpha",
      "--append",
      "channels=alpha,beta",
      "--remove",
      "channels=old",
      "--unset",
      "trial",
      "--unset",
      "legacy",
    ]);
    expect(operators(a)).toEqual({
      $setOnce: { first_connected: "alpha" },
      $inc: { listings_count: 1 },
      $append: { channels: ["alpha", "beta"] },
      $remove: { channels: "old" },
      $unset: ["trial", "legacy"],
    });
  });

  it("refuses a bad pair and a non-number increment", () => {
    expect(() => operators(parseArgs(["--inc", "n"]))).toThrow(/key=value/);
    expect(() => operators(parseArgs(["--inc", "n=many"]))).toThrow(/key=number/);
  });

  it("posts the operators next to the attributes to the edge", async () => {
    const code = await bv([
      "traits",
      "set",
      "account:u1",
      "--data",
      '{"plan":"pro","trial":null}',
      "--inc",
      "listings_count=2",
      "--unset",
      "old",
      "--event-id",
      "0198f2a0-0000-7000-8000-000000000001",
    ]);
    expect(code).toBe(EXIT.OK);
    const c = calls.at(-1);
    expect(c?.method).toBe("POST");
    expect(c?.url).toMatch(/\/v1\/traits$/);
    expect(c?.body).toMatchObject({
      eventName: "traits",
      eventId: "0198f2a0-0000-7000-8000-000000000001",
      subject: { accountId: "u1" },
      attributes: { plan: "pro", trial: null },
      $inc: { listings_count: 2 },
      $unset: ["old"],
    });
    expect(c?.body?.subject).not.toHaveProperty("propertyIdScoped");
  });

  it("needs something to set", async () => {
    expect(await bv(["traits", "set", "account:u1"])).toBe(EXIT.USAGE);
  });
});
