import { describe, expect, it } from "vitest";
import { run } from "./cli.ts";
import { ingestCheck } from "./commands/doctor.ts";
import { fateRow } from "./commands/events.ts";
import { fixFor, lookupRule, RULES } from "./rules.ts";

describe("rules registry (EV-35)", () => {
  it("resolves exact and composite codes", () => {
    expect(lookupRule("schema:unknown_schema")?.action).toBe("fix_config");
    expect(lookupRule("bot:ua:curl/")?.code).toBe("bot:ua:<token>");
    expect(lookupRule("zzz")).toBeUndefined();
    expect(fixFor(undefined)).toBeUndefined();
    expect(RULES.length).toBeGreaterThan(100);
  });
  it("events get shows what to do about a reason", () => {
    expect(fateRow({ id: "e", status: "quarantined", reason: "schema:unknown_schema" }).fix).toBe(
      fixFor("schema:unknown_schema"),
    );
    expect(fateRow({ id: "e", status: "stored" }).fix).toBe("");
  });
  it("rules prints one entry, a filtered list, and fails on an unknown code", async () => {
    const out: string[] = [];
    const io = { out: (s: string) => void out.push(s), err: () => undefined };
    const deps = {
      env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
      secrets: {
        kind: "memory" as const,
        get: () => undefined,
        set: () => undefined,
        delete: () => undefined,
      },
      tty: false,
      fetch: (async () => {
        throw new Error("offline only");
      }) as unknown as typeof fetch,
    };
    expect(await run(["rules", "schema:unknown_schema", "-o", "json"], io, deps)).toBe(0);
    expect(JSON.parse(out.join("")).code).toBe("schema:unknown_schema");
    out.length = 0;
    expect(await run(["rules", "--kind=error", "-o", "json"], io, deps)).toBe(0);
    expect(JSON.parse(out.join("")).rules.every((r: { kind: string }) => r.kind === "error")).toBe(
      true,
    );
    expect(await run(["rules", "nope"], io, deps)).toBe(4);
    expect(await run(["rules", "--kind=x"], io, deps)).toBe(2);
  });
});

describe("doctor ingest row (EV-36)", () => {
  it("passes when events are not waiting long, warns when delayed, is silent without the field", () => {
    const ok = ingestCheck({
      components: { ingest: "ok" },
      ingest: { lagMsP50: 100, lagMsP95: 900, queued: 0, oldestQueuedMs: 0 },
    });
    expect(ok).toMatchObject({ check: "ingest", status: "pass" });
    expect(ok?.detail).toContain("p95 0.9s");
    const late = ingestCheck({
      components: { ingest: "delayed" },
      ingest: { lagMsP50: null, lagMsP95: null, queued: 7, oldestQueuedMs: 90_000 },
    });
    expect(late).toMatchObject({ status: "warn" });
    expect(late?.detail).toContain("7 waiting, the oldest for 90.0s");
    expect(ingestCheck({})).toBeUndefined();
  });
});
