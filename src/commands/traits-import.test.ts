import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXIT } from "../args.ts";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";
import { csvCells, importRows } from "./traits.ts";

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
const calls: {
  method: string;
  url: string;
  body?: { traits?: Record<string, unknown>[]; purposes?: string[] } & Record<string, unknown>;
}[] = [];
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
    text: async () =>
      JSON.stringify({ accepted: 1000, rejected: 0, quarantined: 0, duplicate: 0, test: 0 }),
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
const tmp = (name: string, text: string): string => {
  const p = join(mkdtempSync(join(tmpdir(), "bv-traits-")), name);
  writeFileSync(p, text);
  return p;
};

describe("traits import (EV-75)", () => {
  it("reads a CSV: first column the account id, the header names the traits", () => {
    expect(csvCells('u1,"a,b","say ""hi""",')).toEqual(["u1", "a,b", 'say "hi"', ""]);
    expect(
      importRows("x.csv", 'account,plan,listings_count,trial\nu1,pro,12,\nu2,"free, old",0,true\n'),
    ).toEqual([
      { subject: { accountId: "u1" }, attributes: { plan: "pro", listings_count: 12 } },
      {
        subject: { accountId: "u2" },
        attributes: { plan: "free, old", listings_count: 0, trial: true },
      },
    ]);
    expect(() => importRows("x.csv", "account\nu1\n")).toThrow(/header/);
    expect(() => importRows("x.csv", "account,plan\n,pro\n")).toThrow(/no account id/);
  });

  it("reads NDJSON in the short and the edge form, and names a bad line", () => {
    const rows = importRows(
      "x.ndjson",
      '{"accountId":"u1","traits":{"plan":"pro"},"occurredAt":"2026-12-01T00:00:00Z"}\n\n{"subject":{"accountId":"u2"},"$inc":{"n":1}}\n',
    );
    expect(rows).toEqual([
      {
        subject: { accountId: "u1" },
        attributes: { plan: "pro" },
        occurredAt: "2026-12-01T00:00:00Z",
      },
      { subject: { accountId: "u2" }, $inc: { n: 1 } },
    ]);
    expect(() => importRows("x.ndjson", '{"accountId":"u1"}\nnope\n')).toThrow(/line 2: not JSON/);
  });

  it("sends 1000 rows per request to /v1/traits/batch and adds the counters", async () => {
    const lines = Array.from({ length: 2500 }, (_, i) => `u${i},pro`);
    const file = tmp("big.csv", `account,plan\n${lines.join("\n")}\n`);
    const before = calls.length;
    expect(await bv(["traits", "import", file, "--scope", "property"])).toBe(EXIT.OK);
    const sent = calls.slice(before);
    expect(sent.map((c) => c.body?.traits?.length)).toEqual([1000, 1000, 500]);
    expect(sent[0]?.method).toBe("POST");
    expect(sent[0]?.url).toMatch(/\/v1\/traits\/batch/);
    expect(sent[0]?.body?.purposes).toEqual(["PURPOSE_PERSONALIZATION"]);
    expect(sent[0]?.body?.traits?.[0]).toEqual({
      scope: "property",
      subject: { accountId: "u0" },
      attributes: { plan: "pro" },
    });
  });

  it("is a usage error without a file, with an empty file or a bad scope", async () => {
    expect(await bv(["traits", "import"])).toBe(EXIT.USAGE);
    expect(await bv(["traits", "import", tmp("e.ndjson", "\n")])).toBe(EXIT.USAGE);
    expect(
      await bv(["traits", "import", tmp("a.ndjson", '{"accountId":"u1"}\n'), "--scope", "tenant"]),
    ).toBe(EXIT.USAGE);
    expect(await bv(["traits", "import", "/nonexistent/none.csv"])).toBe(EXIT.USAGE);
  });

  it("traits set --scope property sends the scope field", async () => {
    expect(
      await bv([
        "traits",
        "set",
        "account:u1",
        "--data",
        '{"role":"seller"}',
        "--scope",
        "property",
      ]),
    ).toBe(EXIT.OK);
    const c = calls.at(-1);
    expect(c?.url).toMatch(/\/v1\/traits(\?|$)/);
    expect(c?.body?.scope).toBe("property");
    expect(
      await bv(["traits", "set", "account:u1", "--data", '{"role":"seller"}', "--scope", "org"]),
    ).toBe(EXIT.OK);
    expect(calls.at(-1)?.body).not.toHaveProperty("scope");
  });
});
