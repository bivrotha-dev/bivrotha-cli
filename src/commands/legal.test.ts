import { mkdtempSync, readFileSync } from "node:fs";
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
const io = () => {
  const o: string[] = [];
  const e: string[] = [];
  return { o, e, io: { out: (s: string) => void o.push(s), err: (s: string) => void e.push(s) } };
};
const PDF = new TextEncoder().encode("%PDF-1.7 test");
const NOT_SIGNED = JSON.stringify({ error: "dpa_not_signed", message: "not signed" });

/** A fetch answering `status`: the PDF bytes for the .pdf route, a small JSON feed otherwise. */
const fetcher = (status: number, calls: string[]) =>
  (async (url: string) => {
    calls.push(String(url));
    const pdf = new URL(String(url)).pathname.endsWith(".pdf");
    const bytes = status !== 200 ? new TextEncoder().encode(NOT_SIGNED) : pdf ? PDF : undefined;
    const text = bytes ? new TextDecoder().decode(bytes) : JSON.stringify({ audits: [] });
    return {
      ok: status === 200,
      status,
      headers: { get: () => null },
      text: async () => text,
      arrayBuffer: async () => (bytes ?? new TextEncoder().encode(text)).buffer,
    };
  }) as unknown as typeof fetch;
const bv = (argv: string[], f: typeof fetch, out = io()) =>
  run([...argv, "--token", "t", "--org", "o1"], out.io, {
    env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
    secrets: mem(),
    tty: false,
    fetch: f,
  });

describe("legal dpa download", () => {
  it("writes the PDF the API returns", async () => {
    const calls: string[] = [];
    const dir = mkdtempSync(join(tmpdir(), "bv-legal-"));
    const file = join(dir, "dpa.pdf");
    const o = io();
    const argv = ["legal", "dpa", "download", "--version", "2026-12-17", "--out", file, "--json"];
    const code = await bv(argv, fetcher(200, calls), o);
    expect(code).toBe(EXIT.OK);
    expect(readFileSync(file).subarray(0, 4).toString()).toBe("%PDF");
    expect(calls[0]).toContain("/api/v1/legal/dpa/2026-12-17.pdf?orgId=o1");
  });

  it("exits 4 when the version is not signed and 2 without a version", async () => {
    const unsigned = ["legal", "dpa", "download", "--version", "2026-12-17"];
    expect(await bv(unsigned, fetcher(404, []))).toBe(EXIT.NOT_FOUND);
    expect(await bv(["legal", "dpa", "download"], fetcher(200, []))).toBe(EXIT.USAGE);
  });

  it("legal compliance reads the public feed without a token", async () => {
    const calls: string[] = [];
    const o = io();
    const code = await run(["legal", "compliance", "--json"], o.io, {
      env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
      secrets: mem(),
      tty: false,
      fetch: fetcher(200, calls),
    });
    expect(code).toBe(EXIT.OK);
    expect(calls[0]).toMatch(/\/api\/v1\/legal\/compliance$/);
  });
});
