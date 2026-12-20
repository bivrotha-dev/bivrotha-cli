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
const calls: { method: string; url: string; body?: unknown }[] = [];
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
    text: async () => JSON.stringify({ wouldNotMerge: 0 }),
  };
}) as unknown as typeof fetch;
const io = { out: () => undefined, err: () => undefined };
const env = {
  BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
  CI: "1",
  BIVROTHA_PROPERTY_ID: "p1",
  BIVROTHA_API_KEY: "bvk_x",
};
const bv = (argv: string[]) =>
  run([...argv, "--json", "--token", "t"], io, { env, secrets: mem(), tty: false, fetch: f });
const rulesFile = (rules: unknown) => {
  const p = join(mkdtempSync(join(tmpdir(), "bv-rules-")), "rules.json");
  writeFileSync(p, JSON.stringify(rules));
  return p;
};

describe("identity rules preview and reapply (EV-82)", () => {
  it("previews the rules of a file over the last days", async () => {
    calls.length = 0;
    const file = rulesFile({ priority: ["account_id"], limits: { property_id: 1 } });
    expect(await bv(["identity", "rules", "preview", "-f", file, "--days", "7"])).toBe(0);
    expect(calls[0]?.method).toBe("POST");
    expect(new URL(calls[0]?.url ?? "").pathname).toBe("/api/v1/identity/rules/preview");
    expect(calls[0]?.body).toEqual({
      priority: ["account_id"],
      limits: { property_id: 1 },
      days: 7,
    });
  });

  it("a preview needs a file with a priority", async () => {
    calls.length = 0;
    expect(await bv(["identity", "rules", "preview"])).toBe(EXIT.USAGE);
    expect(await bv(["identity", "rules", "preview", "-f", rulesFile({ limits: {} })])).toBe(
      EXIT.USAGE,
    );
    expect(calls).toHaveLength(0);
  });

  it("a re-apply only counts until --execute", async () => {
    calls.length = 0;
    expect(await bv(["identity", "rules", "reapply", "--days", "30"])).toBe(0);
    expect(calls[0]?.body).toEqual({ dryRun: true, days: 30 });
    expect(await bv(["identity", "rules", "reapply", "--execute", "--limit", "50"])).toBe(0);
    expect(new URL(calls[1]?.url ?? "").pathname).toBe("/api/v1/identity/rules/reapply");
    expect(calls[1]?.body).toEqual({ dryRun: false, limit: 50 });
  });

  it("checks the numbers before it sends anything", async () => {
    calls.length = 0;
    expect(await bv(["identity", "rules", "reapply", "--days", "0"])).toBe(EXIT.USAGE);
    expect(await bv(["identity", "rules", "reapply", "--limit", "10001"])).toBe(EXIT.USAGE);
    const file = rulesFile({ priority: [] });
    expect(await bv(["identity", "rules", "preview", "-f", file, "--days", "91"])).toBe(EXIT.USAGE);
    expect(calls).toHaveLength(0);
  });
});
