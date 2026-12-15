import type { MigrationBuilder } from "node-pg-migrate";

// Simulated, one-shot price alerts attached to an item already in a user's watchlist.
export async function up(pgm: MigrationBuilder): Promise<void> {
  pgm.createTable("watchlist_price_alerts", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    watchlist_id: { type: "uuid", notNull: true },
    instrument_id: { type: "uuid", notNull: true },
    condition: { type: "varchar(8)", notNull: true, check: "condition IN ('above', 'below')" },
    target_price_paise: { type: "numeric(20,0)", notNull: true, check: "target_price_paise > 0" },
    enabled: { type: "boolean", notNull: true, default: true },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    triggered_at: { type: "timestamptz" },
    triggered_price_paise: { type: "numeric(20,0)", check: "triggered_price_paise IS NULL OR triggered_price_paise > 0" }
  });
  pgm.addConstraint("watchlist_price_alerts", "watchlist_price_alerts_item_fk", {
    foreignKeys: [{ columns: ["watchlist_id", "instrument_id"], references: "watchlist_items", onDelete: "CASCADE" }]
  });
  pgm.addConstraint("watchlist_price_alerts", "watchlist_price_alerts_trigger_state_check", {
    check: "(triggered_at IS NULL AND triggered_price_paise IS NULL) OR (triggered_at IS NOT NULL AND triggered_price_paise IS NOT NULL AND enabled = false)"
  });
  // A triggered alert is terminal. A user can re-arm by creating a new alert.
  pgm.createIndex("watchlist_price_alerts", ["instrument_id", "condition", "target_price_paise"], {
    name: "watchlist_price_alerts_enabled_threshold_idx",
    where: "enabled = true AND triggered_at IS NULL"
  });
  pgm.createIndex("watchlist_price_alerts", ["watchlist_id", { name: "created_at", sort: "DESC" }], {
    name: "watchlist_price_alerts_watchlist_created_idx"
  });
  pgm.createIndex("watchlist_price_alerts", ["watchlist_id", "instrument_id", "condition", "target_price_paise"], {
    name: "watchlist_price_alerts_active_unique",
    unique: true,
    where: "enabled = true AND triggered_at IS NULL"
  });
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(`
    DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM watchlist_price_alerts) THEN
        RAISE EXCEPTION 'Cannot roll back watchlist price alerts while alert data exists';
      END IF;
    END;
    $$;
  `);
  pgm.dropTable("watchlist_price_alerts");
}
