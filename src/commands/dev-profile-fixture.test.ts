import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { parseArgs } from "../args.ts";
import { devFixture } from "./dev-profile-fixture.ts";
import type { Env } from "./env.ts";

function env(argv: string[]) {
  const calls: { method: string; url: string; body?: unknown }[] = [];
  const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({
      method: init?.method ?? "GET",
      url: String(url),
      ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
    });
    return Response.json({ written: 1 });
  });
  const e = {
    args: parseArgs(argv),
    fetch,
    ctx: () => ({
      apiUrl: "http://a",
      edgeUrl: "http://e",
      token: "tok",
      property: "prop_1",
      apiKey: "bvk_x",
      dryRun: false,
    }),
    io: { out: () => {}, err: () => {} },
  } as unknown as Env;
  return { e, calls };
}

describe("dev fixture (PF-123)", () => {
  it("stores a preset or a file as the profile of a subject", async () => {
    const a = env(["dev", "fixture", "put", "account:u1", "--preset", "buyer"]);
    await devFixture(a.e);
    expect(a.calls[0]).toMatchObject({
      method: "PUT",
      url: "http://e/v1/profiles/fixtures",
      body: { subject: "account:u1", profile: { preset: "buyer" } },
    });
    const f = join(tmpdir(), `fixture-${process.pid}.json`);
    writeFileSync(f, JSON.stringify({ preset: "cold", traits: { plan: "pro" } }));
    const b = env(["dev", "fixture", "put", "account:u2", "--file", f]);
    await devFixture(b.e);
    expect(b.calls[0]?.body).toEqual({
      subject: "account:u2",
      profile: { preset: "cold", traits: { plan: "pro" } },
    });
  });

  it("needs exactly one of --file and --preset", async () => {
    await expect(devFixture(env(["dev", "fixture", "put", "u1"]).e)).rejects.toMatchObject({
      code: 2,
    });
    await expect(
      devFixture(env(["dev", "fixture", "put", "u1", "--preset", "cold", "--file", "x"]).e),
    ).rejects.toMatchObject({ code: 2 });
  });

  it("lists, and removes one or all", async () => {
    const l = env(["dev", "fixture", "list", "--limit", "5"]);
    await devFixture(l.e);
    expect(l.calls[0]).toMatchObject({
      method: "GET",
      url: "http://e/v1/profiles/fixtures?limit=5",
    });
    const one = env(["dev", "fixture", "rm", "account:u1"]);
    await devFixture(one.e);
    expect(one.calls[0]).toMatchObject({
      method: "DELETE",
      url: "http://e/v1/profiles/fixtures?subject=account%3Au1",
    });
    const all = env(["dev", "fixture", "rm", "--all"]);
    await devFixture(all.e);
    expect(all.calls[0]?.url).toBe("http://e/v1/profiles/fixtures?all=1");
    await expect(devFixture(env(["dev", "fixture", "rm"]).e)).rejects.toMatchObject({ code: 2 });
    await expect(devFixture(env(["dev", "fixture", "rm", "u1", "--all"]).e)).rejects.toMatchObject({
      code: 2,
    });
  });
});
