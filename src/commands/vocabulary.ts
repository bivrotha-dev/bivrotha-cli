import { has } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";

/** `schemas vocabulary install [version] [--merge]`: POST /schemas/vocabulary installs the standard event vocabulary into the org. */
export const command: Command = {
  names: ["schemas"],
  // every other `schemas ...` is the schemas resource
  when: (a) => a.pos[1] === "vocabulary" && a.pos[2] === "install",
  run: (e) =>
    client(e.ctx(), e.fetch).mgmt("POST", "schemas/vocabulary", {
      query: { version: e.args.pos[3], merge: has(e.args, "--merge") ? "true" : undefined },
    }),
};
