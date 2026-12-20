import { describe, expect, it } from "vitest";
import { CliError, EXIT } from "../args.ts";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";
import { withResyncHint } from "./profile-changes-expired.ts";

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
const env = {
  BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
  CI: "1",
  BIVROTHA_PROPERTY_ID: "p1",
  BIVROTHA_API_KEY: "bvk_x",
};
const body = {
  error: "cursor_expired",
  message: "changes before 2026-12-13T08:00:00Z were removed after 7 days; continue from after=40",
  resyncFrom: { after: "40", at: "2026-12-13T08:00:00Z" },
  retentionDays: 7,
};
const gone = (async () => ({
  ok: false,
  status: 410,
  headers: { get: () => "application/json" },
  text: async () => JSON.stringify(body),
})) as unknown as typeof fetch;

describe("profile changes with an expired cursor (PF-108)", () => {
  it("prints the 410 and what to do about it, with the cursor to continue from", async () => {
    const err: string[] = [];
    const code = await run(
      ["profile", "changes", "--after", "1", "--json", "--token", "t"],
      { out: () => undefined, err: (s) => void err.push(s) },
      { env, secrets: mem(), tty: false, fetch: gone },
    );
    expect(code).toBe(EXIT.ERROR);
    const text = err.join("");
    expect(text).toContain("cursor_expired");
    expect(text).toContain("continue from after=40");
    expect(text).toContain("bivrotha profile changes --after 40");
    expect(text).toContain("bivrotha profile export");
  });

  it("leaves every other error alone", () => {
    const other = new CliError("HTTP 403 server_only: nope", EXIT.AUTH);
    expect(withResyncHint(other)).toBe(other);
    const plain = new Error("boom");
    expect(withResyncHint(plain)).toBe(plain);
  });

  it("without a cursor in the message it says to start again", () => {
    const e = withResyncHint(new CliError("HTTP 410 cursor_expired: gone", EXIT.ERROR)) as CliError;
    expect(e.message).toContain("then start again without --after");
    expect(e.code).toBe(EXIT.ERROR);
  });
});
