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
const calls: { method: string; url: string }[] = [];
const f = (async (url: string, init?: { method?: string }) => {
  calls.push({ method: init?.method ?? "GET", url });
  return {
    ok: true,
    status: 200,
    headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
    text: async () => JSON.stringify({ known: true, access: { allowed: true }, version: "ab" }),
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
  run([...argv, "--json", "--token", "t", "--org", "o1"], io, {
    env,
    secrets: mem(),
    tty: false,
    fetch: f,
  });

describe("profile context (MK-90)", () => {
  it("reads GET /profiles/context with the subject and the purpose", async () => {
    expect(await bv(["profile", "context", "u1"])).toBe(EXIT.OK);
    const c = calls.at(-1);
    expect(c?.method).toBe("GET");
    expect(c?.url).toMatch(/\/api\/v1\/profiles\/context\?/);
    expect(c?.url).toContain("subject=u1");
    expect(c?.url).toContain("purpose=personalization");
    expect(c?.url).not.toContain("maxTokens");
  });

  it("sends the options, security included", async () => {
    expect(
      await bv([
        "profile",
        "context",
        "u1",
        "--purpose",
        "security",
        "--max-tokens=120",
        "--topics=risk",
        "--locale",
        "pt-BR",
        "--format",
        "text",
      ]),
    ).toBe(EXIT.OK);
    const u = calls.at(-1)?.url ?? "";
    expect(u).toContain("purpose=security");
    expect(u).toContain("maxTokens=120");
    expect(u).toContain("topics=risk");
    expect(u).toContain("locale=pt-BR");
    expect(u).toContain("format=text");
  });

  it("reads the word after --max-tokens and --topics as their value", async () => {
    expect(
      await bv(["profile", "context", "u1", "--max-tokens", "200", "--topics", "sizes,risk"]),
    ).toBe(EXIT.OK);
    const u = calls.at(-1)?.url ?? "";
    expect(u).toContain("maxTokens=200");
    expect(decodeURIComponent(u)).toContain("topics=sizes,risk");
  });

  it("refuses a bad option before any call", async () => {
    const before = calls.length;
    expect(await bv(["profile", "context"])).not.toBe(EXIT.OK);
    expect(await bv(["profile", "context", "u1", "--max-tokens=10"])).not.toBe(EXIT.OK);
    expect(await bv(["profile", "context", "u1", "--max-tokens=5000"])).not.toBe(EXIT.OK);
    expect(await bv(["profile", "context", "u1", "--topics=sizes,secrets"])).not.toBe(EXIT.OK);
    expect(await bv(["profile", "context", "u1", "--format=xml"])).not.toBe(EXIT.OK);
    expect(calls).toHaveLength(before);
  });

  it("leaves the other profile words to profile", async () => {
    expect(await bv(["profile", "get", "u1"])).toBe(EXIT.OK);
    expect(calls.at(-1)?.url).not.toContain("/profiles/context");
  });
});
