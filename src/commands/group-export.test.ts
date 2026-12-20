import { readFileSync, rmSync } from "node:fs";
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
const FILE =
  '{"manifest":{"format":"bivrotha.group-export.v1"}}\n{"table":"events","row":{}}\n{"done":true,"counts":{},"sha256":"x"}\n';
const f = (body: string) =>
  (async (url: string, init?: { method?: string; body?: string }) => {
    calls.push({
      method: init?.method ?? "GET",
      url,
      ...(init?.body ? { body: JSON.parse(init.body) } : {}),
    });
    return new Response(url.includes("/export") ? body : JSON.stringify({ requests: [] }), {
      status: 200,
      headers: {
        "content-type": url.includes("/export") ? "application/x-ndjson" : "application/json",
      },
    });
  }) as unknown as typeof fetch;
const out: string[] = [];
const io = { out: (s: string) => void out.push(s), err: () => undefined };
const env = { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" };
const bv = (argv: string[], body = FILE) =>
  run([...argv, "--token", "t", "--org", "o1"], io, {
    env,
    secrets: mem(),
    tty: false,
    fetch: f(body),
  });

describe("group export and erase (MK-13)", () => {
  it("writes the export to a file and names the group and the person in the request", async () => {
    calls.length = 0;
    const file = join(tmpdir(), `bv-group-export-${process.pid}.ndjson`);
    expect(await bv(["group", "export", "store-9", "--subject", "account:42", "--out", file])).toBe(
      EXIT.OK,
    );
    expect(readFileSync(file, "utf8")).toBe(FILE);
    expect(calls[0]?.url).toContain(
      "/api/v1/profiles/groups/export?orgId=o1&group=store-9&subject=account%3A42",
    );
    rmSync(file, { force: true });
  });

  it("refuses a file without its done line and leaves no file behind", async () => {
    const file = join(tmpdir(), `bv-group-export-cut-${process.pid}.ndjson`);
    const code = await bv(["group", "export", "store-9", "--out", file], '{"manifest":{}}\n');
    expect(code).not.toBe(EXIT.OK);
    expect(() => readFileSync(file)).toThrow();
  });

  it("files a delete request for the group, with the person when given", async () => {
    calls.length = 0;
    expect(await bv(["group", "erase", "store-9"])).toBe(EXIT.OK);
    expect(calls.at(-1)).toMatchObject({
      method: "POST",
      body: { orgId: "o1", kind: "delete", group: "store-9" },
    });
    expect(await bv(["group", "erase", "store-9", "--subject", "account:42"])).toBe(EXIT.OK);
    expect(calls.at(-1)?.body).toMatchObject({ group: "store-9", subject: "account:42" });
  });
});
