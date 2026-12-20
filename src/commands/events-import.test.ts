import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXIT } from "../args.ts";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";
import { rowLines } from "./events.ts";

const secrets: Secrets = { kind: "memory", get: () => undefined, set: () => {}, delete: () => {} };
const env = {
  BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
  BIVROTHA_PROPERTY_ID: "p1",
  BIVROTHA_API_KEY: "bvk_x",
  CI: "1",
};

/** A fetch that answers every call with `answer` and records the URLs and bodies. */
const fake = (answer: unknown) => {
  const calls: { url: string; body?: { events: unknown[] } }[] = [];
  const f = (async (url: string, init?: { body?: string }) => {
    calls.push({ url, ...(init?.body ? { body: JSON.parse(init.body) } : {}) });
    const text = JSON.stringify(answer);
    return {
      ok: true,
      status: 202,
      headers: { get: () => "application/json" },
      json: async () => JSON.parse(text),
      text: async () => text,
    };
  }) as unknown as typeof fetch;
  return { f, calls };
};
const io = () => {
  const o: string[] = [];
  const e: string[] = [];
  return { o, e, io: { out: (s: string) => void o.push(s), err: (s: string) => void e.push(s) } };
};
const file = (text: string) => {
  const p = join(mkdtempSync(join(tmpdir(), "bv-import-")), "rows.ndjson");
  writeFileSync(p, text);
  return p;
};
const row = (id: string) => JSON.stringify({ eventName: "login", subject: { accountId: id } });

describe("rowLines (EV-98)", () => {
  it("numbers NDJSON rows by physical line, after the defaults line, blank lines counted", () => {
    expect(rowLines(`${row("a")}\n\n${row("b")}\n`, false)).toEqual([1, 3]);
    expect(rowLines(`{"defaults":{}}\n${row("a")}\n\n\n${row("b")}`, true)).toEqual([2, 5]);
    expect(rowLines(`[${row("a")}]`, false)).toBeUndefined();
    expect(rowLines(`{"events":[${row("a")}]}`, false)).toBeUndefined();
  });
});

describe("events import --backfill (EV-95, EV-98)", () => {
  it("sends --dry-run, --import-id and --effects as the query; reports a dry run", async () => {
    const { f, calls } = fake({ accepted: 0, valid: 2, rejected: 0, events: [] });
    const rows = file(`${row("a")}\n${row("b")}\n`);
    const o = io();
    const args = ["events", "import", rows, "--backfill", "--dry-run", "--import-id", "run 1"];
    const deps = { env, secrets, fetch: f };
    expect(await run([...args, "--effects", "all", "--json"], o.io, deps)).toBe(EXIT.OK);
    expect(calls[0]?.url).toMatch(/\/v1\/import\?effects=all&dryRun=1&importId=run(\+|%20)1$/);
    expect(JSON.parse(o.o.join(""))).toMatchObject({ dryRun: true, valid: 2, rejected: 0 });
    // --import-id belongs to the import path
    const bad = await run(["events", "import", rows, "--import-id", "x"], io().io, deps);
    expect(bad).toBe(EXIT.USAGE);
  });

  it("prints file:line code path for rows not taken; exits 2 on a rejected row", async () => {
    const answer = {
      accepted: 1,
      rejected: 1,
      quarantined: 1,
      events: [
        { index: 0, status: "accepted" },
        {
          index: 1,
          line: 3,
          status: "rejected",
          reason: "invalid_envelope",
          fields: [{ path: "line[3].subject" }, { path: "line[3].eventName" }],
        },
        { index: 2, status: "quarantined", reason: "policy:schema" },
      ],
    };
    const { f } = fake(answer);
    const rows = file(`${row("a")}\n\n{"eventName":""}\n${row("c")}\n`);
    const o = io();
    const code = await run(["events", "import", rows, "--backfill", "--json"], o.io, {
      env,
      secrets,
      fetch: f,
    });
    expect(code).toBe(EXIT.USAGE);
    expect(o.e.join("")).toContain(`${rows}:3 invalid_envelope line[3].subject\n`);
    expect(o.e.join("")).toContain(`${rows}:3 invalid_envelope line[3].eventName\n`);
    expect(o.e.join("")).toContain(`${rows}:4 policy:schema\n`);
    expect(JSON.parse(o.o.join(""))).toMatchObject({
      total: 3,
      accepted: 1,
      rejected: 1,
      quarantined: 1,
      failures: [{ row: 2, line: 3, error: "invalid_envelope" }],
    });
  });

  it("a JSON file names a row by its place in the array", async () => {
    const fields = [{ path: "x" }];
    const answer = {
      rejected: 1,
      events: [{ index: 0, status: "rejected", reason: "schema_rejected", fields }],
    };
    const { f } = fake(answer);
    const rows = file(`[${row("a")}]`);
    const o = io();
    const deps = { env, secrets, fetch: f };
    expect(await run(["events", "import", rows, "--backfill"], o.io, deps)).toBe(EXIT.USAGE);
    expect(o.e.join("")).toContain(`${rows}[0] schema_rejected x\n`);
  });
});
