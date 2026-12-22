import { generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CliError, EXIT } from "../args.ts";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";
import { chunk, type FileRow, formatOf, readRows, sendRows, verifyProof } from "./consent-bulk.ts";

const rows = (n: number): FileRow[] =>
  Array.from({ length: n }, (_, i) => ({
    line: i + 1,
    row: { subject: `s${i}`, grant: ["analytics"] },
  }));
const allAccepted = (n: number) => ({
  accepted: n,
  rejected: 0,
  rows: Array.from({ length: n }, (_, index) => ({ index, status: "accepted" as const })),
});

describe("consent import chunking (CS-20)", () => {
  it("splits at 1,000 rows and never more", () => {
    expect(chunk(rows(2500)).map((c) => c.length)).toEqual([1000, 1000, 500]);
    expect(chunk(rows(1000))).toHaveLength(1);
    expect(chunk(rows(5), 99999)[0]).toHaveLength(5);
    expect(chunk([])).toEqual([]);
  });
  it("sends every chunk once and reports progress", async () => {
    const sizes: number[] = [];
    const progress: number[] = [];
    const r = await sendRows(
      rows(2300),
      async (b) => {
        sizes.push(b.length);
        return allAccepted(b.length);
      },
      { progress: (d) => progress.push(d) },
    );
    expect(sizes).toEqual([1000, 1000, 300]);
    expect(progress).toEqual([1000, 2000, 2300]);
    expect(r).toEqual({ accepted: 2300, rejected: [] });
  });
  it("sends a row refused for the queue again, and keeps other refusals with their line", async () => {
    const seen: string[][] = [];
    const answers = [
      {
        accepted: 1,
        rejected: 2,
        rows: [
          { index: 0, status: "accepted" as const },
          { index: 1, status: "rejected" as const, code: "queue_unavailable" },
          {
            index: 2,
            status: "rejected" as const,
            code: "invalid_request",
            fields: [{ path: "purposes", rule: "known_purpose" }],
          },
        ],
      },
      allAccepted(1),
    ];
    const r = await sendRows(
      rows(3),
      async (b) => {
        seen.push(b.map((x) => String(x.subject)));
        return answers.shift() ?? allAccepted(b.length);
      },
      { sleep: async () => {} },
    );
    expect(seen).toEqual([["s0", "s1", "s2"], ["s1"]]);
    expect(r.accepted).toBe(2);
    expect(r.rejected).toEqual([
      {
        line: 3,
        code: "invalid_request",
        field: "purposes",
        row: { subject: "s2", grant: ["analytics"] },
      },
    ]);
  });
  it("waits out a 429 and sends the same rows again", async () => {
    let calls = 0;
    const waited: number[] = [];
    const r = await sendRows(
      rows(2),
      async (b) => {
        if (++calls === 1) throw new CliError("HTTP 429 rate_limited", EXIT.UNAVAILABLE, 2);
        return allAccepted(b.length);
      },
      { sleep: async (ms) => void waited.push(ms) },
    );
    expect(calls).toBe(2);
    expect(waited).toEqual([2000]);
    expect(r.accepted).toBe(2);
  });
  it("gives a non-retryable error to the caller", async () => {
    await expect(
      sendRows(rows(1), async () => {
        throw new CliError("HTTP 401", EXIT.AUTH);
      }),
    ).rejects.toThrow(/401/);
  });
});

describe("consent import files (CS-20)", () => {
  it("reads NDJSON with line numbers and refuses a line that is not an object", () => {
    expect(readRows('{"subject":"a"}\n\n{"subject":"b"}\n', "ndjson").map((r) => r.line)).toEqual([
      1, 3,
    ]);
    expect(() => readRows('{"subject":"a"}\n[1]\n', "ndjson")).toThrow(/line 2/);
    expect(() => readRows("nope\n", "ndjson")).toThrow(/line 1/);
  });
  it("reads CSV: camelCase names back, lists in grant and deny, empty cells left out", () => {
    const [r] = readRows(
      "subject,grant,deny,noticeVersion,collectedAt,region\nu1,analytics|personalization,advertising,v2,2025-03-01T10:00:00Z,\n",
      "csv",
    );
    expect(r?.row).toEqual({
      subject: "u1",
      grant: ["analytics", "personalization"],
      deny: ["advertising"],
      noticeVersion: "v2",
      collectedAt: "2025-03-01T10:00:00Z",
    });
  });
  it("takes the format from the name, ignoring .gz, or from --format", () => {
    expect(formatOf("a.csv")).toBe("csv");
    expect(formatOf("https://x/y/a.ndjson.gz?sig=1")).toBe("ndjson");
    expect(formatOf("a.bin", "csv")).toBe("csv");
    expect(() => formatOf("a.xlsx")).toThrow(/--format/);
  });
});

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
const env = {
  BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
  CI: "1",
  BIVROTHA_PROPERTY_ID: "p1",
  BIVROTHA_API_KEY: "bvk_x",
};
function harness(answer: (url: string, init: RequestInit) => { status: number; body: unknown }) {
  const calls: { url: string; body: unknown }[] = [];
  const out: string[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const a = answer(url, init);
    return {
      ok: a.status < 400,
      status: a.status,
      headers: { get: () => "application/json" },
      text: async () => JSON.stringify(a.body),
    };
  }) as unknown as typeof fetch;
  const io = { out: (s: string) => void out.push(s), err: () => undefined };
  const bv = (argv: string[]) =>
    run([...argv, "--json", "--token", "t"], io, { env, secrets: mem(), tty: false, fetch: f });
  return { bv, calls, out };
}

