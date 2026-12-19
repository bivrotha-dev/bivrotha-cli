import { describe, expect, it } from "vitest";
import { EXIT } from "../args.ts";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";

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
const calls: { method: string; url: string; body?: Record<string, unknown> }[] = [];
const f = (async (url: string, init?: { method?: string; body?: string }) => {
  calls.push({
    method: init?.method ?? "GET",
    url,
    ...(init?.body ? { body: JSON.parse(init.body) } : {}),
  });
  return {
    ok: true,
    status: 200,
    headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
    text: async () => "{}",
  };
}) as unknown as typeof fetch;
const out: string[] = [];
const io = { out: (s: string) => void out.push(s), err: () => undefined };
const env = { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1", BIVROTHA_ORG: "o1" };
const bv = (argv: string[]) =>
  run([...argv, "--json", "--token", "t"], io, { env, secrets: mem(), tty: false, fetch: f });
const last = () => {
  const c = calls.at(-1);
  return { ...c, url: new URL(c?.url ?? "http://x") };
};

describe("consent resolve, groups and settings versions (CS-7, CS-8, CS-9)", () => {
  it("resolve sends the place and the signals", async () => {
    const argv = ["consent", "resolve", "--country", "CA", "--subdivision", "QC", "--gpc"];
    expect(await bv(argv)).toBe(0);
    expect(last().method).toBe("GET");
    expect(last().url.pathname).toBe("/api/v1/consent/settings/resolve");
    expect(Object.fromEntries(last().url.searchParams)).toMatchObject({
      country: "CA",
      subdivision: "QC",
      gpc: "1",
    });
    expect(last().url.searchParams.has("dnt")).toBe(false);
  });

  it("resolve needs a country", async () => {
    expect(await bv(["consent", "resolve"])).toBe(EXIT.USAGE);
  });

  it("groups list reads the region groups", async () => {
    expect(await bv(["consent", "groups", "list"])).toBe(0);
    expect(last().url.pathname).toBe("/api/v1/consent/region-groups");
  });

  it("settings history, show and activate use the version routes", async () => {
    expect(await bv(["consent", "settings", "history", "--property", "p1"])).toBe(0);
    expect(last().url.pathname).toBe("/api/v1/consent/settings/versions");
    expect(last().url.searchParams.get("propertyId")).toBe("p1");
    expect(await bv(["consent", "settings", "show", "3", "--diff=2"])).toBe(0);
    expect(last().url.pathname).toBe("/api/v1/consent/settings/versions/3");
    expect(last().url.searchParams.get("diff")).toBe("2");
    expect(
      await bv(["consent", "settings", "activate", "3", "--note", "undo", "--if-version", "5"]),
    ).toBe(0);
    expect(last().method).toBe("POST");
    expect(last().url.pathname).toBe("/api/v1/consent/settings/versions/3/activate");
    expect(last().body).toMatchObject({ propertyId: null, note: "undo", ifVersion: 5 });
  });

  it("activate --dry-run only asks for the impact", async () => {
    expect(await bv(["consent", "settings", "activate", "2", "--dry-run"])).toBe(0);
    expect(last().url.searchParams.get("dryRun")).toBe("1");
  });

  it("a version is a whole number", async () => {
    expect(await bv(["consent", "settings", "show", "x"])).toBe(EXIT.USAGE);
  });
});
