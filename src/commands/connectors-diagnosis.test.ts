import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

function setup(token?: string) {
  const calls: { method: string; url: string; body?: unknown }[] = [];
  const f = async (url: string, init?: { method?: string; body?: string }) => {
    calls.push({
      method: init?.method ?? "GET",
      url,
      ...(init?.body ? { body: JSON.parse(init.body) } : {}),
    });
    const text = JSON.stringify({ wouldAccept: true, events: [] });
    return {
      ok: true,
      status: 200,
      headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
      text: async () => text,
    };
  };
  const out: string[] = [];
  const err: string[] = [];
  const go = (argv: string[]) =>
    run(
      [...argv, "--token", "t", "--org", "o1"],
      { out: (x) => void out.push(x), err: (x) => void err.push(x) },
      {
        env: {
          BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
          CI: "1",
          ...(token ? { BIVROTHA_CONNECTOR_API_TOKEN: token } : {}),
        },
        secrets: mem(),
        tty: false,
        fetch: f as unknown as typeof fetch,
      },
    );
  return { calls, out, err, go };
}

const sample = (name: string, text: string) => {
  const p = join(mkdtempSync(join(tmpdir(), "bv-conn-")), name);
  writeFileSync(p, text);
  return p;
};

describe("connectors test", () => {
  it("posts the sample bytes, the headers and the options to the dry run", async () => {
    const t = setup();
    const body = sample("form.txt", "type=signup&user=u1");
    const map = sample("map.json", '{"event_name":"$.type","subject":"$.user"}');
    const code = await t.go([
      "connectors",
      "test",
      "generic",
      "orders form",
      "--body",
      body,
      "--header=X-Event=signup",
      "--header=X-Timestamp=1700000000",
      "--content-type=application/x-www-form-urlencoded",
      "--check-signature",
      `--mapping=${map}`,
    ]);
    expect(code).toBe(EXIT.OK);
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0]?.method).toBe("POST");
    expect(new URL(t.calls[0]?.url ?? "").pathname).toBe(
      "/api/v1/connectors/generic/orders%20form/test",
    );
    expect(t.calls[0]?.body).toEqual({
      body: "type=signup&user=u1",
      headers: { "X-Event": "signup", "X-Timestamp": "1700000000" },
      contentType: "application/x-www-form-urlencoded",
      checkSignature: true,
      mapping: { event_name: "$.type", subject: "$.user" },
    });
  });

  it("reads --header Name=value too and sends nothing it was not given", async () => {
    const t = setup();
    const body = sample("a.json", '{"type":"x"}');
    await t.go(["connectors", "test", "generic", "k", "--body", body, "--header", "A=b"]);
    expect(t.calls[0]?.body).toEqual({ body: '{"type":"x"}', headers: { A: "b" } });
  });

  it("needs --body, a readable file and well formed headers", async () => {
    const t = setup();
    expect(await t.go(["connectors", "test", "generic", "k"])).toBe(EXIT.USAGE);
    expect(await t.go(["connectors", "test", "generic", "k", "--body", "/nonexistent/x"])).toBe(
      EXIT.USAGE,
    );
    const body = sample("a.json", "{}");
    expect(await t.go(["connectors", "test", "generic", "k", "--body", body, "--header=oops"])).toBe(
      EXIT.USAGE,
    );
    expect(t.calls).toHaveLength(0);
  });
});

describe("connectors stats", () => {
  it("reads the source's counters over --days", async () => {
    const t = setup();
    expect(await t.go(["connectors", "stats", "generic", "k", "--days", "30"])).toBe(EXIT.OK);
    const u = new URL(t.calls[0]?.url ?? "");
    expect(t.calls[0]?.method).toBe("GET");
    expect(u.pathname).toBe("/api/v1/connectors/generic/k/stats");
    expect(u.searchParams.get("days")).toBe("30");
  });

  it("leaves the other connectors verbs to the resource and to backfill", async () => {
    const t = setup();
    await t.go(["connectors", "list"]);
    expect(new URL(t.calls[0]?.url ?? "").pathname).toBe("/api/v1/connectors");
  });
});
