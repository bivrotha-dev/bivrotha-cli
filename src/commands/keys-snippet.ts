import { has, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import { findResource, runResource } from "../resources.ts";
import type { Env } from "./env.ts";
import { detect, envVars, snippet } from "./init.ts";

const USAGE = `bivrotha keys create --snippet [--property id] [--data '{...}']
  Creates the key like \`keys create\` and adds the code to paste for the framework found in the
  current directory and the variables to set, so one command goes from nothing to working code.`;

/** `keys create --snippet`: the new key plus the snippet and env names for this project. */
async function run(e: Env): Promise<unknown> {
  const r = findResource("keys");
  if (!r) throw usage(USAGE);
  const ctx = e.ctx();
  const key = (await runResource(client(ctx, e.fetch), r, e.args)) as Record<string, unknown>;
  const d = detect(".");
  const s = snippet(d, ctx.edgeUrl);
  return {
    ...key,
    framework: d.framework,
    envFile: d.envFile,
    env: envVars(d),
    file: s.file,
    snippet: s.code,
  };
}

export const command: Command = {
  names: ["keys", "key"],
  when: (a) => a.pos[1] === "create" && has(a, "--snippet"),
  summary: "create a key and print the code to paste: keys create --snippet",
  help: {},
  run,
};
