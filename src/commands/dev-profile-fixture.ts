import { existsSync, readFileSync } from "node:fs";
import { CliError, EXIT, has, str, usage } from "../args.ts";
import { parseText } from "../apply/load.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

export const DEV_FIXTURE_HELP = `bivrotha dev fixture put <subject> (--file profile.yaml | --preset cold|buyer|seller|buyer_and_seller|heavy)
bivrotha dev fixture list [--limit 50] [--subject <subject>]
bivrotha dev fixture rm <subject> | --all
  Test profiles (PF-123): store a whole profile document for a subject on a dev property, so a read of
  that subject answers from it with fixture: true and needs no events. Goes to PUT, GET and DELETE
  /v1/profiles/fixtures with your server key (bvk_ secret) and --property. A production property is refused (409).
  put: --file holds the profile (YAML or JSON; a "preset" key in it also works); --preset alone stores the preset as it is.
  heavy is 3,000 interests and 150 aspects. A property holds 2,000 test profiles of up to 1 MB each.
  rm --all removes every test profile of the property, with the preferences, features, audience members and group members they wrote.`;

/** `dev fixture put|list|rm` (PF-123). */
export async function devFixture(e: Env): Promise<unknown> {
  const a = e.args;
  const [, , verb, subject] = a.pos;
  const c = client(e.ctx(), e.fetch);
  if (verb === "put") {
    if (!subject) throw usage(DEV_FIXTURE_HELP);
    const file = str(a, "--file");
    const preset = str(a, "--preset");
    if ((file === undefined) === (preset === undefined))
      throw new CliError("dev fixture put takes --file or --preset, one of them", EXIT.USAGE);
    let profile: Record<string, unknown> = { preset };
    if (file !== undefined) {
      if (!existsSync(file)) throw new CliError(`no file ${file}`, EXIT.USAGE);
      const v = parseText(readFileSync(file, "utf8"));
      if (!v || typeof v !== "object" || Array.isArray(v))
        throw new CliError(`${file}: a profile is an object`, EXIT.USAGE);
      profile = v as Record<string, unknown>;
    }
    return c.edge("PUT", "v1/profiles/fixtures", { body: { subject, profile } });
  }
  if (verb === "list")
    return c.edge("GET", "v1/profiles/fixtures", {
      query: { subject: str(a, "--subject"), limit: str(a, "--limit") },
    });
  if (verb === "rm") {
    if (has(a, "--all") === (subject !== undefined)) throw usage(DEV_FIXTURE_HELP);
    return c.edge("DELETE", "v1/profiles/fixtures", {
      query: has(a, "--all") ? { all: "1" } : { subject },
    });
  }
  throw usage(DEV_FIXTURE_HELP);
}

export const command: Command = {
  names: ["dev"],
  when: (a) => a.pos[1] === "fixture",
  summary: "dev fixture: store whole test profiles on a dev property (put, list, rm)",
  help: { "dev fixture": DEV_FIXTURE_HELP },
  run: devFixture,
};
