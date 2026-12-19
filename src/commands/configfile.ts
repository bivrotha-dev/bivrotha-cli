import { readFileSync, writeFileSync } from "node:fs";
import { problemAnnotations } from "../apply/annotations.ts";
import { KINDS } from "../apply/kinds.ts";
import { formatProblem, validateConfig } from "../apply/validate.ts";
import { FILE_KEYS, formatYaml, ParseError } from "../apply/yaml.ts";
import { CliError, EXIT, has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { annotate, explicitMode, githubFormat, render } from "../output.ts";
import type { Env } from "./env.ts";

/** `--var k=v` pairs of the command line. */
export function varsOf(e: Env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const kv of e.args.all.get("--var") ?? []) {
    const i = kv.indexOf("=");
    if (i < 1) throw usage(`--var ${kv}: expected name=value`);
    out[kv.slice(0, i)] = kv.slice(i + 1);
  }
  return out;
}

/** `config validate`: every problem of a config file, offline. */
async function validate(e: Env): Promise<number> {
  const a = e.args;
  const file = need(
    a,
    2,
    "bivrotha config validate <file> [--env e] [--var k=v]... [--allow-outside] [--json]",
  );
  const problems = await validateConfig(file, {
    env: str(a, "--env"),
    vars: varsOf(e),
    allowOutside: has(a, "--allow-outside"),
    onWarning: (m) => e.io.err(`warning: ${m}\n`),
  });
  const mode = explicitMode(a);
  if (githubFormat(str(a, "--format"))) e.io.out(annotate(problemAnnotations(problems, file)));
  else if (mode && mode !== "table")
    e.io.out(
      render(
        mode === "csv" ? problems : { schemaVersion: 1, ok: !problems.length, problems },
        mode,
      ),
    );
  else {
    for (const p of problems) e.io.err(`${formatProblem(p)}\n`);
    if (!problems.length) e.io.out("ok\n");
    else e.io.err(`${problems.length} problem(s)\n`);
  }
  return problems.length ? EXIT.INVALID : EXIT.OK;
}

/** `config fmt`: the file in canonical form. */
function fmt(e: Env): number {
  const a = e.args;
  const file = need(a, 2, "bivrotha config fmt <file> [--check] [--write]");
  if (has(a, "--check") && has(a, "--write"))
    throw usage("config fmt: use --check or --write, not both");
  const text = readFileSync(file, "utf8");
  let out: string;
  try {
    if (text.trimStart().startsWith("{")) {
      const doc = JSON.parse(text) as Record<string, unknown>;
      const rank = (k: string) => {
        const f = FILE_KEYS.indexOf(k);
        if (f >= 0) return f;
        const n = (KINDS as readonly string[]).indexOf(k);
        return n >= 0 ? FILE_KEYS.length + n : Number.POSITIVE_INFINITY;
      };
      const keys = Object.keys(doc)
        .map((k, i) => ({ k, i }))
        .sort((x, y) => (rank(x.k) === rank(y.k) ? x.i - y.i : rank(x.k) < rank(y.k) ? -1 : 1));
      out = `${JSON.stringify(Object.fromEntries(keys.map(({ k }) => [k, doc[k]])), null, 2)}\n`;
    } else out = formatYaml(text, KINDS);
  } catch (err) {
    if (err instanceof ParseError)
      throw new CliError(`${file}:${err.line}:${err.col}: ${err.reason}`, EXIT.INVALID);
    throw err;
  }
  const same = out === text;
  if (has(a, "--check")) {
    if (!same) e.io.err(`${file} would be reformatted: run bivrotha config fmt ${file} --write\n`);
    return same ? EXIT.OK : EXIT.ERROR;
  }
  if (has(a, "--write")) {
    if (!same) writeFileSync(file, out);
    e.io.err(same ? `${file} is already formatted\n` : `formatted ${file}\n`);
    return EXIT.OK;
  }
  e.io.out(out);
  return EXIT.OK;
}

export const command: Command = {
  names: ["config"],
  help: {
    config: `bivrotha config validate <file> [--env e] [--var k=v]... [--allow-outside] [--json] [--format github]
  Check a config file (and its includes) without the network: syntax, the JSON Schema, each kind's
  own rules, secret references, and names that point at other items of the file. One line per problem:
  file:line:col path message. Exit 5 on problems. --json gives {schemaVersion, ok, problems: [{file,path,line,col,message,rule}]}
  (csv stays one row per problem). --format github prints one ::error annotation per problem.
bivrotha config fmt <file> [--check] [--write]
  Canonical form: top-level keys in apply order, 2-space indent, one blank line between keys.
  Comments, anchors and quoting are kept. Prints the result; --write rewrites the file, --check
  exits 1 when the file would change. A pre-commit hook: bivrotha config fmt bivrotha.yaml --check`,
  },
  complete: { config: ["validate", "fmt"] },
  async run(e) {
    const sub = e.args.pos[1];
    if (sub === "validate") return validate(e);
    if (sub === "fmt") return fmt(e);
    throw usage("bivrotha config validate|fmt <file>");
  },
};
