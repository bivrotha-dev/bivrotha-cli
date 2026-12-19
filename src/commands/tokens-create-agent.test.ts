import { describe, expect, it } from "vitest";
import { EXIT, parseArgs } from "../args.ts";
import { agentTokenBody } from "./tokens-create-agent.ts";

const P1 = "11111111-1111-4111-8111-111111111111";
const body = (...argv: string[]) => agentTokenBody(parseArgs(argv));

describe("tokens create-agent", () => {
  it("maps the flags onto the POST /agents/tokens body", () => {
    expect(
      body(
        "tokens",
        "create-agent",
        "dbg",
        "--property",
        P1,
        "--environment",
        "dev",
        "--redact",
        "pii",
        "--rpm",
        "30",
        "--read-only",
        "--scopes",
        "profiles:read, events:read",
      ),
    ).toEqual({
      name: "dbg",
      propertyId: P1,
      environment: "dev",
      redact: "pii",
      requestsPerMinute: 30,
      readOnly: true,
      scopes: ["profiles:read", "events:read"],
    });
  });
  it("needs a name and refuses bad values", () => {
    for (const argv of [
      ["tokens", "create-agent"],
      ["tokens", "create-agent", "x", "--rpm", "601"],
      ["tokens", "create-agent", "x", "--rpm", "0"],
      ["tokens", "create-agent", "x", "--redact", "all"],
      ["tokens", "create-agent", "x", "--environment", "live"],
    ])
      expect(() => body(...argv)).toThrow(expect.objectContaining({ code: EXIT.USAGE }));
  });
});
