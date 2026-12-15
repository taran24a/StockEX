import type { MigrationBuilder } from "node-pg-migrate";

// Phase D risk guardian. Additive only: three optional limits (NULL means "no limit") and a partial
// unique index so a monitoring alert is recorded at most once per account, alert type, subject and day.
export async function up(pgm: MigrationBuilder): Promise<void> {
  pgm.addColumns("risk_rules", {
    max_position_quantity: {
      type: "numeric(20,0)",
      check: "max_position_quantity IS NULL OR max_position_quantity > 0"
    },
    max_daily_loss: {
      type: "numeric(20,0)",
      check: "max_daily_loss IS NULL OR max_daily_loss > 0"
    },
    max_drawdown_pct: {
      type: "numeric(5,2)",
      check: "max_drawdown_pct IS NULL OR (max_drawdown_pct > 0 AND max_drawdown_pct <= 100)"
    }
  });
  pgm.sql(`
    CREATE UNIQUE INDEX risk_alerts_monitoring_daily_unique
    ON risk_alerts (account_id, alert_type, (details->>'subject'), (details->>'day'))
    WHERE details ? 'day'
  `);
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  pgm.sql("DROP INDEX IF EXISTS risk_alerts_monitoring_daily_unique");
  pgm.dropColumns("risk_rules", ["max_position_quantity", "max_daily_loss", "max_drawdown_pct"]);
}
