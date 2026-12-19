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

/** Answers every call with `body` and records method, url and headers. */
function fakeFetch(body: unknown) {
  const calls: { method: string; url: URL; headers: Record<string, string> }[] = [];
  const f = async (url: string, init?: { method?: string; headers?: Record<string, string> }) => {
    calls.push({ method: init?.method ?? "GET", url: new URL(url), headers: init?.headers ?? {} });
    return {
      ok: true,
      status: 200,
      headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
      text: async () => JSON.stringify(body),
    };
  };
  return { f: f as unknown as typeof fetch, calls };
}

const bv = (argv: string[], f: typeof fetch) => {
  const out: string[] = [];
  const err: string[] = [];
  const code = run(
    [...argv, "--token", "t"],
    { out: (s: string) => void out.push(s), err: (s: string) => void err.push(s) },
    {
      env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
      secrets: mem(),
      tty: false,
      fetch: f,
    },
  );
  return { code, out, err };
};

describe("history and revert", () => {
  it("lists the versions of a flag by its full name, percent-encoded in one segment", async () => {
    const { f, calls } = fakeFetch({ items: [], nextCursor: null });
    expect(await bv(["history", "flags", "p1/checkout", "--json"], f).code).toBe(EXIT.OK);
    expect(calls[0]?.method).toBe("GET");
    expect(calls[0]?.url.pathname).toBe("/api/v1/versions/flags/p1%2Fcheckout");
  });

  it("prefixes a bare flag key with --property, and refuses without one", async () => {
    const { f, calls } = fakeFetch({ items: [] });
    expect(await bv(["history", "flags", "checkout", "--property", "p1", "--json"], f).code).toBe(
      EXIT.OK,
    );
    expect(calls[0]?.url.pathname).toBe("/api/v1/versions/flags/p1%2Fcheckout");
    const none = fakeFetch({ items: [] });
    const r = bv(["history", "flags", "checkout"], none.f);
    expect(await r.code).toBe(EXIT.USAGE);
    expect(r.err.join("")).toContain("--property");
    expect(none.calls).toHaveLength(0);
    // revert asks the same
    expect(await bv(["revert", "flags", "checkout", "2"], none.f).code).toBe(EXIT.USAGE);
  });

  it("reads one version, with the diff against another", async () => {
    const { f, calls } = fakeFetch({ version: 3 });
    expect(await bv(["history", "destinations", "d1", "3", "--diff=2", "--json"], f).code).toBe(
      EXIT.OK,
    );
    expect(calls[0]?.url.pathname).toBe("/api/v1/versions/destinations/d1/3");
    expect(calls[0]?.url.searchParams.get("diff")).toBe("2");
    expect(await bv(["history", "destinations", "d1", "x"], f).code).toBe(EXIT.USAGE);
  });

  it("reverts with a POST and sends the approval and the environment confirmation", async () => {
    const { f, calls } = fakeFetch({ version: 4, revertedTo: 2, changed: true });
    const code = await bv(
      ["revert", "consent", "default", "2", "--approval", "a-1", "--confirm-env", "prod", "--json"],
      f,
    ).code;
    expect(code).toBe(EXIT.OK);
    expect(calls[0]?.method).toBe("POST");
    expect(calls[0]?.url.pathname).toBe("/api/v1/versions/consent/default/2/revert");
    expect(calls[0]?.headers["x-config-approval"]).toBe("a-1");
    expect(calls[0]?.headers["x-confirm-environment"]).toBe("prod");
    expect(await bv(["revert", "consent", "default", "0"], f).code).toBe(EXIT.USAGE);
  });
});
