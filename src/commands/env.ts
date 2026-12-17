import type { Args } from "../args.ts";
import type { Ctx, Secrets } from "../ctx.ts";
import type { Fetch } from "../http.ts";

export interface IO {
  out(s: string): void;
  err(s: string): void;
  /** Interactive yes/no; absent when stdin is not a terminal (CLI-10: no prompts in scripts). */
  confirm?(question: string): Promise<boolean>;
  /** Interactive text input; absent when stdin is not a terminal. */
  prompt?(question: string, secret?: boolean): Promise<string>;
}

/** Everything a command needs, injectable for tests. */
export interface Env {
  io: IO;
  args: Args;
  env: Record<string, string | undefined>;
  /** Config directory (profiles, file credential fallback). */
  dir: string;
  fetch: Fetch;
  secrets: Secrets;
  tty: boolean;
  /** Piped stdin, read only by commands that accept it (login --with-token). */
  stdin?: string | undefined;
  /** Resolved context for this invocation (flags > env > profile). */
  ctx(): Ctx;
  /** Defaults-only context, for login before a profile exists. */
  baseCtx: Ctx;
}
