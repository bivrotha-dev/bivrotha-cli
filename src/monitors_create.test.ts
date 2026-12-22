import { describe, expect, it } from "vitest";
import { parseArgs } from "./args.ts";
import type { Client } from "./http.ts";
import { RESOURCES, runResource } from "./resources.ts";

const defined = <T>(v: T | null | undefined): T => v as T;

describe("monitors create (OP-85)", () => {
  const create = async (argv: string[]) => {
    const calls: unknown[][] = [];
    const c = { ctx: { org: "o1" }, mgmt: async (...a: unknown[]) => calls.push(a) };
    const r = RESOURCES.find((x) => x.name === "monitors");
    await runResource(
      c as unknown as Client,
      defined(r),
      parseArgs(["monitors", "create", ...argv]),
    );
    return calls[0];
  };

  it("builds a silent monitor on a source from flags", async () => {
    expect(
      await create([
        "--name=backend",
        "--source=2c3b8d3e-0d54-4d59-8c0a-3a9d4a1d1a11",
        "--silent-minutes=10",
        "--to=ops@example.com,https://chat.example.com/hook",
      ]),
    ).toEqual([
      "POST",
      "analytics/monitors",
      {
        query: {},
        body: {
          orgId: "o1",
          name: "backend",
          target: { type: "source", sourceId: "2c3b8d3e-0d54-4d59-8c0a-3a9d4a1d1a11" },
          silentMinutes: 10,
          rule: "silent",
          channels: [
            { kind: "email", to: "ops@example.com" },
            { kind: "webhook", url: "https://chat.example.com/hook" },
          ],
        },
      },
    ]);
  });

  it("keeps --data working, takes a window in minutes and refuses two targets", async () => {
    const data = '{"name":"n","event":"signup","channels":[{"kind":"email","to":"a@b.co"}]}';
    const sent = (await create(["--data", data, "--window=15"]))?.[2] as {
      body: Record<string, unknown>;
    };
    expect(sent.body).toMatchObject({ event: "signup", windowMinutes: 15 });
    const two = create(["--name=n", "--event=a", "--key=b", "--to=a@b.co"]);
    await expect(two).rejects.toThrow(/usage/);
    const hours = create(["--name=n", "--source=s", "--active-hours=x", "--to=a@b.co"]);
    await expect(hours).rejects.toThrow(/usage/);
  });
});
