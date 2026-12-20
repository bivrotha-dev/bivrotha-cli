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

/** Answers every call with `body` and keeps what was asked. */
function fakeFetch(body: unknown) {
  const calls: { method: string; url: string }[] = [];
  const f = async (url: string, init?: { method?: string }) => {
    calls.push({ method: init?.method ?? "GET", url });
    return {
      ok: true,
      status: 200,
      headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
      text: async () => JSON.stringify(body),
    };
  };
  return { f: f as unknown as typeof fetch, calls };
}

const bv = (argv: string[], f: typeof fetch) =>
  run(
    [...argv, "--token", "t"],
    { out: () => {}, err: () => {} },
    {
      env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
      secrets: mem(),
      tty: false,
      fetch: f,
    },
  );

describe("aspects coverage (PF-56)", () => {
  it("reads the report with its filters", async () => {
    const { f, calls } = fakeFetch({ items: [], total: 0, nextCursor: null });
    expect(
      await bv(
        [
          "aspects",
          "coverage",
          "--domain",
          "demographics",
          "--held",
          "--min-profiles",
          "10",
          "--sort",
          "-profiles",
          "--json",
        ],
        f,
      ),
    ).toBe(EXIT.OK);
    const u = new URL(calls[0]?.url ?? "");
    expect(u.pathname).toBe("/api/v1/aspects/coverage");
    expect(u.searchParams.get("domain")).toBe("demographics");
    expect(u.searchParams.get("held")).toBe("true");
    expect(u.searchParams.get("minProfiles")).toBe("10");
    expect(u.searchParams.get("sort")).toBe("-profiles");
  });

  it("sends only the flags that are set", async () => {
    const { f, calls } = fakeFetch({ items: [], total: 0, nextCursor: null });
    await bv(["aspects", "coverage", "--json"], f);
    const u = new URL(calls[0]?.url ?? "");
    expect(u.searchParams.has("held")).toBe(false);
    expect(u.searchParams.has("domain")).toBe(false);
  });

  it("refresh queues a run", async () => {
    const { f, calls } = fakeFetch({ jobId: "j", status: "queued" });
    expect(await bv(["aspects", "coverage", "refresh", "--json"], f)).toBe(EXIT.OK);
    expect(calls[0]).toMatchObject({ method: "POST" });
    expect(new URL(calls[0]?.url ?? "").pathname).toBe("/api/v1/aspects/coverage/refresh");
  });

  it("refuses a bad --min-profiles before any call", async () => {
    const { f, calls } = fakeFetch({});
    expect(await bv(["aspects", "coverage", "--min-profiles", "many"], f)).not.toBe(EXIT.OK);
    expect(calls).toHaveLength(0);
  });
});
