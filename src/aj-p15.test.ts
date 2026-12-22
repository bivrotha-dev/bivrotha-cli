import { describe, expect, it } from "vitest";
import { camelDefinition } from "./apply/kinds/journeys.ts";
import { adapters } from "./apply/kinds.ts";
import { parseArgs } from "./args.ts";
import type { Client } from "./http.ts";
import { RESOURCES, runResource } from "./resources.ts";

const defined = <T>(v: T | null | undefined): T => v as T;

const journeys = RESOURCES.find((r) => r.name === "journeys");

describe("journeys status flags (AJ-37)", () => {
  const send = async (...argv: string[]) => {
    const calls: unknown[] = [];
    const c = {
      ctx: { org: "o1" },
      mgmt: async (...a: unknown[]) => calls.push(a),
    } as unknown as Client;
    await runResource(c, defined(journeys), parseArgs(["journeys", "status", "j1", ...argv]));
    return calls[0];
  };
  it("sends --enrol-existing and --on-resume in the body", async () => {
    expect(await send("--status", "live", "--enrol-existing", "--on-resume", "shift")).toEqual([
      "POST",
      "journeys/j1/status",
      { query: {}, body: { orgId: "o1", status: "live", onResume: "shift", enrolExisting: true } },
    ]);
  });
  it("sends neither when they are not given", async () => {
    expect(await send("--status", "live")).toEqual([
      "POST",
      "journeys/j1/status",
      { query: {}, body: { orgId: "o1", status: "live" } },
    ]);
  });
});

describe("journeys in a config file (AJ-35, AJ-36)", () => {
  it("reads exitOn entries and the earlier flag spelling as the live answer spells them", () => {
    const snake = {
      entry: { type: "event", name: "item_saved", enrol_key: "item_id" },
      exit_on: [{ event: "purchase", key_path: "listing_id" }, "x", { event: "u", any_key: true }],
      exit_on_audience_exit: true,
    };
    expect(camelDefinition(snake)).toEqual({
      entry: { type: "event", name: "item_saved", enrolKey: "item_id" },
      exitOn: [{ event: "purchase", keyPath: "listing_id" }, "x", { event: "u", anyKey: true }],
      exitWhenNotMember: true,
    });
  });
  it("never counts a go-live request as drift, and sends it with the status change", () => {
    const d = { name: "j", status: "live", enrolExisting: true, onResume: "shift" };
    expect(adapters.journeys.view?.(d)).toEqual({ name: "j", status: "live" });
  });
});

describe("journey enrolments and test sends (AJ-57, AJ-59)", () => {
  const run = async (...argv: string[]) => {
    const calls: unknown[] = [];
    const c = {
      ctx: { org: "o1" },
      mgmt: async (...a: unknown[]) => calls.push(a),
    } as unknown as Client;
    await runResource(c, defined(journeys), parseArgs(["journeys", ...argv]));
    return calls[0];
  };
  it("lists enrolments with the filters as query parameters", async () => {
    expect(await run("enrolments", "j1", "--status", "active", "--step", "remind")).toEqual([
      "GET",
      "journeys/j1/enrolments",
      { query: { status: "active", step: "remind" } },
    ]);
  });
  it("enrols and unenrols by subject", async () => {
    expect(await run("enrol", "j1", "--subject", "account:a", "--skip-holdout")).toEqual([
      "POST",
      "journeys/j1/enrolments",
      { query: {}, body: { orgId: "o1", subject: "account:a", skipHoldout: true } },
    ]);
    expect(await run("unenrol", "j1", "--subject", "account:a")).toEqual([
      "DELETE",
      "journeys/j1/enrolments",
      { query: { subject: "account:a" } },
    ]);
  });
  it("sends a test and polls it", async () => {
    expect(await run("test-send", "j1", "--step", "remind", "--subject", "account:qa-1")).toEqual([
      "POST",
      "journeys/j1/test-send",
      { query: {}, body: { orgId: "o1", step: "remind", subject: "account:qa-1" } },
    ]);
    expect(await run("test-send-state", "j1", "42")).toEqual(["GET", "journeys/j1/test-send/42"]);
  });
  it("reads a person's journey history", async () => {
    const calls: unknown[] = [];
    const c = {
      ctx: { org: "o1" },
      mgmt: async (...a: unknown[]) => calls.push(a),
    } as unknown as Client;
    const r = RESOURCES.find((x) => x.name === "profile-journeys");
    await runResource(
      c,
      defined(r),
      parseArgs(["profile-journeys", "list", "--subject", "account:a"]),
    );
    expect(calls[0]).toMatchObject([
      "GET",
      "profiles/journeys",
      { query: { subject: "account:a" } },
    ]);
  });
});
