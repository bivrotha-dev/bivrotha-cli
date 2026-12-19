import { CliError, EXIT, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { outputMode } from "../output.ts";
import { lookupRule, RULES, ruleRow } from "../rules.ts";

const USAGE = `bivrotha rules [code] [--kind=rule|reason|error] [--origin=edge|engine]
  Every rule and reason code the edge returns (fields[].rule, receipt and fate reason): where it
  comes from, whether a retry can help, what to do, and one sentence of advice. Works offline from
  the list bundled with this CLI; GET <edge>/v1/rules is the same list.
  bivrotha rules schema:unknown_schema    one code (composite forms too: bot:ua:curl/)
  bivrotha rules --kind=reason            the reasons only`;

/** `rules [code]`: the rule and reason registry (EV-35). */
export const command: Command = {
  names: ["rules"],
  summary: "what a rule or reason code means and what to do [code]",
  help: { rules: USAGE },
  run(e) {
    const a = e.args;
    const code = a.pos[1];
    if (code) {
      const r = lookupRule(code);
      if (!r)
        throw new CliError(
          `${code}: not in the registry. New codes are additive: treat it as informational (action none) and see the list with \`bivrotha rules\`.`,
          EXIT.NOT_FOUND,
        );
      return outputMode(a) === "table" ? { ...ruleRow(r), appliesTo: r.appliesTo.join(",") } : r;
    }
    const kind = str(a, "--kind");
    const origin = str(a, "--origin");
    for (const [flag, v, ok] of [
      ["--kind", kind, ["rule", "reason", "error"]],
      ["--origin", origin, ["edge", "engine"]],
    ] as const)
      if (v && !(ok as readonly string[]).includes(v)) throw usage(`${flag} takes ${ok.join("|")}`);
    const rules = RULES.filter(
      (r) => (!kind || r.kind === kind) && (!origin || r.origin === origin),
    );
    return outputMode(a) === "table" ? rules.map(ruleRow) : { rules };
  },
};
