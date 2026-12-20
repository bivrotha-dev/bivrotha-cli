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
const urls: { method: string; url: string }[] = [];
const f = (async (url: string, init?: { method?: string }) => {
  urls.push({ method: init?.method ?? "GET", url });
  return {
    ok: true,
    status: 200,
    headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
    text: async () => JSON.stringify({ vocabulary: "1.2.0", events: [] }),
  };
}) as unknown as typeof fetch;
const io = { out: () => undefined, err: () => undefined };
const bv = (argv: string[]) =>
  run([...argv, "--json", "--token", "t", "--org", "o1"], io, {
    env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
    secrets: mem(),
    tty: false,
    fetch: f,
  });

describe("schemas vocabulary install (EV-47)", () => {
  it("--pack installs one named pack and --merge still adds missing fields", async () => {
    expect(await bv(["schemas", "vocabulary", "install", "--pack", "marketplace", "--merge"])).toBe(
      EXIT.OK,
    );
    const u = new URL(urls[0]?.url ?? "");
    expect(urls[0]?.method).toBe("POST");
    expect(u.pathname).toBe("/api/v1/schemas/vocabulary");
    expect(u.searchParams.get("pack")).toBe("marketplace");
    expect(u.searchParams.get("merge")).toBe("true");
  });

  it("without --pack every event is installed", async () => {
    urls.length = 0;
    expect(await bv(["schemas", "vocabulary", "install", "v1"])).toBe(EXIT.OK);
    const u = new URL(urls[0]?.url ?? "");
    expect(u.searchParams.get("version")).toBe("v1");
    expect(u.searchParams.has("pack")).toBe(false);
  });
});
