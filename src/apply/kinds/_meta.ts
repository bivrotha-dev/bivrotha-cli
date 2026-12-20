import type { Item } from "./_lib.ts";

/**
 * Labels and descriptions on every kind (DX-67): the API-11 resource kind each existing config kind
 * keeps them under, and where its `{id}` comes from when it is not the live row's `id`. kinds.ts merges
 * this into the adapters; a kind added later declares `metaKind` in its own file instead. Kinds with no
 * API-11 kind (the per-property documents with no row of their own, the org singletons) take none.
 */
export const META: Record<
  string,
  {
    metaKind: string;
    metaId?: (live: Item) => string;
    metaFields?: readonly ("labels" | "description")[];
  }
> = {
  properties: { metaKind: "properties" },
  audiences: { metaKind: "audiences" },
  schemas: { metaKind: "schemas" },
  transformations: { metaKind: "transformations", metaId: (l) => l.name },
  flags: {
    metaKind: "flags",
    metaId: (l) => `${String(l.propertyId)}/${l.name}`,
  },
  experiments: { metaKind: "experiments" },
  journeys: { metaKind: "journeys" },
  predictions: { metaKind: "predictions", metaId: (l) => l.name },
  connectors: { metaKind: "connectors", metaId: (l) => String(l.sourceKey) },
  // the schema already has its own description
  catalog: { metaKind: "catalogs", metaId: (l) => l.name, metaFields: ["labels"] },
  destinations: { metaKind: "destinations" },
  computedTraits: { metaKind: "computed-traits", metaId: (l) => String(l.id ?? l.traitId) },
  warehouseConnections: { metaKind: "warehouse-connections" },
  warehouseExports: { metaKind: "warehouse-exports" },
  monitors: { metaKind: "monitors" },
  retention: { metaKind: "retention-policies" },
  sdkConfig: { metaKind: "sdk-configs", metaId: (l) => String(l.propertyId) },
};
