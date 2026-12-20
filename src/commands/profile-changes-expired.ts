import { CliError } from "../args.ts";

/**
 * PF-108: a change-feed cursor older than the 7 days kept is a 410 `cursor_expired` whose message ends
 * with `continue from after=<n>`. Say what to do about it: read the people again, then continue.
 * Any other error comes back unchanged.
 */
export function withResyncHint(err: unknown): unknown {
  if (!(err instanceof CliError) || !err.message.includes("cursor_expired")) return err;
  const after = /continue from after=(\d+)/.exec(err.message)?.[1];
  const next = after
    ? `then continue with: bivrotha profile changes --after ${after}`
    : "then start again without --after";
  return new CliError(
    `${err.message}\nchanges after that cursor were removed. Read the people you follow again (bivrotha profile get <subject>, or bivrotha profile export), ${next}`,
    err.code,
    err.retryAfter,
  );
}
