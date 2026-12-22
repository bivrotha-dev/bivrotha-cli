import { describe, expect, it } from "vitest";
import { parseArgs } from "./args.ts";
import type { Client } from "./http.ts";
import { render } from "./output.ts";
import { RESOURCES, runResource } from "./resources.ts";

const defined = <T>(v: T | null | undefined): T => v as T;

describe("destination health (IN-17)", () => {
  it("destinations resume <id> posts to /resume", async () => {
    const calls: unknown[] = [];
    const c = { ctx: {}, mgmt: async (...a: unknown[]) => calls.push(a) } as unknown as Client;
    const d = RESOURCES.find((r) => r.name === "destinations");
    await runResource(c, defined(d), parseArgs(["destinations", "resume", "d1"]));
    expect(calls[0]).toMatchObject(["POST", "destinations/d1/resume", { query: {} }]);
  });

  it("the list table has a HEALTH column with the state", () => {
    const out = render(
      [
        { id: "a", name: "orders", health: { state: "paused", consecutiveFailures: 200 } },
        { id: "b", name: "crm", health: { state: "ok", consecutiveFailures: 0 } },
      ],
      "table",
    );
    const [head, ...rows] = out.trimEnd().split("\n");
    expect(head).toMatch(/\bHEALTH\b/);
    expect(rows[0]).toMatch(/\bpaused\b/);
    expect(rows[0]).not.toContain("consecutiveFailures");
    expect(rows[1]).toMatch(/\bok\b/);
  });

  it("json output keeps the whole health object", () => {
    const row = { id: "a", health: { state: "failing", consecutiveFailures: 20 } };
    expect(JSON.parse(render([row], "json"))).toEqual([row]);
  });
});
