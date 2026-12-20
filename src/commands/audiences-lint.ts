import { readFile } from "node:fs/promises";
import { CliError, EXIT, has, need, usage } from "../args.ts";
import type { Command } from "../command.ts";
import type { Env } from "./env.ts";

export const LINT_HELP = `bivrotha audiences lint <file> [--strict]
  Reads an audience definition (a JSON file holding the definition, or an audience with a
  \`definition\`) and warns about rules that read an absent value in a way people often do not mean:
  in a definition that is not \`absent: "unknown"\` (the stored default of audiences saved before
  MK-103), \`ne\` and \`not_in\` on a trait or preference match people who never had the trait, and
  \`not\` around a trait or preference condition matches them too. Nothing is sent to the server.
  Fix: add \`"if_absent": false\` to the condition, write \`not\` of \`exists\` / \`unknown\` explicitly, or
  send \`"absent": "unknown"\`. --strict exits 1 when there is a warning.`;

interface Warn {
  path: string;
  message: string;
}
type Json = Record<string, unknown>;

const VALUE_LEAVES = ["trait", "preference"];
const NEGATIVE = ["ne", "neq", "not_in"];

/** The warnings for one definition; none when it is `absent: unknown` (nothing is true for a missing value there). */
export function lintDefinition(def: Json): Warn[] {
  if (def.absent === "unknown") return [];
  const out: Warn[] = [];
  const walk = (n: Json, at: string, underNot: boolean) => {
    if (n.op === "leaf") {
      const p = (n.predicate ?? {}) as Json;
      if (!VALUE_LEAVES.includes(String(p.type)) || p.if_absent !== undefined) return;
      const op = String(p.op);
      if (NEGATIVE.includes(op))
        out.push({
          path: at,
          message: `${p.type} ${String(p.path ?? p.key)} ${op} matches people who have no value; add if_absent: false, or send absent: "unknown".`,
        });
      else if (underNot && !["exists", "not_exists", "known", "unknown"].includes(op))
        out.push({
          path: at,
          message: `not around ${p.type} ${String(p.path ?? p.key)} ${op} matches people who have no value; add if_absent to the condition or test exists first.`,
        });
    } else if (n.op === "not") walk(n.child as Json, `${at}.child`, true);
    else
      for (const [i, c] of ((n.children as Json[]) ?? []).entries())
        walk(c, `${at}.children.${i}`, underNot);
  };
  if (def.root) walk(def.root as Json, "root", false);
  return out;
}

/** `bivrotha audiences lint <file>`. */
export async function lint(e: Env): Promise<unknown> {
  const file = need(e.args, 2, "bivrotha audiences lint <file>");
  let doc: Json;
  try {
    doc = JSON.parse(await readFile(file, "utf8")) as Json;
  } catch (err) {
    throw new CliError(`${file}: ${(err as Error).message}`, EXIT.USAGE);
  }
  const def = (doc.definition ?? doc) as Json;
  if (!def || typeof def !== "object" || !("root" in def)) throw usage(LINT_HELP);
  const warnings = lintDefinition(def);
  if (has(e.args, "--strict") && warnings.length) {
    e.io.out(`${JSON.stringify({ file, warnings }, null, 2)}\n`);
    return 1;
  }
  return { file, absent: def.absent ?? "match_ne", warnings };
}

export const command: Command = {
  names: ["audiences", "audience"],
  when: (a) => a.pos[1] === "lint",
  run: lint,
  summary: "audiences lint: warn about rules that match people with no value",
  help: { "audiences lint": LINT_HELP },
  complete: { audiences: ["lint"] },
};