describe("bivrotha consent import / lookup / proof (CS-20, CS-17)", () => {
  const dir = mkdtempSync(join(tmpdir(), "bv-consent-"));
  it("imports a local file in one request, with a dry-run flag, and exits 0", async () => {
    const file = join(dir, "c.ndjson");
    writeFileSync(
      file,
      '{"subject":"a","grant":["analytics"]}\n{"subject":"b","deny":["advertising"]}\n',
    );
    const h = harness(() => ({ status: 202, body: allAccepted(2) }));
    expect(await h.bv(["consent", "import", file, "--dry-run"])).toBe(EXIT.OK);
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]?.url).toMatch(/\/v1\/consent\/batch\?dryRun=1$/);
    expect((h.calls[0]?.body as { rows: unknown[] })?.rows).toHaveLength(2);
  });
  it("writes the rejected rows to --out and exits non-zero", async () => {
    const file = join(dir, "d.ndjson");
    const bad = join(dir, "d.rejected.ndjson");
    writeFileSync(file, '{"subject":"a","grant":["bogus"]}\n');
    const h = harness(() => ({
      status: 202,
      body: {
        accepted: 0,
        rejected: 1,
        rows: [
          {
            index: 0,
            status: "rejected",
            code: "invalid_request",
            fields: [{ path: "purposes", rule: "known_purpose" }],
          },
        ],
      },
    }));
    expect(await h.bv(["consent", "import", file, "--out", bad])).toBe(EXIT.INVALID);
    expect(existsSync(bad)).toBe(true);
    expect(JSON.parse(readFileSync(bad, "utf8").trim())).toMatchObject({
      line: 1,
      code: "invalid_request",
      field: "purposes",
    });
  });
  it("--url --wait starts a consent job and follows it until it ends", async () => {
    const statuses = ["running", "completed"];
    const h = harness((_url, init) =>
      init.method === "POST"
        ? { status: 201, body: { id: "j1", kind: "consent", status: "queued" } }
        : {
            status: 200,
            body: {
              id: "j1",
              status: statuses.shift(),
              rows: { read: 10, accepted: 10, rejected: 0 },
            },
          },
    );
    expect(
      await h.bv(["consent", "import", "--url", "https://f.example/c.ndjson.gz?sig=x", "--wait"]),
    ).toBe(EXIT.OK);
    expect(h.calls[0]?.url).toMatch(/\/api\/v1\/imports/);
    expect(h.calls[0]?.body).toMatchObject({
      kind: "consent",
      propertyId: "p1",
      format: "ndjson",
      dryRun: false,
    });
    expect(h.calls.length).toBeGreaterThanOrEqual(3);
  });
  it("lookup reads subjects from --file, 1,000 to a request", async () => {
    const file = join(dir, "ids.txt");
    writeFileSync(file, `${Array.from({ length: 1500 }, (_, i) => `s${i}`).join("\n")}\n`);
    const h = harness((_u, init) => ({
      status: 200,
      body: {
        results: (JSON.parse(String(init.body)).subjects as string[]).map((subject) => ({
          subject,
          found: false,
        })),
      },
    }));
    expect(await h.bv(["consent", "lookup", "--file", file])).toBe(EXIT.OK);
    expect(h.calls.map((c) => (c.body as { subjects: string[] }).subjects.length)).toEqual([
      1000, 500,
    ]);
  });
});

describe("consent proof verify (CS-17)", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const keys = { keys: [{ kid: "ev_1", x: String(publicKey.export({ format: "jwk" }).x) }] };
  const body = {
    kind: "consent_proof",
    generatedAt: "2026-12-19T10:00:00Z",
    subjectHash: "subj_1",
    history: [{ id: "r1" }],
    auditHead: null,
  };
  const signed = Buffer.from(JSON.stringify(body));
  const proof = {
    format: "bivrotha.consent-proof.v1",
    kid: "ev_1",
    alg: "ed25519",
    signed: signed.toString("base64"),
    signature: sign(null, signed, privateKey).toString("base64"),
    body,
  };
  it("accepts an untouched proof and refuses an edited one or an unknown key", async () => {
    expect(await verifyProof(proof, keys)).toMatchObject({
      ok: true,
      changes: 1,
      subjectHash: "subj_1",
    });
    expect(await verifyProof({ ...proof, body: { ...body, history: [] } }, keys)).toEqual({
      ok: false,
      reason: "body differs from the signed bytes",
    });
    expect(await verifyProof(proof, { keys: [] })).toEqual({ ok: false, reason: "unknown key" });
    expect(await verifyProof({ ...proof, format: "x" }, keys)).toMatchObject({ ok: false });
  });
  it("`consent proof <subject> --verify --keys file` exits 0 for a good proof and 5 for a bad one", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bv-proof-"));
    const keysFile = join(dir, "keys.json");
    writeFileSync(keysFile, JSON.stringify(keys));
    const good = harness(() => ({ status: 200, body: proof }));
    expect(await good.bv(["consent", "proof", "s17", "--verify", "--keys", keysFile])).toBe(
      EXIT.OK,
    );
    expect(good.calls[0]?.url).toMatch(/\/api\/v1\/consent\/subject\/proof\?.*subject=s17/);
    expect(good.out.join("")).toMatch(/OK key ev_1/);
    const bad = harness(() => ({
      status: 200,
      body: { ...proof, body: { ...body, history: [] } },
    }));
    expect(await bad.bv(["consent", "proof", "s17", "--verify", "--keys", keysFile])).toBe(
      EXIT.INVALID,
    );
  });
});
