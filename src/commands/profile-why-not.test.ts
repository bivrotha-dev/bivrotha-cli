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
    text: async () => JSON.stringify({ present: false, reasons: [] }),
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

describe("profile why-not and the explain page flags (PF-100, PF-101, PF-103)", () => {
  it("why-not reads GET /profiles/why-not with the subject, key and purpose", async () => {
    expect(await bv(["profile", "why-not", "u1", "interest.private/brand/nike"])).toBe(EXIT.OK);
    const c = calls.at(-1);
    expect(c?.method).toBe("GET");
    expect(c?.url).toMatch(/\/api\/v1\/profiles\/why-not\?/);
    expect(c?.url).toContain("subject=u1");
    expect(c?.url).toContain("key=interest.private%2Fbrand%2Fnike");
    expect(c?.url).toContain("purpose=personalization");
  });
  it("why-not names the usage for a missing or glob key and sends nothing", async () => {
    const before = calls.length;
    expect(await bv(["profile", "why-not", "u1"])).not.toBe(EXIT.OK);
    expect(await bv(["profile", "why-not", "u1", "interest.*"])).not.toBe(EXIT.OK);
    expect(await bv(["profile", "why-not", "u1", "plan"])).not.toBe(EXIT.OK);
    expect(calls).toHaveLength(before);
  });
  it("profile get passes the explain page and locale to the edge", async () => {
    expect(
      await bv([
        "profile",
        "get",
        "u1",
        "--explain",
        "--keys",
        "interest.private/brand/nike",
        "--explain-after",
        "ab12",
        "--explain-limit",
        "5",
        "--explain-locale",
        "fr",
      ]),
    ).toBe(EXIT.OK);
    const u = calls.at(-1)?.url ?? "";
    expect(u).toContain("explain=1");
    expect(u).toContain("explainAfter=ab12");
    expect(u).toContain("explainLimit=5");
    expect(u).toContain("explainLocale=fr");
  });
  it("the explain page flags need --explain and a limit of 1..100", async () => {
    const before = calls.length;
    expect(await bv(["profile", "get", "u1", "--explain-limit", "5"])).not.toBe(EXIT.OK);
    expect(await bv(["profile", "get", "u1", "--explain", "--explain-limit", "101"])).not.toBe(
      EXIT.OK,
    );
    expect(calls).toHaveLength(before);
  });
});
