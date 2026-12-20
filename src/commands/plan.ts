import { runConfig } from "../apply/command.ts";
import type { Command } from "../command.ts";
import type { Ctx } from "../ctx.ts";

/** plan, apply, approval and drift: config as code (apply/command.ts). */
export const command: Command = {
  names: ["plan", "apply", "approval", "drift"],
  complete: { drift: ["--env", "--exit-code", "--json"] },
  run(e) {
    const a = e.args;
    // the CLI profile supplies api, token and org unless flags or env do
    // --env here names a config environment overlay, which the profile may not know: fall back to env/flags
    let ctx: Partial<Ctx> = {};
    try {
      ctx = e.ctx();
    } catch {}
    const argv = [...a.pos.slice(1), ...[...a.all].flatMap(([k, vs]) => vs.flatMap((v) => [k, v]))];
    for (const [k, v] of a.flags) if (v === true) argv.push(k);
    return runConfig(a.pos[0] ?? "", argv, e.io, {
      ...(ctx.apiUrl ? { base: ctx.apiUrl } : {}),
      token: ctx.token,
      org: ctx.org,
    });
  },
};
