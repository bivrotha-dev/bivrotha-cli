import {
  type Adapter,
  byName,
  type Ctx,
  connectionIds,
  enc,
  type Item,
  modelCreate,
  modelRemove,
  pid,
  rowsOf,
  without,
} from "./_lib.ts";

/** The API says `target: "catalog"` on a mapping that names a catalog (a catalog model is that target). */
const shorten = (i: Item): Item => {
  const m = i.mapping as Record<string, unknown> | undefined;
  return m && m.catalog && m.target === "catalog"
    ? { ...i, mapping: Object.fromEntries(Object.entries(m).filter(([k]) => k !== "target")) }
    : i;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * `connectionId` names a warehouse connection by its name (the id is the server's, different in every
 * org, so a file that moves between orgs cannot hold it) or, as before, by its uuid.
 */
async function withConnection(ctx: Ctx, d: Item): Promise<Item> {
  const ref = d.connectionId;
  if (typeof ref !== "string" || UUID.test(ref)) return d;
  const id = (await connectionIds(ctx)).get(ref);
  if (!id) throw new Error(`warehouseModels/${d.name}: no warehouse connection named "${ref}"`);
  return { ...d, connectionId: id };
}

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 190;

export const kind = {
  after: ["warehouseConnections"],
  key: byName,
  property: true,
  view: shorten,
  async list(ctx, desired) {
    const names = new Map([...(await connectionIds(ctx))].map(([n, id]) => [id, n]));
    // the connection by name, unless the file still names it by uuid (then it reads back as one)
    const byUuid = new Set(
      desired.filter((d) => UUID.test(String(d.connectionId))).map((d) => String(d.name)),
    );
    return rowsOf(await ctx.call("GET", "warehouse/models")).map((r) =>
      shorten({
        ...r,
        name: String(r.name),
        ...(r.connectionId && !byUuid.has(String(r.name))
          ? { connectionId: names.get(String(r.connectionId)) ?? r.connectionId }
          : {}),
      }),
    );
  },
  create: async (ctx, d) => modelCreate(ctx, await withConnection(ctx, d)),
  // PUT keeps the id and run history; the server resets the watermark only when keys change.
  async update(ctx, d0, l) {
    const d = await withConnection(ctx, d0);
    await ctx.call("PUT", `warehouse/models/${enc(String(l.id))}`, {
      ...without(d, "property", "id"),
      propertyId: pid(ctx, d),
    });
  },
  remove: modelRemove,
} satisfies Adapter;

/** JSON Schema of the `warehouseModels` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description: "Warehouse sync models. A change replaces the model.",
  items: {
    type: "object",
    required: ["name", "driver", "query", "primaryKey", "mapping"],
    anyOf: [
      {
        required: ["property"],
      },
      {
        required: ["propertyId"],
      },
    ],
    properties: {
      name: {
        type: "string",
        maxLength: 80,
      },
      property: {
        $ref: "#/$defs/propertyRef",
      },
      propertyId: {
        type: "string",
      },
      driver: {
        enum: ["postgres", "mysql", "bigquery", "snowflake", "databricks"],
      },
      connectionId: {
        type: "string",
        description:
          "A self-serve warehouse connection (warehouseConnections) with sealed credentials, by name (or by uuid).",
      },
      dsnEnv: {
        type: "string",
        pattern: "^BV_WH_[A-Z0-9_]+$",
        deprecated: true,
        description:
          "Deprecated operator-only env var; refused unless the operator enables it. Use connectionId.",
      },
      query: {
        type: "string",
        maxLength: 20000,
      },
      primaryKey: {
        type: "array",
        items: {
          type: "string",
        },
        minItems: 1,
      },
      watermarkColumn: {
        type: "string",
      },
      intervalSeconds: {
        type: "integer",
        minimum: 60,
        maximum: 604800,
      },
      mapping: {
        type: "object",
        properties: {
          subjectColumn: {
            type: "string",
          },
          accountColumn: {
            type: "string",
          },
          timeColumn: {
            type: "string",
          },
          eventPrefix: {
            type: "string",
            maxLength: 80,
          },
          purposes: {
            type: "array",
            minItems: 1,
            items: {
              $ref: "#/$defs/purpose",
            },
          },
          catalog: {
            type: "string",
            pattern: "^[a-z0-9][a-z0-9_-]{0,63}$",
            description:
              "Catalog source (REC-3): rows become items of this catalog (single primaryKey column = item id) instead of events.",
          },
          attributes: {
            type: "object",
            additionalProperties: {
              type: "string",
              pattern: "^[A-Za-z][A-Za-z0-9_.-]{0,79}$",
            },
            description:
              "Column to event attribute rename. When set, only the listed columns are sent, under the given names; when absent, every column is sent under its own name.",
          },
          schemaVersion: {
            type: "integer",
            minimum: 1,
            maximum: 1000000,
            description: "The schema version stamped on each event. Default 1.",
          },
          target: {
            enum: [
              "events",
              "traits",
              "preferences",
              "consent",
              "audience_members",
              "groups",
              "external_ids",
              "refunds",
              "catalog",
            ],
            description:
              "What the rows become: events (default), traits, preferences, consent, audience_members, groups, external_ids, refunds or catalog. Setting catalog means catalog.",
          },
          purposesColumn: {
            type: "string",
            description:
              "Column holding a row's purposes (JSON array, Postgres array or comma list); replaces purposes for that row.",
          },
          consentRefColumn: {
            type: "string",
            description:
              "Column holding the receipt id or notice version the row was collected under; sent as the event's consentRef.",
          },
          keyColumn: {
            type: "string",
            description:
              "preferences, long form: the column holding the preference key (with valueColumn).",
          },
          valueColumn: {
            type: "string",
            description: "preferences, long form: the column holding the value.",
          },
          audienceId: {
            type: "string",
            description:
              "audience_members: the static audience whose members the rows are (primaryKey is the subject column).",
          },
          groupColumn: {
            type: "string",
            description:
              "groups: the column holding the group id; the row's subject is a member of it.",
          },
          namespace: {
            type: "string",
            description:
              "external_ids: the namespace of every id of the model (or use namespaceColumn).",
          },
          namespaceColumn: {
            type: "string",
            description:
              "external_ids: the column holding each row's namespace (or use namespace).",
          },
          externalIdColumn: {
            type: "string",
            description:
              "external_ids: the column holding the other tool's id (primaryKey is this column, namespaceColumn first when set).",
          },
          orderIdColumn: {
            type: "string",
            description: "refunds: the column holding the order the refund belongs to.",
          },
          amountColumn: {
            type: "string",
            description:
              "refunds: the column holding the refunded amount; without a value the refund is full.",
          },
          currencyColumn: {
            type: "string",
            description: "refunds: the column holding the 3 letter currency code.",
          },
          noticeVersionColumn: {
            type: "string",
            description:
              "consent: the column holding the notice version the answer was given under.",
          },
          grantedAtColumn: {
            type: "string",
            description:
              "consent: the column holding when the answer was given. Default: the sync time.",
          },
          revokedColumn: {
            type: "string",
            description:
              "consent: a true value withdraws the row's purposes instead of granting them.",
          },
          allowMassRemoval: {
            type: "boolean",
            description:
              "external_ids and audience_members: apply a run that removes more than half of what the model wrote.",
          },
        },
        anyOf: [
          {
            required: ["catalog"],
          },
          {
            required: ["target"],
          },
          {
            required: ["subjectColumn", "purposes"],
          },
        ],
      },
    },
  },
};
