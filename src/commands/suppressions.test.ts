import { describe, expect, it } from "vitest";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";

const secrets: Secrets = {
  kind: "memory",
  get: () => undefined,
  set: () => undefined,
  delete: () => undefined,
};

function cli(answer: unknown) {
  const calls: { url: string; method: string; body?: unknown }[] = [];
  const f = async (url: string, init?: { method?: string; body?: unknown }) => {
    calls.push({ url, method: init?.method ?? "GET", body: init?.body });
    return {
      ok: true,
      status: 200,
      headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
      text: async () => JSON.stringify(answer),
    };
  };
  const io = { out: () => undefined, err: () => undefined };
  const bv = (argv: string[]) =>
    run(argv, io, {
      env: {
        BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
        CI: "1",
        BIVROTHA_TOKEN: "t",
        BIVROTHA_ORG: "o1",
      },
      secrets,
      tty: false,
      fetch: f as unknown as typeof fetch,
    });
  return { bv, calls };
}

describe("suppressions (AJ-27)", () => {
  it("adds subjects with a reason through PUT /suppressions/{channel}", async () => {
    const c = cli({ added: 1, removed: 0, unchanged: 0 });
    await c.bv(["suppressions", "add", "email", "ann@example.com", "--reason=legal", "-o", "json"]);
    const call = c.calls[0];
    expect(call?.method).toBe("PUT");
    expect(call?.url).toContain("/api/v1/suppressions/email");
    expect(JSON.parse(String(call?.body))).toEqual({
      add: [{ subject: "ann@example.com", reason: "legal" }],
    });
  });

  it("removes subjects and checks one", async () => {
    const c = cli({ removed: 1 });
    await c.bv(["suppressions", "remove", "sms", "+14155552671", "-o", "json"]);
    expect(JSON.parse(String(c.calls[0]?.body))).toEqual({ remove: ["+14155552671"] });
    await c.bv(["suppressions", "check", "sms", "+14155552671", "-o", "json"]);
    expect(c.calls[1]?.method).toBe("GET");
    expect(c.calls[1]?.url).toContain("/suppressions/sms/%2B14155552671");
  });
});
