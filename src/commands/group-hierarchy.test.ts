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
const calls: { method: string; url: string; body?: string | undefined }[] = [];
const f = (async (url: string, init?: { method?: string; body?: string }) => {
  calls.push({ method: init?.method ?? "GET", url, body: init?.body });
  return {
    ok: true,
    status: 200,
    headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
    text: async () => JSON.stringify({ groups: [], ok: true }),
  };
}) as unknown as typeof fetch;
const env = {
  BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
  CI: "1",
  BIVROTHA_PROPERTY_ID: "p1",
  BIVROTHA_API_KEY: "bvk_x",
};
const bv = (argv: string[]) =>
  run(
    [...argv, "--json", "--token", "t"],
    { out: () => undefined, err: () => undefined },
    {
      env,
      secrets: mem(),
      tty: false,
      fetch: f,
    },
  );
const last = () => calls.at(-1) ?? { method: "", url: "http://x" };

describe("group hierarchy (EV-93)", () => {
  it("set --parent sends the parent, and null removes it", async () => {
    expect(await bv(["group", "set", "store:981", "--parent", "business:12"])).toBe(EXIT.OK);
    expect(last().method).toBe("PUT");
    expect(new URL(last().url).pathname).toBe("/v1/groups/store%3A981");
    expect(JSON.parse(last().body ?? "{}")).toEqual({ parent: "business:12" });
    await bv(["group", "set", "store:981", "--parent", "null", "--data", '{"traits":{"a":1}}']);
    expect(JSON.parse(last().body ?? "{}")).toEqual({ traits: { a: 1 }, parent: null });
  });

  it("list --kind --parent filters both", async () => {
    expect(await bv(["group", "list", "--kind", "store", "--parent", "business:12"])).toBe(EXIT.OK);
    const q = new URL(last().url).searchParams;
    expect([q.get("kind"), q.get("parent")]).toEqual(["store", "business:12"]);
  });

  it("get --rollup descendants, and refuses another value", async () => {
    expect(await bv(["group", "get", "business:12", "--rollup", "descendants"])).toBe(EXIT.OK);
    expect(new URL(last().url).searchParams.get("rollup")).toBe("descendants");
    expect(await bv(["group", "get", "business:12", "--rollup", "all"])).toBe(EXIT.USAGE);
  });
});

describe("events send --group-subject (EV-92)", () => {
  it("makes the group the whole subject", async () => {
    expect(await bv(["events", "send", "--group-subject", "store:981", "stock_counted"])).toBe(
      EXIT.OK,
    );
    const body = JSON.parse(last().body ?? "{}");
    expect(body.subject).toEqual({ groupId: "store:981" });
    expect(body.groupId).toBeUndefined();
    expect(body.eventName).toBe("stock_counted");
  });

  it("refuses a person next to it", async () => {
    expect(
      await bv(["events", "send", "--group-subject", "store:981", "--subject", "u1", "x"]),
    ).toBe(EXIT.USAGE);
  });
});
