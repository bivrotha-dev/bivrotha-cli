import { readFileSync } from "node:fs";
import { type Args, usage } from "./args.ts";

/** Hosts a function destination may reach: 1 to 5 exact hostnames (https only, no IPs, no wildcards). */
const MAX_HOSTS = 5;
const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

/**
 * IN-96: `-f function.js --allowed-host api.vendor.example [--allowed-host ...]` is the body field
 * `function: {source, allowedHosts}` of a function destination or of a preview. Empty when neither flag is given.
 */
export function functionBody(a: Args): Record<string, unknown> {
  const file = a.flags.get("-f");
  const hosts = a.all.get("--allowed-host") ?? [];
  if (file === undefined && !hosts.length) return {};
  if (typeof file !== "string")
    throw usage(
      "-f <function.js> --allowed-host <host> (-f needs the file of the function's source)",
    );
  if (!hosts.length)
    throw usage(
      "--allowed-host <host> (repeat it, 1 to 5 hosts): the function may only reach the hosts you list",
    );
  if (hosts.length > MAX_HOSTS) throw usage(`--allowed-host: at most ${MAX_HOSTS} hosts`);
  for (const h of hosts)
    if (!HOST.test(h))
      throw usage(
        `--allowed-host ${h}: an exact hostname (no scheme, port, path, IP address or wildcard)`,
      );
  let source: string;
  try {
    source = readFileSync(file, "utf8");
  } catch (e) {
    throw usage(`-f ${file}: ${(e as Error).message}`);
  }
  if (!source.trim()) throw usage(`-f ${file} is empty`);
  return { function: { source, allowedHosts: hosts.map((h) => h.toLowerCase()) } };
}
