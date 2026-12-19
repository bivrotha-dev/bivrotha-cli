import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXIT } from "../args.ts";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";
import { parseRows } from "./preferences-import.ts";

const mem = (): Secrets => ({
  kind: "memory",
  get: () => undefined,
  set: () => {},
  delete: () => {},
});
const dir = mkdtempSync(join(tmpdir(), "bv-pimport-"));

/** An engine that fails every row whose subject ends in "x". */
function fake() {
  const bodies: { rows: { subject: string }[] }[] = [];
  const f = (async (_u: string, init?: { body?: string }) => {
    const body = JSON.parse(String(init?.body)) as { rows: { subject: string }[] };
    bodies.push(body);
    const results = body.rows.map((r, index) =>
      r.subject.endsWith("x")
        ? {
            index,
            subject: r.subject,
            status: "error",
            changed: 0,
            skipped: [],
            error: { code: "invalid_preferences", message: "bad", fields: [] },
          }
        : { index, subject: r.subject, status: "ok", changed: 1, skipped: [] },
    );
    const failed = results.filter((r) => r.status === "error").length;
    const text = JSON.stringify({
      results,
      written: results.length - failed,
      failed,
      ok: failed === 0,
    });
    return {
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      text: async () => text,
    };
  }) as unknown as typeof fetch;
  return { f, bodies };
}

const bv = (argv: string[], f: typeof fetch) => {
  const err: string[] = [];
  const out: string[] = [];
  return run(
    [...argv, "--json", "--token", "t", "--api", "https://app"],
    { out: (s) => void out.push(s), err: (s) => void err.push(s) },
    {
      env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
      secrets: mem(),
      tty: false,
      fetch: f,
    },
  ).then((code) => ({ code, out: out.join(""), err: err.join("") }));
};

describe("preferences import", () => {
  it("sends 1000 rows per call, applies the defaults and prints a summary per chunk", async () => {
    const file = join(dir, "many.ndjson");
    const rows = Array.from({ length: 2500 }, (_, i) => ({
      subject: `account:${i}`,
      values: { size: ["M"] },
    }));
    writeFileSync(file, rows.map((r) => JSON.stringify(r)).join("\n"));
    const { f, bodies } = fake();
    const r = await bv(["preferences", "import", file, "--actor", "import:legacy"], f);
    expect(r.code).toBe(EXIT.OK);
    expect(bodies.map((b) => b.rows.length)).toEqual([1000, 1000, 500]);
    expect(bodies[0]?.rows[0]).toMatchObject({ actor: "import:legacy" });
    expect(r.err).toContain("chunk 3/3: 500 written, 0 failed");
    expect(JSON.parse(r.out)).toMatchObject({ rows: 2500, written: 2500, failed: 0 });
  });

  it("writes failed rows with their error to <file>.failed.ndjson and exits 1", async () => {
    const file = join(dir, "mixed.ndjson");
    writeFileSync(
      file,
      [
        { subject: "account:1", values: { size: ["M"] } },
        { subject: "account:2x", values: { nope: 1 } },
      ]
        .map((r) => JSON.stringify(r))
        .join("\n"),
    );
    const r = await bv(["preferences", "import", file], fake().f);
    expect(r.code).toBe(EXIT.ERROR);
    const failed = readFileSync(`${file}.failed.ndjson`, "utf8").trim().split("\n");
    expect(failed).toHaveLength(1);
    expect(JSON.parse(failed[0] ?? "")).toMatchObject({
      subject: "account:2x",
      error: { code: "invalid_preferences" },
    });
    expect(JSON.parse(r.out)).toMatchObject({ rows: 2, written: 1, failed: 1 });
  });

  it("needs a file and refuses a bad source", async () => {
    const { f, bodies } = fake();
    expect((await bv(["preferences", "import"], f)).code).toBe(EXIT.USAGE);
    const file = join(dir, "one.ndjson");
    writeFileSync(file, '{"subject":"a","values":{"size":["M"]}}');
    expect((await bv(["preferences", "import", file, "--source", "guess"], f)).code).toBe(
      EXIT.USAGE,
    );
    expect(bodies).toHaveLength(0);
  });

  it("reads csv: a column per key, JSON cells, the set-at column, empty cells left out", () => {
    const csv =
      'subject,size,newsletter,set_at,actor\naccount:1,"[""M"",""L""]",true,2025-03-01T10:00:00Z,import:a\naccount:2,,null,,\n';
    expect(parseRows(csv, true, { setAtColumn: "set_at", source: "stated" })).toEqual([
      {
        subject: "account:1",
        values: { size: ["M", "L"], newsletter: true },
        actor: "import:a",
        source: "stated",
        setAt: "2025-03-01T10:00:00Z",
      },
      { subject: "account:2", values: { newsletter: null }, source: "stated" },
    ]);
    const text = 'subject,size,saved\nu,"[""S""]",2025-01-01T00:00:00Z\n';
    const custom = parseRows(text, true, { setAtColumn: "saved" });
    expect(custom[0]).toEqual({
      subject: "u",
      values: { size: ["S"] },
      setAt: "2025-01-01T00:00:00Z",
    });
  });
});
