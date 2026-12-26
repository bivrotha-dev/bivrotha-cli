import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseArgs } from "../args.ts";
import { run } from "../cli.ts";
import type { Env } from "./env.ts";
import { auditTail } from "./ops.ts";

const reply = (body: unknown, status = 200) => ({
  ok: status < 400,
  status,
  headers: { get: () => (typeof body === "string" ? "application/x-ndjson" : "application/json") },
  text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
});

const entry = (seq: number, action = "audience.create") => ({
  seq,
  at: `2026-12-19T10:00:0${seq}.000Z`,
  actor: "u1",
  action,
  target: `t${seq}`,
  hash: `h${seq}`,
});

/** Answers each request with the next of `answers`; the last one repeats. */
function server(answers: ((url: string) => ReturnType<typeof reply>)[]) {
  const urls: string[] = [];
  const f = async (url: string) => {
    urls.push(url);
    return (answers[Math.min(urls.length - 1, answers.length - 1)] as (u: string) => unknown)(url);
  };
  return { f: f as unknown as typeof fetch, urls };
}

const env = (argv: string[], f: typeof fetch) => {
  const out: string[] = [];
  const err: string[] = [];
  const e: Env = {
    io: { out: (s) => void out.push(s), err: (s) => void err.push(s) },
    args: parseArgs(argv),
    env: {},
    dir: "/nonexistent",
    fetch: f,
    secrets: {
      kind: "memory",
      get: () => undefined,
      set: () => undefined,
      delete: () => undefined,
    },
    tty: false,
    ctx: () =>
      ({
        profileName: "default",
        profile: {},
        apiUrl: "https://api.test",
        edgeUrl: "https://edge.test",
        token: "t",
        org: "o1",
        warnings: [],
      }) as ReturnType<Env["ctx"]>,
    baseCtx: {} as ReturnType<Env["ctx"]>,
  };
  return { e, out, err };
};

describe("audit tail (DX-63)", () => {
  it("prints a new row on the next poll and asks only for rows after the last seq", async () => {
    const s = server([
      () => reply({ entries: [], nextAfterSeq: null }),
      () => reply({ entries: [entry(1), entry(2)], nextAfterSeq: null }),
      () => reply({ entries: [entry(3)], nextAfterSeq: null }),
    ]);
    const { e, out } = env(["audit", "tail", "--actor", "u1"], s.f);
    let polls = 0;
    const code = await auditTail(e, { sleep: async () => void polls++, stop: () => polls >= 3 });
    expect(code).toBe(0);
    expect(s.urls).toHaveLength(3);
    expect(s.urls[0]).toMatch(/since=[^&]+/);
    expect(s.urls[0]).toContain("actor=u1");
    expect(s.urls[1]).toMatch(/since=/);
    expect(s.urls[2]).toContain("afterSeq=2");
    expect(s.urls[2]).not.toContain("since=");
    expect(out.join("")).toContain("audience.create");
    expect(out.join("").match(/audience\.create/g)).toHaveLength(3);
  });

  it("keeps going after a 503 and stops on an auth error", async () => {
    const down = server([
      () => reply({}, 503),
      () => reply({ entries: [entry(1)], nextAfterSeq: null }),
    ]);
    const a = env(["audit", "tail"], down.f);
    let polls = 0;
    await auditTail(a.e, { sleep: async () => void polls++, stop: () => polls >= 2 });
    expect(a.err.join("")).toContain("retrying");
    expect(a.out.join("")).toContain("audience.create");
    const denied = server([() => reply({}, 403)]);
    const b = env(["audit", "tail"], denied.f);
    await expect(
      auditTail(b.e, { sleep: async () => undefined, stop: () => false }),
    ).rejects.toThrow(/403/);
  });

  it("prints one JSON line per row with --json", async () => {
    const s = server([() => reply({ entries: [entry(1)], nextAfterSeq: null })]);
    const { e, out } = env(["audit", "tail", "--json"], s.f);
    await auditTail(e, {
      sleep: async () => undefined,
      stop: (() => {
        let n = 0;
        return () => n++ >= 1;
      })(),
    });
    expect(JSON.parse(out.join("").trim())).toMatchObject({ seq: 1, action: "audience.create" });
  });
});

describe("audit list and export (DX-63)", () => {
  const go = async (argv: string[], f: typeof fetch) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await run(
      argv,
      { out: (s) => void out.push(s), err: (s) => void err.push(s) },
      { env: { BIVROTHA_TOKEN: "t", BIVROTHA_ORG: "o1" }, dir: "/nonexistent", fetch: f },
    );
    return { code, out: out.join(""), err: err.join("") };
  };

  it("lists with filters and follows nextAfterSeq with --all", async () => {
    const s = server([
      () => reply({ entries: [entry(1)], nextAfterSeq: 1 }),
      () => reply({ entries: [entry(2)], nextAfterSeq: null }),
    ]);
    const r = await go(
      ["audit", "list", "--action", "audience.", "--since", "24h", "--all", "--json"],
      s.f,
    );
    expect(r.code).toBe(0);
    expect(s.urls[0]).toContain("action=audience.");
    expect(s.urls[0]).toMatch(/since=\d{4}-/);
    expect(s.urls[1]).toContain("afterSeq=1");
    expect(JSON.parse(r.out).entries.map((x: { seq: number }) => x.seq)).toEqual([1, 2]);
  });

  it("exports the entries from --from up to --to with a chain proof", async () => {
    const row = (seq: number, at: string, prev: string, hash: string) =>
      JSON.stringify({
        type: "entry",
        seq,
        at,
        actor: "u1",
        action: "a.b",
        target: null,
        prevHash: prev,
        hash,
      });
    const page = [
      row(5, "2026-12-01T00:00:00.000Z", "p0", "h5"),
      row(6, "2026-12-02T00:00:00.000Z", "h5", "h6"),
      row(7, "2026-12-09T00:00:00.000Z", "h6", "h7"),
      JSON.stringify({ type: "chain_proof", count: 3 }),
    ].join("\n");
    const s = server([
      () => reply({ entries: [entry(5)], nextAfterSeq: null }),
      () => reply(`${page}\n`),
    ]);
    const dir = mkdtempSync(join(tmpdir(), "bv-audit-"));
    const out = join(dir, "audit.ndjson");
    const r = await go(
      ["audit", "export", "--from", "2026-12-01", "--to", "2026-12-05", "--out", out],
      s.f,
    );
    expect(r.code).toBe(0);
    expect(s.urls[0]).toContain("since=2026-12-01");
    expect(s.urls[1]).toContain("afterSeq=4");
    const lines = readFileSync(out, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(lines.map((l) => l.type)).toEqual(["entry", "entry", "chain_proof"]);
    expect(lines[2]).toMatchObject({
      count: 2,
      anchor: "p0",
      head: "h6",
      firstSeq: 5,
      lastSeq: 6,
      linked: true,
    });
  });

  it("flags a slice whose rows do not link", async () => {
    const row = (seq: number, prev: string, hash: string) =>
      JSON.stringify({ type: "entry", seq, at: "2026-12-01T00:00:00.000Z", prevHash: prev, hash });
    const s = server([
      () => reply(`${row(1, "p", "h1")}\n${row(2, "zzz", "h2")}\n{"type":"chain_proof"}\n`),
    ]);
    const r = await go(["audit", "export"], s.f);
    const proof = JSON.parse(r.out.trim().split("\n").at(-1) as string);
    expect(proof).toMatchObject({ linked: false, brokenAtSeq: 2 });
  });
});
