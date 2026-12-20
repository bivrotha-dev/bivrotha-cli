import { type Args, CliError, EXIT, str, usage } from "../args.ts";
import type { Client } from "../http.ts";
import { readBody } from "../resources.ts";

/** `30d` is 30 days; the link lives at most a year. */
function days(v: string): number {
  const m = /^(\d{1,3})d?$/.exec(v);
  const n = m ? Number(m[1]) : 0;
  if (n < 1 || n > 365) throw new CliError(`--expires takes 1d to 365d, not "${v}"`, EXIT.USAGE);
  return n;
}

/**
 * `share <id> [--bind key=value ...] [--k-min n] [--expires 30d] [--label text] [--data json]`: a
 * public link, bound when it has a bind, a floor or a label. The flags are merged over `--data`.
 * `--bind touchId=srv_42` fixes a key (group, propertyId, touchType, touchId); repeat it for more.
 */
export const share =
  (path: "reports" | "dashboards") =>
  (c: Client, a: Args): Promise<unknown> => {
    const id = a.pos[2];
    if (!id)
      throw usage(
        `bivrotha ${path} share <id> [--bind key=value] [--k-min n] [--expires 30d] [--label text]`,
      );
    const body: Record<string, unknown> = { orgId: c.ctx.org, ...readBody(a) };
    const pairs = a.all.get("--bind") ?? [];
    if (pairs.length) {
      const bind: Record<string, unknown> = { ...(body.bind as object | undefined) };
      for (const p of pairs) {
        const i = p.indexOf("=");
        if (i < 1 || i === p.length - 1)
          throw usage("--bind takes key=value, e.g. --bind group=store-1");
        bind[p.slice(0, i)] = p.slice(i + 1);
      }
      body.bind = bind;
    }
    const k = str(a, "--k-min");
    if (k !== undefined) {
      const n = Number(k);
      if (!Number.isInteger(n) || n < 5 || n > 1000)
        throw new CliError("--k-min takes a whole number from 5 to 1000", EXIT.USAGE);
      body.kMin = n;
    }
    const e = str(a, "--expires");
    if (e !== undefined) body.expiresInDays = days(e);
    const l = str(a, "--label");
    if (l !== undefined) body.label = l;
    return c.mgmt("POST", `analytics/${path}/${encodeURIComponent(id)}/share`, { query: {}, body });
  };
