import type { Args } from "../args.ts";

/**
 * `--allowed-ips a,b` (or repeated): the source addresses a token is pinned to, as the `allowedIps`
 * body field. `--allowed-ips ""` sends an empty list (anywhere). Absent: nothing is sent.
 */
export const allowedIpsFlag = (a: Args): Record<string, unknown> => {
  const v = a.all.get("--allowed-ips");
  return v ? { allowedIps: v.flatMap((x) => x.split(/[\s,]+/)).filter(Boolean) } : {};
};
