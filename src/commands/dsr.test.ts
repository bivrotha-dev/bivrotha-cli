import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import whole from "../../testdata/conformance.json" with { type: "json" };
import { EXIT, parseArgs } from "../args.ts";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";
import { createBody, dsrFlags, subjectsOf, verifyEvidence } from "./dsr.ts";

const org = "0197e0a0-0000-7000-8000-000000000001";
const now = new Date("2026-12-19T10:00:00.000Z");

describe("dsr create", () => {
  it("builds the request from flags written with a space or with =", () => {
    const spaced = parseArgs([
      "dsr",
      "create",
      "--subject",
      "account:42",
      "--kind",
      "delete",
      "--verified-method",
      "session",
      "--verified-by",
      "web",
    ]);
    const want = {
      orgId: org,
      kind: "delete",
      subject: "account:42",
      verified: { method: "session", at: now.toISOString(), by: "web" },
    };
    expect(createBody(spaced, org, now)).toEqual(want);
    const eq = parseArgs([
      "dsr",
      "create",
      "--subject=account:42",
      "--verified-by=web",
      "--verified-method=session",
      "--kind=delete",
    ]);
    expect(createBody(eq, org, now)).toEqual(want);
  });

  it("defaults to a delete with no verification record, and passes property and time", () => {
    expect(
      createBody(parseArgs(["dsr", "create", "--subject", "phone:+15551234567"]), org),
    ).toEqual({ orgId: org, kind: "delete", subject: "phone:+15551234567" });
    const a = parseArgs([
      "dsr",
      "create",
      "--subject",
      "email:a@b.co",
      "--kind",
      "access",
      "--property",
      "p1",
      "--verified-method",
      "sso",
      "--verified-at",
      "2026-12-18T09:00:00Z",
    ]);
    expect(createBody(a, org, now)).toEqual({
      orgId: org,
      kind: "access",
      subject: "email:a@b.co",
      propertyId: "p1",
      verified: { method: "sso", at: "2026-12-18T09:00:00.000Z", by: "cli" },
    });
  });

  it("rejects bad input before any call", () => {
    const bad = (argv: string[]) => () => createBody(parseArgs(["dsr", "create", ...argv]), org);
    expect(bad([])).toThrow(/--subject/);
    expect(bad(["--subject", "x", "--kind", "erase"])).toThrow(/--kind/);
    expect(bad(["--subject", "x", "--verified-method", "telepathy"])).toThrow(/--verified-method/);
    expect(bad(["--subject", "x", "--verified-by", "web"])).toThrow(/--verified-method/);
    expect(bad(["--subject", "x", "--verified-method"])).toThrow(/needs a value/);
    expect(bad(["--subject", "x", "stray"])).toThrow(/unexpected argument/);
    expect(() => createBody(parseArgs(["dsr", "create", "--subject", "x"]), undefined)).toThrow(
      /no org/,
    );
  });

  it("files the new kinds with their details (CS-39, CS-40, CS-45)", () => {
    const body = (argv: string[]) => createBody(parseArgs(["dsr", "create", ...argv]), org);
    expect(
      body([
        "--subject=account:1",
        "--kind=rectify",
        "--set=first_name=Ana,city=Oslo",
        "--unset=nickname",
        "--remove-id=email:a@b.co",
      ]),
    ).toMatchObject({
      kind: "rectify",
      rectify: {
        traits: { first_name: "Ana", city: "Oslo", nickname: null },
        identifiers: [{ type: "email", value: "a@b.co", op: "remove" }],
      },
    });
    expect(
      body(["--subject=account:1", "--kind=object", "--purposes=advertising,analytics"]),
    ).toMatchObject({
      kind: "object",
      purposes: ["advertising", "analytics"],
    });
    expect(
      body([
        "--subject=account:1",
        "--retain=purchase_*:legal_obligation:2031-01-01",
        "--jurisdiction=ca_qc_law25",
        "--due-at=2027-02-01T00:00:00Z",
        "--hold",
      ]),
    ).toMatchObject({
      jurisdiction: "ca_qc_law25",
      dueAt: "2027-02-01T00:00:00.000Z",
      hold: true,
      retain: [{ eventName: "purchase_*", basis: "legal_obligation", until: "2031-01-01" }],
    });
    expect(() => body(["--subject=x", "--retain=purchase"])).toThrow(/--retain/);
    expect(() => body(["--subject=x", "--set=novalue"])).toThrow(/--set/);
    expect(() => body(["--subject=x", "--kind=portability", "--due-at=soon"])).toThrow(/--due-at/);
  });

  it("ls reads --case either way", () => {
    expect(dsrFlags(parseArgs(["dsr", "ls", "--case", "c1"]), 2).v.get("--case")).toBe("c1");
    expect(dsrFlags(parseArgs(["dsr", "ls", "--case=c1"]), 2).v.get("--case")).toBe("c1");
  });
});

