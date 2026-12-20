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

function fakeFetch(routes: Record<string, unknown>) {
  const calls: { method: string; url: string; body?: string | undefined }[] = [];
  const f = async (url: string, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? "GET";
    calls.push({ method, url, body: init?.body });
    const body = routes[`${method} ${new URL(url).pathname}`];
    const text = JSON.stringify(body ?? { error: "not_found" });
    return {
      ok: body !== undefined,
      status: body !== undefined ? 200 : 404,
      headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
      text: async () => text,
    };
  };
  return { f: f as unknown as typeof fetch, calls };
}

const deps = {
  env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
  secrets: mem(),
  tty: false,
};
const bv = (argv: string[], f: typeof fetch) =>
  run(
    [...argv, "--token", "t", "--org", "11111111-1111-4111-8111-111111111111", "--json"],
    { out: () => {}, err: () => {} },
    { ...deps, fetch: f },
  );

const P = "/api/v1/profiles/groups/proposals";
const id = "7d9f3a52-3b0e-4f7e-9d0b-5f1c2a8e6b14";

describe("group proposals (EV-90)", () => {
  it("lists with the kind and status", async () => {
    const { f, calls } = fakeFetch({ [`GET ${P}`]: { proposals: [], nextCursor: null } });
    const argv = ["group", "proposals", "list", "--kind", "household", "--status", "all"];
    expect(await bv(argv, f)).toBe(EXIT.OK);
    const q = new URL(calls[0]?.url ?? "").searchParams;
    expect([q.get("kind"), q.get("status")]).toEqual(["household", "all"]);
  });

  it("accepts with a group id and dismisses", async () => {
    const { f, calls } = fakeFetch({
      [`POST ${P}/${id}`]: { id, status: "accepted", groupId: "home-1" },
    });
    expect(await bv(["group", "proposals", "accept", id, "--group-id", "home-1"], f)).toBe(EXIT.OK);
    expect(JSON.parse(calls[0]?.body ?? "{}")).toMatchObject({
      action: "accept",
      groupId: "home-1",
    });
    expect(await bv(["group", "proposals", "dismiss", id], f)).toBe(EXIT.OK);
    expect(JSON.parse(calls[1]?.body ?? "{}")).toMatchObject({ action: "dismiss" });
    expect(JSON.parse(calls[1]?.body ?? "{}").groupId).toBeUndefined();
  });

  it("refuses a group id on dismiss", async () => {
    const { f, calls } = fakeFetch({});
    expect(await bv(["group", "proposals", "dismiss", id, "--group-id", "x"], f)).toBe(EXIT.USAGE);
    expect(calls).toEqual([]);
  });
});
