import { describe, expect, it } from "vitest";
import { adapters, type Ctx, type Item } from "./kinds.ts";
import { plan } from "./plan.ts";

const KEY = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEtdDTWpUI0YOxZqJ8p1W1vg1d3hoT3bngoUyrXVVbSF";
const bastion = { ssh_host: "bastion.example.com", ssh_user: "bv", ssh_host_key: KEY };

const ctxFor = (rows: unknown[]): Ctx => ({
  props: new Map(),
  call: async () => rows,
});

// IN-56: a file that asks for a generated login key is in sync once the connection exists; the key
// is made once, not on every apply.
describe("warehouse connections through an SSH bastion (IN-56)", () => {
  const desired = {
    name: "orders",
    driver: "postgres",
    config: { table: "events", ...bastion, ssh_generate_key: "true" },
    secrets: { dsn: "postgres://u:p@10.0.0.5/db?sslmode=require" },
  } as Item;
  const live = {
    id: "c1",
    name: "orders",
    driver: "postgres",
    config: { table: "events", ...bastion, ssh_public_key: `${KEY} bivrotha-orders` },
    secretKeys: ["dsn", "ssh_private_key"],
  };

  it("a generated key is not a difference", async () => {
    const seen = await adapters.warehouseConnections.list(ctxFor([live]), [desired]);
    expect(plan({ warehouseConnections: [desired] }, { warehouseConnections: seen })).toEqual([]);
  });

  it("a file with its own key is compared on its config as written", async () => {
    const own = { ...desired, config: { table: "events", ...bastion } } as Item;
    const seen = await adapters.warehouseConnections.list(ctxFor([live]), [own]);
    // the live connection carries a public key the file does not state: the connection is replaced
    expect(plan({ warehouseConnections: [own] }, { warehouseConnections: seen })).not.toEqual([]);
  });

  it("another bastion host replaces the connection", async () => {
    const moved = {
      ...desired,
      config: { ...(desired.config as object), ssh_host: "bastion2.example.com" },
    } as Item;
    const seen = await adapters.warehouseConnections.list(ctxFor([live]), [moved]);
    expect(plan({ warehouseConnections: [moved] }, { warehouseConnections: seen })).not.toEqual([]);
  });
});