const secrets: Secrets = { kind: "memory", get: () => undefined, set: () => {}, delete: () => {} };
const vector = (
  whole as unknown as {
    evidence: { envelope: Record<string, unknown>; jwks: { keys: { kid: string; x: string }[] } };
  }
).evidence;

describe("dsr verify (CS-46)", () => {
  const dir = mkdtempSync(join(tmpdir(), "bv-dsr-"));
  const keys = join(dir, "keys.json");
  writeFileSync(keys, JSON.stringify(vector.jwks));
  const check = async (envelope: unknown, ...extra: string[]) => {
    const file = join(dir, `ev-${Math.random().toString(36).slice(2)}.json`);
    writeFileSync(file, JSON.stringify(envelope));
    const out: string[] = [];
    const io = { out: (s: string) => void out.push(s), err: (s: string) => void out.push(s) };
    const code = await run(["dsr", "verify", file, "--keys", keys, ...extra], io, {
      env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
      secrets,
      tty: false,
    });
    return { code, text: out.join("") };
  };

  it("an untouched envelope exits 0 and names key, request and audit head", async () => {
    const r = await check(vector.envelope);
    expect(r.code).toBe(EXIT.OK);
    expect(r.text).toContain(`OK key ${vector.envelope.kid}`);
    expect(r.text).toContain("request 0197e0a0-5a11-7c3e-9d2f-3b6a4c8e1f20");
    expect(r.text).toContain("audit head 41 9f2c");
  });

  it("also reads a `dsr get` answer that carries the envelope", async () => {
    expect((await check({ id: "r1", evidence: vector.envelope })).code).toBe(EXIT.OK);
  });

  it("one changed character of signed exits 1 with signature mismatch", async () => {
    const signed = String(vector.envelope.signed);
    const flipped = `${signed.slice(0, 20)}${signed[20] === "A" ? "B" : "A"}${signed.slice(21)}`;
    const r = await check({ ...vector.envelope, signed: flipped });
    expect(r.code).toBe(EXIT.ERROR);
    expect(r.text).toContain("signature mismatch");
  });

  it("a key set without the kid, and a body that differs, are refused", async () => {
    expect(await verifyEvidence(vector.envelope as never, { keys: [] })).toEqual({
      ok: false,
      reason: "unknown key",
    });
    const body = { ...(vector.envelope.body as object), audit_head: null };
    expect(await verifyEvidence({ ...vector.envelope, body } as never, vector.jwks)).toEqual({
      ok: false,
      reason: "body differs from the signed bytes",
    });
  });

  it("--audit confirms the audit head in an audit export, and refuses one without it", async () => {
    const good = join(dir, "audit-good.ndjson");
    const entry = (seq: number, hash: string) => `${JSON.stringify({ seq, hash })}\n`;
    writeFileSync(good, entry(40, "aa") + entry(41, "9f2c"));
    const ok = await check(vector.envelope, "--audit", good);
    expect(ok.code).toBe(EXIT.OK);
    expect(ok.text).toContain("audit head 41 found in");
    const bad = join(dir, "audit-bad.ndjson");
    writeFileSync(bad, entry(41, "other"));
    expect((await check(vector.envelope, "--audit", bad)).code).toBe(EXIT.ERROR);
  });
});

describe("dsr bulk and export files", () => {
  it("reads one subject per line and skips blank lines", () => {
    expect(subjectsOf("account:1\r\n\n  email:a@b.co  \nphone:+15551234567\n")).toEqual([
      "account:1",
      "email:a@b.co",
      "phone:+15551234567",
    ]);
  });

  it("dsr export streams the file to --out and refuses one without a summary line", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bv-dsr-"));
    const lines = (end: string) =>
      `${JSON.stringify({ type: "manifest" })}\n${JSON.stringify({ type: "event" })}\n${end}`;
    for (const [end, code] of [
      [`${JSON.stringify({ type: "summary", counts: {}, truncated: false })}\n`, EXIT.OK],
      [`${JSON.stringify({ type: "error", error: "export_failed" })}\n`, EXIT.ERROR],
    ] as const) {
      const f = (async (url: string, init?: { method?: string }) =>
        new Response(
          url.includes("/export/download")
            ? lines(end)
            : JSON.stringify({ url: "https://app/api/v1/dsr/r1/export/download?sig=s" }),
          { status: init?.method === "POST" ? 201 : 200 },
        )) as never;
      const out = join(dir, "export.ndjson");
      const io = { out: () => {}, err: () => {} };
      const got = await run(["dsr", "export", "r1", "--out", out], io, {
        env: { BIVROTHA_TOKEN: "t", BIVROTHA_ORG: "o1", CI: "1" },
        dir,
        fetch: f,
        secrets,
        tty: false,
      });
      expect(got).toBe(code);
      if (code === EXIT.OK) expect(readFileSync(out, "utf8")).toBe(lines(end));
    }
  });
});
