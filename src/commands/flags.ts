import type { Command } from "../command.ts";
import { runFlags } from "../flags.ts";
import { client } from "../http.ts";
import { findResource, runResource } from "../resources.ts";
import { flagsEval } from "./lookup.ts";

/** flags and experiments: eval, plain CRUD through the resource table, the rest through flags.ts. */
export const command: Command = {
  names: ["flags", "flag", "experiments"],
  run(e) {
    const a = e.args;
    const cmd = a.pos[0] === "experiments" ? "experiments" : "flags";
    if (cmd !== "experiments" && a.pos[1] === "eval") return flagsEval(e);
    // Plain CRUD (and the experiment design verbs) go through the resource table.
    const fancy =
      cmd === "experiments"
        ? ["list", "results", "start", "stop"]
        : ["list", "get", "kill", "history", "stats", "copy"];
    if (!fancy.includes(a.pos[1] ?? "")) {
      const res = findResource(cmd);
      if (res) return runResource(client(e.ctx(), e.fetch), res, a, e.io.out);
    }
    // flag CRUD, kill switch and experiments (flags.ts) take the raw argument list
    const ctx = e.ctx();
    const argv = [
      ...a.pos.slice(1),
      ...[...a.flags].flatMap(([k, v]) => (v === true ? [k] : [k, v])),
    ];
    return runFlags(cmd, argv, e.io, {
      base: ctx.apiUrl,
      token: ctx.token,
      org: ctx.org,
      http: e.fetch,
    });
  },
};
