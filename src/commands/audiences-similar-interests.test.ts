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
const calls: { method: string; url: string; body?: Record<string, unknown> }[] = [];
const f = (async (url: string, init?: { method?: string; body?: string }) => {
  calls.push({
    method: init?.method ?? "GET",
    url,
    ...(init?.body ? { body: JSON.parse(init.body) } : {}),
  });
  return {
    ok: true,
    status: 200,
    headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
    text: async () => JSON.stringify({ method: "interest_affinity" }),
  };
}) as unknown as typeof fetch;
const out: string[] = [];
const io = { out: (s: string) => out.push(s), err: (s: string) => out.push(s) };
const bv = (argv: string[]) =>
  run([...argv, "--json", "--token", "t", "--org", "o1"], io, {
    env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
    secrets: mem(),
    tty: false,
    fetch: f,
  });

describe("audiences similar-interests (RC-15)", () => {
  it("POSTs the flags to the new route", async () => {
    calls.length = 0;
    expect(
      await bv([
        "audiences",
        "similar-interests",
        "a1",
        "--min-cosine",
        "0.9",
        "--top",
        "5",
        "--network",
      ]),
    ).toBe(EXIT.OK);
    const c = calls.at(-1);
    expect(c?.method).toBe("POST");
    expect(c?.url).toContain("/api/v1/audiences/a1/similar-interests");
    expect(c?.body).toEqual({ minCosine: 0.9, top: 5, network: true });
  });
  it("sends an empty body when no flag is given, so the API defaults apply", async () => {
    calls.length = 0;
    expect(await bv(["audiences", "similar-interests", "a1"])).toBe(EXIT.OK);
    expect(calls.at(-1)?.body ?? {}).toEqual({});
  });
  it("rejects out-of-range flags and a missing id before any call", async () => {
    calls.length = 0;
    expect(await bv(["audiences", "similar-interests", "a1", "--top", "0"])).toBe(EXIT.USAGE);
    expect(await bv(["audiences", "similar-interests", "a1", "--min-cosine", "1.5"])).toBe(
      EXIT.USAGE,
    );
    expect(await bv(["audiences", "similar-interests"])).toBe(EXIT.USAGE);
    expect(calls).toHaveLength(0);
  });
  it("other audiences words still reach the resource", async () => {
    calls.length = 0;
    expect(await bv(["audiences", "list"])).toBe(EXIT.OK);
    expect(calls.at(-1)?.url).toContain("/api/v1/audiences");
  });
});
