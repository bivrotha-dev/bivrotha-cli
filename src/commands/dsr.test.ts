import { describe, expect, it } from "vitest";
import { parseArgs } from "../args.ts";
import { createBody, dsrFlags } from "./dsr.ts";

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

  it("ls reads --case either way", () => {
    expect(dsrFlags(parseArgs(["dsr", "ls", "--case", "c1"]), 2).v.get("--case")).toBe("c1");
    expect(dsrFlags(parseArgs(["dsr", "ls", "--case=c1"]), 2).v.get("--case")).toBe("c1");
  });
});
