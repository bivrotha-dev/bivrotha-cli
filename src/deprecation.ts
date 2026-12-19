/**
 * One-time warnings for deprecated symbols (DX-53). Every code is listed in sdk/deprecations.json
 * with the version it goes in and what to use instead; the policy is
 * https://bivrotha.com/docs/deprecation-policy. BIVROTHA_SILENCE_DEPRECATIONS=1 turns them off.
 */
const seen = new Set<string>();

/** Writes `message` (one line) the first time `code` is seen in this process. */
export function warnOnce(
  code: string,
  message: string,
  write: (s: string) => void,
  env: Record<string, string | undefined> = process.env,
): void {
  if (seen.has(code) || env.BIVROTHA_SILENCE_DEPRECATIONS === "1") return;
  seen.add(code);
  write(`${message}\n`);
}

/** `[bivrotha] BV-DEP-0008: net is deprecated since 0.2.0 and is removed in 0.6.0; use bivrotha (or bv). <link>` */
export const deprecationMessage = (
  code: string,
  symbol: string,
  since: string,
  removeIn: string,
  successor: string,
): string =>
  `[bivrotha] ${code}: ${symbol} is deprecated since ${since} and is removed in ${removeIn}; use ${successor}. https://bivrotha.com/docs/deprecation-policy#${code.toLowerCase()}`;

/** True when the process was started as `net`, the 0.1 binary name. */
export const startedAsNet = (script: string | undefined): boolean =>
  /(^|[\\/])net(\.js)?$/.test(script ?? "");

/** Writes the standard line once per code; the numbers are the ones of its sdk/deprecations.json entry. */
export const warnDeprecated = (
  code: string,
  symbol: string,
  since: string,
  removeIn: string,
  successor: string,
  write: (s: string) => void,
  env: Record<string, string | undefined> = process.env,
): void =>
  warnOnce(code, deprecationMessage(code, symbol, since, removeIn, successor), write, env);

/** BV-DEP-0008: `net` still works and prints this line (to stderr) when it is the name used. */
export function warnIfNet(
  script: string | undefined,
  write: (s: string) => void,
  env: Record<string, string | undefined> = process.env,
): void {
  if (startedAsNet(script))
    warnDeprecated("BV-DEP-0008", "net", "0.2.0", "0.6.0", "bivrotha (or bv)", write, env);
}
