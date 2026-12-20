import { has, need, str, usage } from "../args.ts";
import { readBody } from "../resources.ts";
import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 70;

const ROLLBACK =
  "bivrotha audiences rollback <id> <version> [--emit all|none] [--note text] [--dry-run]";
const OVERLAP = "bivrotha audiences overlap <id> <id> [<id>...]   (2 to 10 audiences)";
const FROM =
  "bivrotha audiences from-template <templateId> [--param key=value ...] [--name n --save]";
const CREATE =
  "bivrotha audiences create --template <templateId> --name <name> [--param key=value ...] [--description text]";
const RENAME = "bivrotha audiences rename <id> <name> [--note text] [--dry-run]";

/** `--param key=value` (repeatable), numbers kept as numbers. */
function params(given: string[]): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const kv of given) {
    const eq = kv.indexOf("=");
    if (eq < 1) throw usage(FROM);
    const v = kv.slice(eq + 1);
    out[kv.slice(0, eq)] = /^\d+$/.test(v) ? Number(v) : v;
  }
  return out;
}

export const resource: Resource = {
  name: "audiences",
  aliases: ["audience"],
  path: "audiences",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  getById: true,
  // PATCH: `update <id> --data '{"name":"New name"}'` changes only the fields sent
  update: "PATCH",
  switchQuery: { "--force": "force" },
  actions: { versions: ["GET", "versions"] },
  custom: {
    rollback: (c, a) => {
      const id = need(a, 2, ROLLBACK);
      const v = need(a, 3, ROLLBACK);
      const emit = str(a, "--emit");
      const note = str(a, "--note");
      return c.mgmt(
        "POST",
        `audiences/${encodeURIComponent(id)}/versions/${encodeURIComponent(v)}/activate`,
        {
          query: has(a, "--dry-run") ? { dryRun: "1" } : {},
          body: { orgId: c.ctx.org, ...(emit ? { emit } : {}), ...(note ? { note } : {}) },
        },
      );
    },
    overlap: (c, a) => {
      const ids = a.pos.slice(2);
      if (ids.length < 2 || ids.length > 10) throw usage(OVERLAP);
      return c.mgmt("POST", "audiences/overlap", { body: { orgId: c.ctx.org, ids } });
    },
    // `create --template <id> --name n [--param k=v ...]` saves the audience a template builds; without
    // --template it is the plain create of a definition from --data or --file
    create: (c, a) => {
      const t = str(a, "--template");
      if (t === undefined) return c.mgmt("POST", "audiences", { query: {}, body: readBody(a) });
      const name = str(a, "--name");
      if (!name) throw usage(CREATE);
      const description = str(a, "--description");
      return c.mgmt("POST", `audiences/templates/${encodeURIComponent(t)}`, {
        body: {
          orgId: c.ctx.org,
          params: params(a.all.get("--param") ?? []),
          name,
          ...(description ? { description } : {}),
          save: true,
        },
      });
    },
    // a rename is a PATCH of the name alone: the definition stays as it is
    rename: (c, a) => {
      const id = need(a, 2, RENAME);
      const name = need(a, 3, RENAME);
      const note = str(a, "--note");
      return c.mgmt("PATCH", `audiences/${encodeURIComponent(id)}`, {
        query: has(a, "--dry-run") ? { dryRun: "1" } : {},
        body: { name, ...(note ? { note } : {}) },
      });
    },
    templates: (c, a) => {
      const vertical = str(a, "--vertical");
      return c.mgmt("GET", "audiences/templates", { query: vertical ? { vertical } : {} });
    },
    "from-template": (c, a) => {
      const t = need(a, 2, FROM);
      const name = str(a, "--name");
      return c.mgmt("POST", `audiences/templates/${encodeURIComponent(t)}`, {
        body: {
          orgId: c.ctx.org,
          params: params(a.all.get("--param") ?? []),
          ...(name ? { name } : {}),
          ...(has(a, "--save") ? { save: true } : {}),
        },
      });
    },
  },
  note:
    "versions <id> lists the saved versions; rollback <id> <version> puts one back as a new version; overlap <id> <id>... compares audiences; rename <id> <name> changes the name and nothing else; templates [--vertical saas|ecommerce|any] lists the 11 templates, from-template <templateId> builds one and create --template <templateId> --name n --param k=v saves one; delete <id> --force deletes an audience something still uses. " +
    "a preference rule's key is a standard key (size, sizes, brand, category, price_band, price_bands, condition, locale, channel_*, not_interested, hidden_brands, topics, paused_until) or a declared custom key (bivrotha preference-definitions list), optionally followed by a path into the value (price_band.max, sizes.shoes); an unknown key is a 422",
};
