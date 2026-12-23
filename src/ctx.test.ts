import { describe, expect, it } from "vitest";
import { apiFrom } from "./apply/command.ts";
import { parseArgs } from "./args.ts";
import { run } from "./cli.ts";
import { runDoctor } from "./commands/doctor.ts";
import { resolveCtx } from "./ctx.ts";

const reply = (body: unknown) => ({
  ok: true,
  status: 200,
  headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
  text: async () => JSON.stringify(body),
});

const ctxOf = (env: Record<string, string>, argv: string[] = []) =>
  resolveCtx(parseArgs(argv), env, { profiles: {} });

describe("token variables (DX-8)", () => {
  it("reads BIVROTHA_TOKEN, then BIVROTHA_API_TOKEN, then NET_API_TOKEN", () => {
    const all = { BIVROTHA_TOKEN: "a", BIVROTHA_API_TOKEN: "b", NET_API_TOKEN: "c" };
    expect(ctxOf(all).token).toBe("a");
    expect(ctxOf({ BIVROTHA_API_TOKEN: "b", NET_API_TOKEN: "c" }).token).toBe("b");
    expect(ctxOf({ NET_API_TOKEN: "c" }).token).toBe("c");
    // an empty variable does not count as set
    expect(ctxOf({ BIVROTHA_TOKEN: "", BIVROTHA_API_TOKEN: "b" }).token).toBe("b");
  });

  it("warns once for each deprecated name, none for the current one", () => {
    expect(ctxOf({ BIVROTHA_TOKEN: "a" }).warnings).toEqual([]);
    expect(ctxOf({ BIVROTHA_API_TOKEN: "b" }).warnings).toEqual([
      "BIVROTHA_API_TOKEN is deprecated; use BIVROTHA_TOKEN",
    ]);
    expect(ctxOf({ NET_API_TOKEN: "c" }).warnings).toEqual([
      "NET_API_TOKEN is deprecated; use BIVROTHA_TOKEN",
    ]);
  });

  it("a flag beats every variable, and the source says which one was used", () => {
    expect(ctxOf({ BIVROTHA_TOKEN: "a" }, ["--token", "f"])).toMatchObject({
      token: "f",
      tokenSource: "flag (--token)",
    });
    expect(ctxOf({ BIVROTHA_API_TOKEN: "b" }).tokenSource).toBe("environment (BIVROTHA_API_TOKEN)");
    expect(ctxOf({}).tokenSource).toBeUndefined();
  });

  it("BIVROTHA_API_TOKEN alone authenticates `whoami` and prints the warning on stderr", async () => {
    const seen: string[] = [];
    const f = (async (_url: string, init?: { headers?: Record<string, string> }) => {
      seen.push(init?.headers?.authorization ?? "");
      return reply([]);
    }) as unknown as typeof fetch;
    const out: string[] = [];
    const err: string[] = [];
    const code = await run(
      ["whoami", "--json"],
      { out: (s) => void out.push(s), err: (s) => void err.push(s) },
      {
        env: { BIVROTHA_TOKEN: "", BIVROTHA_API_TOKEN: "bvr_secret_9" },
        dir: "/nonexistent",
        fetch: f,
      },
    );
    expect(code).toBe(0);
    expect(seen).toEqual(["Bearer bvr_secret_9"]);
    expect(err.join("")).toContain("BIVROTHA_API_TOKEN is deprecated; use BIVROTHA_TOKEN");
    expect(out.join("")).not.toContain("bvr_secret_9");
  });

  it("`whoami` without a token exits 3", async () => {
    const code = await run(
      ["whoami"],
      { out: () => undefined, err: () => undefined },
      { env: {}, dir: "/nonexistent" },
    );
    expect(code).toBe(3);
  });
});

describe("doctor storage check (DX-57)", () => {
  const f = (async () => reply([])) as unknown as typeof fetch;
  const ctx = { ...ctxOf({ BIVROTHA_TOKEN: "t" }), property: undefined };
  const storage = async (kind: string) => {
    const checks = await runDoctor(ctx, f, { roundTripMs: 10, storage: kind });
    return checks.find((c) => c.check === "storage");
  };

  it("warns when the token sits in a plain file", async () => {
    expect((await storage("file /h/.config/bivrotha/credentials.json"))?.status).toBe("warn");
  });
  it("passes for an encrypted store, and is absent when the token came from the environment", async () => {
    expect((await storage("Windows DPAPI (C:\\u\\credentials.dpapi.json)"))?.status).toBe("pass");
    expect((await runDoctor(ctx, f, { roundTripMs: 10 })).some((c) => c.check === "storage")).toBe(
      false,
    );
  });
});

describe("credential prefix (DX-11)", () => {
  it.each(["bvk_x", "bvp_x"])("refuses %s as the management token", (t) => {
    expect(() => ctxOf({ BIVROTHA_TOKEN: t })).toThrowError(/not_a_management_token/);
    expect(() => ctxOf({}, ["--token", t])).toThrowError(/not_a_management_token/);
  });

  it("never prints the token", () => {
    expect(() => ctxOf({ BIVROTHA_TOKEN: "bvk_topsecret" })).toThrowError(
      expect.objectContaining({ message: expect.not.stringContaining("topsecret") }),
    );
  });

  it("accepts a bvpat_ token and an OAuth access token", () => {
    expect(ctxOf({ BIVROTHA_TOKEN: "bvpat_x" }).token).toBe("bvpat_x");
    expect(ctxOf({ BIVROTHA_TOKEN: "eyJhbGciOi.x.y" }).token).toBe("eyJhbGciOi.x.y");
  });

  it("a bvk_ secret is still fine as the property key", () => {
    expect(ctxOf({ BIVROTHA_API_KEY: "bvk_x" }).apiKey).toBe("bvk_x");
  });
});

describe("--api with or without /api/v1 (MK-1)", () => {
  const host = "https://api.test";
  it.each([host, `${host}/`, `${host}/api/v1`, `${host}/api/v1/`])("%s is one base", (url) => {
    expect(ctxOf({}, ["--api", url]).apiUrl).toBe(host);
    expect(ctxOf({ BIVROTHA_API_URL: url }).apiUrl).toBe(host);
    expect(apiFrom(["--api", url], {}).base).toBe(host);
  });
});
