import { describe, expect, it } from "vitest";
import { parseArgs } from "./args.ts";
import { resolveCtx } from "./ctx.ts";
import { client } from "./http.ts";

// OP-12: `--env-space` (or BIVROTHA_ENV_SPACE) picks the environment data space every management call
// reads and writes, sent as ?environment= next to the org.
const ctxOf = (argv: string[], env: Record<string, string> = {}) =>
  resolveCtx(parseArgs(argv), { BIVROTHA_TOKEN: "bvpat_x", ...env }, { profiles: {} });

describe("--env-space (OP-12)", () => {
  it("reads the flag, then the variable; absent means production", () => {
    expect(ctxOf(["--env-space", "dev"]).envSpace).toBe("dev");
    expect(ctxOf([], { BIVROTHA_ENV_SPACE: "staging" }).envSpace).toBe("staging");
    expect(ctxOf(["--env-space", "dev"], { BIVROTHA_ENV_SPACE: "staging" }).envSpace).toBe("dev");
    expect(ctxOf([]).envSpace).toBeUndefined();
  });

  it("does not take the next word as a positional, and is not --env", () => {
    const a = parseArgs(["properties", "list", "--env-space", "dev"]);
    expect(a.pos).toEqual(["properties", "list"]);
    expect(ctxOf(["--env-space", "dev"]).envName).toBeUndefined();
  });

  it("refuses a value that is not prod, staging or dev", () => {
    expect(() => ctxOf(["--env-space", "qa"])).toThrow(/prod, staging or dev/);
  });

  it("is sent as ?environment= with the org, and a query of the call wins", async () => {
    const seen: string[] = [];
    const f = (async (url: string) => {
      seen.push(url);
      return {
        ok: true,
        status: 200,
        headers: { get: () => "application/json" },
        text: async () => "[]",
      };
    }) as never;
    const c = client(ctxOf(["--env-space", "dev", "--org", "o1"]), f);
    await c.mgmt("GET", "profiles");
    await c.mgmt("GET", "profiles", { query: { environment: "staging" } });
    expect(seen[0]).toBe(
      "https://app.bivrotha.com/api/v1/profiles?org=o1&orgId=o1&environment=dev",
    );
    expect(seen[1]).toBe(
      "https://app.bivrotha.com/api/v1/profiles?org=o1&orgId=o1&environment=staging",
    );
    const none = client(ctxOf(["--org", "o1"]), f);
    await none.mgmt("GET", "profiles");
    expect(seen[2]).toBe("https://app.bivrotha.com/api/v1/profiles?org=o1&orgId=o1");
  });
});
