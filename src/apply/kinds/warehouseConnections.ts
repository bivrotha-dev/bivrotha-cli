import { type Adapter, enc, type Item, rest, without } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 180;

// WH-1: encrypted, self-serve warehouse connections; credentials go in by ${env:...} reference.
// Secret values are sealed server-side and never listed back, so only driver and config are compared.
const base = rest("warehouse/connections", {
  compare: ["driver", "config"],
  writeOnly: ["secrets"],
  // PUT /{id} only rotates secrets; a driver or config change replaces the connection
  // (the API refuses the delete with 409 while a model or export still uses it).
  async update(ctx, d, l) {
    await ctx.call("DELETE", `warehouse/connections/${enc(String(l.id))}`);
    await ctx.call("POST", "warehouse/connections", without(d, "property"));
  },
});

// IN-56: `ssh_generate_key: "true"` asks for a login key the platform makes; the live connection keeps
// the public key as `ssh_public_key` and no `ssh_generate_key`. For a file that asks for a generated
// key the live config is shown the way the file states it, so an applied file is in sync (a key is
// made once, not on every apply).
export const kind = {
  ...base,
  async list(ctx, desired) {
    const live = await base.list(ctx, desired);
    const asks = (d: Item) => (d.config as Record<string, string> | undefined)?.ssh_generate_key;
    const generated = new Set(desired.filter((d) => asks(d) === "true").map((d) => d.name));
    return live.map((l) => {
      const cfg = l.config as Record<string, string> | undefined;
      if (!generated.has(l.name) || !cfg?.ssh_public_key) return l;
      const { ssh_public_key: _key, ...rest } = cfg;
      return { ...l, config: { ...rest, ssh_generate_key: "true" } };
    });
  },
} satisfies Adapter;

/** JSON Schema of the `warehouseConnections` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Encrypted warehouse connections (WH-1). Secret values only by reference; they are sealed server-side and never read back, so only driver and config are compared. A driver or config change replaces the connection.",
  items: {
    type: "object",
    required: ["name", "driver", "secrets"],
    additionalProperties: false,
    properties: {
      name: {
        type: "string",
        minLength: 1,
        maxLength: 80,
      },
      driver: {
        enum: ["postgres", "mysql", "bigquery", "snowflake", "databricks", "s3", "gcs", "azure"],
      },
      config: {
        type: "object",
        description:
          'Non-secret settings (bucket, region, project, dataset, warehouse...). A postgres or mysql connection to a database that is not public goes through an SSH bastion: ssh_host, ssh_port (default 22), ssh_user, ssh_host_key (the bastion\'s pinned public host key) and the secret ssh_private_key, or ssh_generate_key: "true" to have the platform make the login key (read its public key from `sshTunnel.publicKey`).',
        additionalProperties: {
          type: "string",
          maxLength: 512,
        },
      },
      secrets: {
        type: "object",
        description: `Secret name -> \${env:...} / \${file:...} / \${vault:...} reference.`,
        additionalProperties: {
          $ref: "#/$defs/secretRef",
        },
      },
    },
  },
};
