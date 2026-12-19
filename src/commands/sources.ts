import { type Args, has, str } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import { readBody } from "../resources.ts";

const FLAGS = ["--kind", "--origins", "--app-ids", "--tags"];
const list = (a: Args, flag: string) => {
  const v = str(a, flag);
  return v === undefined
    ? undefined
    : v
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
};

/** The POST /sources body: --data/--file/--name as for any resource, then the flags over it. */
export function sourceBody(a: Args, property?: string): Record<string, unknown> {
  const body: Record<string, unknown> = { ...readBody(a) };
  const set = (k: string, v: unknown) => {
    if (v !== undefined) body[k] = v;
  };
  set("kind", str(a, "--kind"));
  set("allowedOrigins", list(a, "--origins"));
  set("appIds", list(a, "--app-ids"));
  set("tags", list(a, "--tags"));
  if (body.propertyId === undefined) set("propertyId", property);
  return body;
}

/**
 * `sources create` with flags: `--kind public --property <id> --origins a.com --app-ids com.example.app`.
 * Every other `sources ...` (and a create with only --data) is the sources resource.
 */
export const command: Command = {
  names: ["sources", "source"],
  when: (a) => a.pos[1] === "create" && has(a, ...FLAGS),
  run: (e) => {
    const ctx = e.ctx();
    return client(ctx, e.fetch).mgmt("POST", "sources", { body: sourceBody(e.args, ctx.property) });
  },
};
