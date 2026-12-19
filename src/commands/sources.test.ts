import { describe, expect, it } from "vitest";
import { adapters } from "../apply/kinds/index.generated.ts";
import { parseArgs } from "../args.ts";
import { command, sourceBody, sourceUpdateBody } from "./sources.ts";

const args = (...argv: string[]) => parseArgs(argv);

describe("sources create flags (EV-70)", () => {
  it("builds a public source body from the flags", () => {
    const a = args(
      "sources",
      "create",
      "--name",
      "ios",
      "--kind",
      "public",
      "--origins",
      "app.example.com, *.example.com",
      "--app-ids",
      "com.example.app",
      "--tags",
      "mobile,prod",
    );
    expect(command.when?.(a)).toBe(true);
    expect(sourceBody(a, "p1")).toEqual({
      name: "ios",
      kind: "public",
      allowedOrigins: ["app.example.com", "*.example.com"],
      appIds: ["com.example.app"],
      tags: ["mobile", "prod"],
      propertyId: "p1",
    });
  });

  it("flags go over --data; a propertyId in the data wins over the context property", () => {
    const data = '{"name":"web","propertyId":"p2"}';
    const a = args("sources", "create", "--data", data, "--kind", "public");
    expect(sourceBody(a, "p1")).toEqual({ name: "web", propertyId: "p2", kind: "public" });
  });

  it("leaves every other sources call to the resource table", () => {
    expect(command.when?.(args("sources", "list"))).toBe(false);
    expect(command.when?.(args("sources", "create", "--data", '{"name":"web"}'))).toBe(false);
    expect(command.when?.(args("sources", "rotate", "s1", "--overlap-hours", "0"))).toBe(false);
  });
});

describe("sources config kind (EV-70)", () => {
  it("never plans the built-in default source and compares the public fields", async () => {
    const rows = [
      { id: "p1", name: "default", kind: "public", builtIn: true },
      { id: "s1", name: "ios", kind: "public", builtIn: false, appIds: ["com.example.app"] },
    ];
    const ctx = { call: async () => rows, props: new Map<string, string>() };
    expect((await adapters.sources.list(ctx, [])).map((s) => s.name)).toEqual(["ios"]);
    expect(adapters.sources.compare).toEqual([
      "propertyId",
      "tags",
      "kind",
      "allowedOrigins",
      "appIds",
      "paused",
      "allowedEvents",
      "schemaMode",
      "ratePerSecond",
      "dailyBudget",
      "allowedIps",
      "testMode",
      "skewCorrection",
    ]);
  });
});

describe("sources update flags (EV-71)", () => {
  it("builds the controls body from the flags", () => {
    const a = args(
      "sources",
      "update",
      "s1",
      "--paused",
      "--allowed-events",
      "invoice_paid, refund_*",
      "--allowed-ips",
      "10.0.0.0/8",
      "--schema-mode",
      "reject",
      "--rate-per-second",
      "50",
      "--daily-budget",
      "none",
      "--test-mode",
      "on",
      "--skew-correction",
      "off",
    );
    expect(command.when?.(a)).toBe(true);
    expect(sourceUpdateBody(a)).toEqual({
      paused: true,
      allowedEvents: ["invoice_paid", "refund_*"],
      allowedIps: ["10.0.0.0/8"],
      schemaMode: "reject",
      ratePerSecond: 50,
      dailyBudget: null,
      testMode: true,
      skewCorrection: false,
    });
  });

  it("resumes with --paused=false and clears a list with an empty value", () => {
    const a = args("sources", "update", "s1", "--paused=false", "--allowed-events", "");
    expect(sourceUpdateBody(a)).toEqual({ paused: false, allowedEvents: [] });
  });

  it("refuses a wrong value", () => {
    expect(() =>
      sourceUpdateBody(args("sources", "update", "s1", "--schema-mode", "loud")),
    ).toThrow();
    expect(() =>
      sourceUpdateBody(args("sources", "update", "s1", "--rate-per-second", "0")),
    ).toThrow();
    expect(() => sourceUpdateBody(args("sources", "update", "s1", "--test-mode", "yes"))).toThrow();
  });

  it("leaves an update with only --data to the resource table", () => {
    expect(command.when?.(args("sources", "update", "s1", "--data", '{"tags":["a"]}'))).toBe(false);
  });
});
