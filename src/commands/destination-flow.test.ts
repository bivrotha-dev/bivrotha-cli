import { describe, expect, it } from "vitest";
import { parseArgs } from "../args.ts";
import type { Ctx } from "../ctx.ts";
import { command, destinationFlow } from "./destination-flow.ts";
import type { Env } from "./env.ts";

const calls: { method: string; url: string; body?: unknown }[] = [];
const fetchStub = (async (url: string, init?: { method?: string; body?: string }) => {
  calls.push({
    method: init?.method ?? "GET",
    url,
    ...(init?.body ? { body: JSON.parse(init.body) } : {}),
  });
  const csv = url.includes("format=csv");
  return {
    ok: true,
    status: 200,
    headers: { get: (k: string) => (k === "content-type" && !csv ? "application/json" : null) },
    text: async () => (csv ? "field,events\nattributes.plan,3\n" : JSON.stringify({ ok: true })),
  };
}) as unknown as Env["fetch"];

const env = (argv: string[]): Env =>
  ({
    args: parseArgs(argv),
    fetch: fetchStub,
    ctx: () => ({ apiUrl: "https://app", token: "t", org: "o1" }) as unknown as Ctx,
  }) as unknown as Env;

describe("destinations data-flow and connect", () => {
  it("selects only its own sub-commands", () => {
    expect(command.when?.(parseArgs(["destinations", "data-flow"]))).toBe(true);
    expect(command.when?.(parseArgs(["destinations", "connect"]))).toBe(true);
    expect(command.when?.(parseArgs(["destinations", "list"]))).toBe(false);
    expect(command.when?.(parseArgs(["destinations", "create"]))).toBe(false);
    expect(command.when?.(parseArgs(["destinations", "create", "--group", "g"]))).toBe(true);
  });

  it("create --group merges the group into the --data body", async () => {
    calls.length = 0;
    await destinationFlow(
      env([
        "destinations",
        "create",
        "--group",
        "store_1",
        "--group-match",
        "member",
        "--data",
        '{"catalogId":"webhook","name":"d"}',
      ]),
    );
    expect(calls[0]?.method).toBe("POST");
    expect(new URL(calls[0]?.url ?? "").pathname).toBe("/api/v1/destinations");
    expect(calls[0]?.body).toEqual({
      catalogId: "webhook",
      name: "d",
      groupId: "store_1",
      groupMatch: "member",
    });
    expect(() =>
      destinationFlow(env(["destinations", "create", "--group", "g", "--group-match", "x"])),
    ).toThrow(/group-match/);
  });

  it("reads one destination's record with a window and prints a csv as text", async () => {
    calls.length = 0;
    const out = await destinationFlow(
      env(["destinations", "data-flow", "d1", "--from", "2026-12-01", "--format", "csv"]),
    );
    const u = new URL(calls[0]?.url ?? "");
    expect(u.pathname).toBe("/api/v1/destinations/d1/data-flow");
    expect(Object.fromEntries(u.searchParams)).toMatchObject({ from: "2026-12-01", format: "csv" });
    expect(out).toBe("field,events\nattributes.plan,3\n");
  });

  it("without an id reads the org report, narrowed by --group", async () => {
    calls.length = 0;
    await destinationFlow(env(["destinations", "data-flow", "--group", "store_1"]));
    const u = new URL(calls[0]?.url ?? "");
    expect(u.pathname).toBe("/api/v1/destinations/data-flow");
    expect(u.searchParams.get("filter[groupId]")).toBe("store_1");
  });

  it("refuses an unknown format and a connect without its group and url", () => {
    expect(() => destinationFlow(env(["destinations", "data-flow", "--format", "xml"]))).toThrow(
      /format/,
    );
    expect(() => destinationFlow(env(["destinations", "connect", "--group", "g"]))).toThrow(
      /usage/,
    );
  });

  it("connect posts the session", async () => {
    calls.length = 0;
    await destinationFlow(
      env([
        "destinations",
        "connect",
        "--group",
        "store_1",
        "--url",
        "https://shop.test/done",
        "--catalog",
        "webhook,ads",
      ]),
    );
    expect(calls[0]?.method).toBe("POST");
    expect(calls[0]?.body).toEqual({
      groupId: "store_1",
      returnUrl: "https://shop.test/done",
      catalogIds: ["webhook", "ads"],
    });
  });
});
