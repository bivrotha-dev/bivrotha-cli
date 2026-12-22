import { CliError, EXIT, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";
import { init } from "./init.ts";

const QUICKSTART = `bivrotha quickstart [--property id] [--env dev] [--no-install] [--timeout 30]
  \`init\` (detect the framework, create a property and a key, write the env file, install the SDK,
  write the snippet, send a test event), then waits until the edge has the event and says what it
  did with it. Exit 1 when the event does not show up within --timeout seconds (default 30).
Examples:
  bv quickstart
  bv quickstart --property prp_456 --no-install`;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** `quickstart`: init, then wait for the test event to arrive. */
async function quickstart(e: Env): Promise<number> {
  let sent: { id: string; c: ReturnType<typeof client> } | undefined;
  const code = await init(e, (id, c) => {
    sent = { id, c };
  });
  if (code !== EXIT.OK || !sent) return code;
  const seconds = Number(str(e.args, "--timeout") ?? 30);
  if (!Number.isFinite(seconds) || seconds < 0) throw usage(QUICKSTART);
  const until = Date.now() + seconds * 1000;
  for (;;) {
    try {
      const fate = (await sent.c.edge("GET", `v1/events/${encodeURIComponent(sent.id)}`)) as {
        status?: string;
      } | null;
      if (fate?.status) {
        e.io.err(`The test event arrived: ${fate.status} (${sent.id}).\n`);
        return EXIT.OK;
      }
    } catch {
      // not stored yet: ask again until the time is up
    }
    if (Date.now() >= until) break;
    await sleep(Math.min(1000, Math.max(0, until - Date.now())));
  }
  e.io.err(
    `The test event ${sent.id} did not show up within ${seconds}s. Run \`bivrotha doctor\` to see why.\n`,
  );
  return EXIT.ERROR;
}

const SIZE = `bivrotha audience size <name|id>
  The current size of one audience, with its id and name.
Examples:
  bv audience size vip
  bv audiences size 0193f0c2 --json`;

/** `audience size <name|id>`: one audience's size. */
async function audienceSize(e: Env): Promise<unknown> {
  const want = e.args.pos[2];
  if (!want) throw usage(SIZE);
  const c = client(e.ctx(), e.fetch);
  const res = (await c.mgmt("GET", "audiences")) as unknown;
  const rows = (Array.isArray(res) ? res : ((res as { items?: unknown[] })?.items ?? [])) as {
    id?: string;
    name?: string;
    size?: number | null;
  }[];
  const hit = rows.find((r) => r.id === want) ?? rows.find((r) => r.name === want);
  if (!hit?.id)
    throw new CliError(`no audience ${want}; \`bivrotha audiences ls\` lists them`, EXIT.NOT_FOUND);
  const full = (await c.mgmt("GET", `audiences/${encodeURIComponent(hit.id)}`)) as {
    size?: number | null;
  } | null;
  return { id: hit.id, name: hit.name, size: full?.size ?? hit.size ?? null };
}

export const command: Command[] = [
  {
    names: ["quickstart"],
    summary: "init, then wait until the test event arrives",
    help: { quickstart: QUICKSTART },
    run: quickstart,
  },
  {
    names: ["audience", "audiences"],
    when: (a) => a.pos[1] === "size",
    help: { "audience size": SIZE },
    complete: { audience: ["members", "history", "size"] },
    run: audienceSize,
  },
];
