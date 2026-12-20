import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
const calls: { method: string; url: string; body?: unknown }[] = [];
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
    text: async () => JSON.stringify({ personalized: false, results: [] }),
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
const file = (body: unknown) => {
  const p = join(mkdtempSync(join(tmpdir(), "bv-batch-")), "rails.json");
  writeFileSync(p, typeof body === "string" ? body : JSON.stringify(body));
  return p;
};

describe("recommend batch (RC-48)", () => {
  it("posts the file to the edge batch route, the flags on top", async () => {
    calls.length = 0;
    const p = file({ requests: [{ slot: "hero" }, { slot: "new", limit: 8 }] });
    expect(await bv(["recommend", "batch", "--body", p, "--subject", "acct-1", "--dedupe"])).toBe(
      EXIT.OK,
    );
    const c = calls.at(-1);
    expect(c?.method).toBe("POST");
    expect(new URL(String(c?.url)).pathname).toBe("/v1/recommend/batch");
    expect(c?.body).toEqual({
      requests: [{ slot: "hero" }, { slot: "new", limit: 8 }],
      subject: "acct-1",
      dedupe: true,
    });
  });

  it("needs a body file that is a JSON object", async () => {
    calls.length = 0;
    expect(await bv(["recommend", "batch"])).toBe(EXIT.USAGE);
    expect(await bv(["recommend", "batch", "--body", file("not json")])).toBe(EXIT.USAGE);
    expect(await bv(["recommend", "batch", "--body", file("[1]")])).toBe(EXIT.USAGE);
    expect(calls).toHaveLength(0);
  });
});
