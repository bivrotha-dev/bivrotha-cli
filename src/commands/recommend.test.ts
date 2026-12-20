import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXIT } from "../args.ts";
import { run } from "../cli.ts";

function fakeFetch() {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  const f = async (url: string, init?: { body?: string }) => {
    const path = url.replace(/^https?:\/\/[^/]+/, "");
    calls.push({ path, body: JSON.parse(init?.body ?? "{}") });
    return {
      ok: true,
      status: 200,
      headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
      text: async () => JSON.stringify({ items: [] }),
    };
  };
  return { f: f as unknown as typeof fetch, calls };
}

const bv = (argv: string[], f: typeof fetch) => {
  const err: string[] = [];
  const code = run(
    [...argv, "--json", "--token", "t"],
    { out: () => {}, err: (s: string) => void err.push(s) },
    {
      env: {
        BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
        CI: "1",
        BIVROTHA_API_KEY: "bvk_x",
        BIVROTHA_PROPERTY_ID: "p",
      },
      secrets: { kind: "memory", get: () => undefined, set: () => {}, delete: () => {} },
      tty: false,
      fetch: f,
    },
  );
  return { code, err };
};

describe("recommend --scope / --preferences / --session", () => {
  const dir = join(tmpdir(), `bv-rec-${process.pid}`);
  mkdirSync(dir, { recursive: true });
  const session = join(dir, "session.json");
  const prefs = join(dir, "prefs.json");
  writeFileSync(session, JSON.stringify({ brands: ["nike"], persist: true }));
  writeFileSync(prefs, JSON.stringify({ brand: { mode: "lift", weight: 2 } }));

  it("merges the three flags into the request body", async () => {
    const { f, calls } = fakeFetch();
    const { code } = bv(
      [
        "recommend",
        "u1",
        "--catalog",
        "c",
        "--scope",
        "shop-1",
        "--session",
        `@${session}`,
        "--preferences",
        `@${prefs}`,
      ],
      f,
    );
    expect(await code).toBe(EXIT.OK);
    expect(calls[0]?.path).toContain("/v1/recommend");
    expect(calls[0]?.body).toMatchObject({
      subject: "u1",
      catalog: "c",
      scope: { owner: "shop-1" },
      session: { brands: ["nike"], persist: true },
      preferences: { brand: { mode: "lift", weight: 2 } },
    });
  });

  it("rejects unreadable JSON without a request", async () => {
    const { f, calls } = fakeFetch();
    const { code, err } = bv(["recommend", "u1", "--slot", "s", "--session", "{nope"], f);
    expect(await code).toBe(EXIT.USAGE);
    expect(err.join("")).toContain("--session must be JSON");
    expect(calls).toHaveLength(0);
  });
});
