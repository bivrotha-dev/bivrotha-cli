import { describe, expect, it } from "vitest";
import { EXIT } from "../args.ts";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";
import { blockerRows } from "./network.ts";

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
const STATUS = {
  orgMode: "network",
  blockers: [],
  properties: [
    {
      propertyId: "p1",
      domains: ["shop.example"],
      sharingMode: "network",
      blockers: [{ code: "no_events_30d", message: "no events", fix: "send events" }],
    },
    { propertyId: "p2", domains: [], sharingMode: "network", blockers: [] },
  ],
};
const calls: string[] = [];
const out: string[] = [];
const f = (async (url: string) => {
  calls.push(url);
  const body = url.includes("/consent/coverage")
    ? { needed: ["network_contribution"], offered: [], missing: ["network_contribution"] }
    : STATUS;
  return {
    ok: true,
    status: 200,
    headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
    text: async () => JSON.stringify(body),
  };
}) as unknown as typeof fetch;
const io = { out: (s: string) => void out.push(s), err: () => undefined };
const bv = (argv: string[]) =>
  run([...argv, "--token", "t"], io, {
    env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
    secrets: mem(),
    tty: false,
    fetch: f,
  });

describe("network status and coverage", () => {
  it("lists each blocker of each property and says when none block", () => {
    const rows = blockerRows(STATUS);
    expect(rows.map((r) => [r.property, r.blocker])).toEqual([
      ["shop.example", "no_events_30d"],
      ["p2", "none"],
    ]);
  });
  it("status calls GET /network; --json prints the whole answer", async () => {
    out.length = 0;
    expect(await bv(["network", "status", "--json"])).toBe(EXIT.OK);
    expect(calls.at(-1)).toMatch(/\/api\/v1\/network(\?|$)/);
    expect(JSON.parse(out.join(""))).toEqual(STATUS);
  });
  it("status without --json prints one row per blocker", async () => {
    out.length = 0;
    expect(await bv(["network", "status"])).toBe(EXIT.OK);
    expect(out.join("")).toContain("no_events_30d");
  });
  it("coverage sends the property", async () => {
    expect(await bv(["network", "coverage", "--property", "p1", "--json"])).toBe(EXIT.OK);
    expect(calls.at(-1)).toMatch(/\/api\/v1\/consent\/coverage\?.*propertyId=p1/);
  });
  it("an unknown sub-command is a usage error", async () => {
    expect(await bv(["network", "nope"])).toBe(EXIT.USAGE);
  });
});
