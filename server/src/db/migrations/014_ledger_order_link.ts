import type { MigrationBuilder } from "node-pg-migrate";

// Additive only: links reservation and release ledger rows to the order that caused them,
// so order investigation does not need to infer the link. Existing rows keep a NULL order_id.
export async function up(pgm: MigrationBuilder): Promise<void> {
  pgm.addColumns("ledger_entries", {
    order_id: { type: "uuid", references: "orders", onDelete: "SET NULL" }
  });
  pgm.createIndex("ledger_entries", ["order_id"], {
    name: "ledger_entries_order_idx",
    where: "order_id IS NOT NULL"
  });
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  pgm.dropIndex("ledger_entries", ["order_id"], { name: "ledger_entries_order_idx" });
  pgm.dropColumns("ledger_entries", ["order_id"]);
}
