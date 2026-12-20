import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CliError, EXIT, need } from "../args.ts";
import type { Command } from "../command.ts";

/** The JSON Schemas of the machine output, bundled with the CLI (schema/<name>.v1.json). */
export const SCHEMA_NAMES = ["plan", "doctor", "validate"] as const;
const USAGE = `bivrotha schema-of ${SCHEMA_NAMES.join("|")}`;

/** The text of a bundled schema. */
export function bundledSchema(name: string): string {
  if (!(SCHEMA_NAMES as readonly string[]).includes(name))
    throw new CliError(
      `schema-of: unknown name "${name}" (${SCHEMA_NAMES.join(", ")})`,
      EXIT.USAGE,
    );
  const file = fileURLToPath(new URL(`../../schema/${name}.v1.json`, import.meta.url));
  if (!existsSync(file)) throw new CliError(`schema-of: ${file} is missing`, EXIT.ERROR);
  return readFileSync(file, "utf8");
}

export const command: Command = {
  names: ["schema-of"],
  summary: "print the JSON Schema of plan, doctor or config validate --json output",
  help: {
    "schema-of": `${USAGE}
  Prints the bundled JSON Schema (draft 2020-12) of \`plan --json\`, \`doctor --json\` or
  \`config validate --json\`. The same files are served at https://bivrotha.com/schemas/<name>.v1.json.
  Every document carries schemaVersion; fields are only added within version 1, a removal bumps it.`,
  },
  complete: { "schema-of": [...SCHEMA_NAMES] },
  run(e) {
    e.io.out(bundledSchema(need(e.args, 1, USAGE)));
    return EXIT.OK;
  },
};
