import { generateKeyPairSync, verify } from "node:crypto";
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
const calls: { method: string; url: string; body?: Record<string, unknown> }[] = [];
let answer: unknown = {};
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
    text: async () => JSON.stringify(answer),
  };
}) as unknown as typeof fetch;
const out: string[] = [];
const io = { out: (s: string) => void out.push(s), err: () => undefined };
const env = {
  BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
  CI: "1",
  BIVROTHA_PROPERTY_ID: "p1",
  BIVROTHA_API_KEY: "bvk_x",
};
const bv = (argv: string[]) =>
  run([...argv, "--json", "--token", "t"], io, { env, secrets: mem(), tty: false, fetch: f });
const dir = mkdtempSync(join(tmpdir(), "bv-consent-"));

describe("consent test-webhook, snippet and signed set (CS-24, CS-25, CS-23)", () => {
  it("test-webhook posts the payload and exits invalid when a check fails", async () => {
    const file = join(dir, "body.json");
    writeFileSync(file, '{"property_id":"p1"}');
    answer = { ok: false, failed: "key_expired", checks: [] };
    const argv = ["consent", "test-webhook", "--cmp", "signed", "--file", file];
    const rest = ["--kid", "k1", "--signature", "c2ln", "--timestamp", "1700000000"];
    expect(await bv([...argv, ...rest])).toBe(EXIT.INVALID);
    expect(calls.at(-1)?.url).toContain("/api/v1/consent/cmp-keys/test");
    expect(calls.at(-1)?.body).toMatchObject({
      cmp: "signed",
      headers: { kid: "k1", timestamp: "1700000000", signature: "c2ln" },
      body: '{"property_id":"p1"}',
    });
    answer = { ok: true, failed: null, checks: [] };
    expect(await bv([...argv, ...rest])).toBe(EXIT.OK);
  });

  it("snippet prints the effective category map", async () => {
    answer = { effectiveCategoryMap: { statistics: ["analytics"] } };
    out.length = 0;
    expect(await bv(["consent", "snippet"])).toBe(EXIT.OK);
    // --json prints the snippet as one JSON string
    const text = JSON.parse(out.join("")) as string;
    expect(text).toContain("categoryMap:");
    expect(text).toContain('"statistics"');
  });

  it("set --sign-key sends a signature the edge can verify", async () => {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const pem = join(dir, "key.pem");
    writeFileSync(pem, privateKey.export({ type: "pkcs8", format: "pem" }));
    answer = { status: "accepted" };
    const set = [
      "consent",
      "set",
      "u1",
      "--purpose",
      "analytics",
      "--sign-key",
      pem,
      "--kid",
      "k1",
    ];
    expect(await bv(set)).toBe(EXIT.OK);
    const b = calls.at(-1)?.body as Record<string, unknown>;
    const msg = `${b.receiptId}\nu1\napi\ng:analytics\nt:${b.issuedAtMs}\n`;
    expect(b.kid).toBe("k1");
    expect(verify(null, Buffer.from(msg), publicKey, Buffer.from(String(b.signature), "hex"))).toBe(
      true,
    );
  });
});
