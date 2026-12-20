import { describe, expect, it } from "vitest";
import { parseArgs } from "./args.ts";
import { resolveCtx } from "./ctx.ts";
import { client, LIST_ACCEPT } from "./http.ts";
import { pages } from "./resources.ts";

describe("list envelope (DX-87)", () => {
  const ctx = resolveCtx(parseArgs([]), { BIVROTHA_TOKEN: "t" }, { profiles: {} });
  const seen: { url: string; accept?: string | undefined }[] = [];
  const reply = (bodies: unknown[]) =>
    (async (u: string, init: { headers: Record<string, string> }) => {
      seen.push({ url: u, accept: init.headers.accept });
      return new Response(JSON.stringify(bodies.shift()), {
        headers: { "content-type": "application/vnd.bivrotha.list+json" },
      });
    }) as unknown as typeof fetch;

  it("sends the Accept header on a list GET only", async () => {
    seen.length = 0;
    const c = client(ctx, reply([{ items: [] }, { items: [] }, {}]));
    await c.mgmt("GET", "flags", { list: true });
    await c.mgmt("GET", "flags/f");
    await c.mgmt("POST", "flags", { list: true, body: {} });
    expect(seen.map((s) => s.accept)).toEqual([LIST_ACCEPT, undefined, undefined]);
  });

  it("pages follows nextCursor of the envelope", async () => {
    seen.length = 0;
    const c = client(
      ctx,
      reply([
        { items: [1], total: 2, nextCursor: "c1" },
        { items: [2], total: 2, nextCursor: null },
      ]),
    );
    const out: unknown[] = [];
    for await (const x of pages(c, "flags", { sort: "key" })) out.push(x);
    expect(out).toEqual([1, 2]);
    expect(seen.map((s) => s.accept)).toEqual([LIST_ACCEPT, LIST_ACCEPT]);
    expect(seen[1]?.url).toContain("cursor=c1");
  });
});
