import { describe, expect, it } from "vitest";
import { consentCheck } from "./doctor.ts";

const receipts = (consent: unknown) => ({ events: [{ status: "valid", engineConsent: consent }] });

describe("doctor consent check (EV-24)", () => {
  it("passes an allowed or partial decision", () => {
    expect(consentCheck(receipts({ decision: "allow", reason: "allowed" }))).toEqual({
      check: "consent",
      status: "pass",
      detail: "allow",
    });
    expect(consentCheck(receipts({ decision: "partial", reason: "allowed" }))?.status).toBe("pass");
  });

  it("fails a drop and names the reason", () => {
    const c = consentCheck(receipts({ decision: "drop", reason: "member_policy" }));
    expect(c?.status).toBe("fail");
    expect(c?.detail).toContain("member_policy");
  });

  it("warns, not fails, when the new probe subject simply has no stored consent", () => {
    const c = consentCheck(receipts({ decision: "drop", reason: "no_consent_signal" }));
    expect(c?.status).toBe("warn");
    expect(c?.detail).toContain("no_consent_signal");
  });

  it("adds no check when the edge reports no consent", () => {
    expect(consentCheck({ accepted: 1 })).toBeUndefined();
    expect(consentCheck(undefined)).toBeUndefined();
    expect(consentCheck({ events: [{ status: "valid" }] })).toBeUndefined();
  });
});
