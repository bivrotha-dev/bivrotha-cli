import { aliasesOf, BUILTIN_ALIASES } from "../aliases.ts";
import { CliError, EXIT, need, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { readConfig, writeConfig } from "../ctx.ts";
import { findResource } from "../resources.ts";
import type { Env } from "./env.ts";

const USAGE = `bivrotha alias [list]
bivrotha alias set <name> "<command words>"
bivrotha alias rm <name>
  Your own short forms, kept in config.json (BIVROTHA_CONFIG_DIR). The first word of a command
  line is replaced: \`alias set ev "events tail --limit 20"\` makes \`bv ev\` run that.
  Built-in: ${Object.entries(BUILTIN_ALIASES)
    .map(([k, v]) => `${k} = ${v}`)
    .join(", ")}.
  A name that is already a command or a resource is refused.
Examples:
  bv alias set ev "events tail --limit 20"
  bv alias ls
  bv alias rm ev`;

function run(e: Env, all: readonly Command[]): unknown {
  const a = e.args;
  const sub = a.pos[1] ?? "list";
  const cfg = readConfig(e.dir);
  if (sub === "list" || sub === "ls")
    return [
      ...Object.entries(BUILTIN_ALIASES).map(([name, command]) => ({
        name,
        command,
        source: "built-in",
      })),
      ...Object.entries(aliasesOf(cfg)).map(([name, command]) => ({
        name,
        command,
        source: "user",
      })),
    ];
  const name = need(a, 2, USAGE);
  if (sub === "rm" || sub === "remove" || sub === "delete") {
    if (!cfg.aliases?.[name])
      throw new CliError(`no alias ${name}; \`bivrotha alias ls\` lists them`, EXIT.NOT_FOUND);
    delete cfg.aliases[name];
    writeConfig(e.dir, cfg);
    return { removed: name };
  }
  if (sub !== "set") throw usage(USAGE);
  const command = a.pos.slice(3).join(" ").trim();
  if (!command) throw usage(USAGE);
  if (!/^[A-Za-z][\w-]*$/.test(name))
    throw usage(`alias names are letters, digits, - and _: ${name}`);
  if (all.some((c) => c.names.includes(name)) || findResource(name) || name === "help")
    throw new CliError(`${name} is already a command; pick another name`, EXIT.USAGE);
  cfg.aliases = { ...cfg.aliases, [name]: command };
  writeConfig(e.dir, cfg);
  return { name, command };
}

export const command: Command = {
  names: ["alias"],
  summary: "your own short forms of commands: alias list|set|rm",
  help: { alias: USAGE },
  complete: { alias: ["list", "set", "rm"] },
  run,
};
