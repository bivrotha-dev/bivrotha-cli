import type { Args } from "./args.ts";
import type { Env } from "./commands/env.ts";

/**
 * One CLI command. A file in commands/ exports `command` (one of these, or several when it holds a
 * family such as login/logout) and scripts/gen-index.mjs lists it in commands/index.generated.ts,
 * so adding a command edits no shared file.
 */
export interface Command {
  /** First words that select it (the name and its aliases). */
  names: string[];
  /**
   * Whether it takes these arguments. When it returns false the word goes to the management
   * resource of the same name (e.g. `preferences list`), as if the command did not exist.
   */
  when?(a: Args): boolean;
  /**
   * A number is the exit code; anything else is printed in the chosen output format.
   * `all` is every registered command (completion reads their `complete` trees).
   */
  run(e: Env, all: readonly Command[]): unknown;
  /** One line for the "More commands" block of `bivrotha --help`. */
  summary?: string;
  /** `bivrotha <topic> --help` texts this command adds, by topic. */
  help?: Record<string, string>;
  /** Sub-commands for shell completion, by command name. */
  complete?: Record<string, string[]>;
}
