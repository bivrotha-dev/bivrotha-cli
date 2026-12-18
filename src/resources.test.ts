import { describe, expect, it } from "vitest";
import { parseArgs } from "./args.ts";
import type { Client } from "./http.ts";
import { RESOURCES, runResource } from "./resources.ts";

const keys = RESOURCES.find((r) => r.name === "keys");

describe("keys rotate", () => {
  it("sends --overlap-hours as overlapHours", async () => {
    const calls: unknown[] = [];
    const c = {
      ctx: {},
      mgmt: async (...a: unknown[]) => calls.push(a),
    } as unknown as Client;
    await runResource(c, keys!, parseArgs(["keys", "rotate", "k1", "--overlap-hours", "0"]));
    expect(calls[0]).toEqual(["POST", "keys/k1/rotate", { query: { overlapHours: "0" } }]);
  });
});
