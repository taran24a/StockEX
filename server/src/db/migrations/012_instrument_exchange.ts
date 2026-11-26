import type { MigrationBuilder } from "node-pg-migrate";

export async function up(pgm: MigrationBuilder): Promise<void> {
  pgm.addColumns("instruments", {
    exchange: {
      type: "varchar(3)",
      notNull: true,
      default: "NSE",
      check: "exchange IN ('NSE', 'BSE')"
    },
    provider_symbol: { type: "varchar(32)" }
  });
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  pgm.dropColumn("instruments", "exchange");
  pgm.dropColumn("instruments", "provider_symbol");
}
