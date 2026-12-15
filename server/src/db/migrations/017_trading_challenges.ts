import type { MigrationBuilder } from "node-pg-migrate";

export async function up(pgm: MigrationBuilder): Promise<void> {
  pgm.createTable("trading_challenges", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    name: { type: "varchar(80)", notNull: true, check: "length(trim(name)) >= 3" },
    description: { type: "varchar(500)", notNull: true, default: "" },
    starts_at: { type: "timestamptz", notNull: true },
    ends_at: { type: "timestamptz", notNull: true },
    activated_at: { type: "timestamptz" },
    completed_at: { type: "timestamptz" },
    status: { type: "varchar(12)", notNull: true, default: "scheduled", check: "status IN ('scheduled', 'active', 'completed')" },
    created_by: { type: "uuid", notNull: true, references: "users", onDelete: "RESTRICT" },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") }
  });
  pgm.addConstraint("trading_challenges", "trading_challenges_time_check", { check: "ends_at > starts_at" });
  pgm.createIndex("trading_challenges", ["status", "starts_at", "ends_at"], { name: "trading_challenges_schedule_idx" });

  pgm.createTable("trading_challenge_entries", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    challenge_id: { type: "uuid", notNull: true, references: "trading_challenges", onDelete: "CASCADE" },
    account_id: { type: "uuid", notNull: true, references: "accounts", onDelete: "CASCADE" },
    joined_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    starting_equity_paise: { type: "numeric(20,0)", check: "starting_equity_paise IS NULL OR starting_equity_paise >= 0" },
    peak_equity_paise: { type: "numeric(20,0)", check: "peak_equity_paise IS NULL OR peak_equity_paise >= 0" },
    current_equity_paise: { type: "numeric(20,0)", check: "current_equity_paise IS NULL OR current_equity_paise >= 0" },
    ending_equity_paise: { type: "numeric(20,0)", check: "ending_equity_paise IS NULL OR ending_equity_paise >= 0" },
    return_pct: { type: "numeric(20,8)" },
    max_drawdown_pct: { type: "numeric(8,4)", check: "max_drawdown_pct IS NULL OR max_drawdown_pct BETWEEN 0 AND 100" },
    risk_adjusted_score: { type: "numeric(20,8)" },
    disqualified_at: { type: "timestamptz" },
    disqualification_reason: { type: "varchar(240)" }
  });
  pgm.addConstraint("trading_challenge_entries", "trading_challenge_entries_challenge_account_unique", {
    unique: ["challenge_id", "account_id"]
  });
  pgm.addConstraint("trading_challenge_entries", "trading_challenge_entries_disqualification_check", {
    check: "(disqualified_at IS NULL) = (disqualification_reason IS NULL)"
  });
  pgm.createIndex("trading_challenge_entries", ["challenge_id", "risk_adjusted_score", "return_pct"], {
    name: "trading_challenge_entries_rank_idx",
    where: "disqualified_at IS NULL"
  });

  pgm.createTable("trading_challenge_equity_snapshots", {
    entry_id: { type: "uuid", notNull: true, references: "trading_challenge_entries", onDelete: "CASCADE" },
    equity_paise: { type: "numeric(20,0)", notNull: true, check: "equity_paise >= 0" },
    observed_at: { type: "timestamptz", notNull: true, default: pgm.func("clock_timestamp()") }
  });
  pgm.addConstraint("trading_challenge_equity_snapshots", "trading_challenge_equity_snapshots_pk", {
    primaryKey: ["entry_id", "observed_at"]
  });
  pgm.createIndex("trading_challenge_equity_snapshots", ["entry_id", { name: "observed_at", sort: "DESC" }], {
    name: "trading_challenge_equity_snapshots_entry_time_idx"
  });
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(`
    DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM trading_challenge_equity_snapshots)
         OR EXISTS (SELECT 1 FROM trading_challenge_entries)
         OR EXISTS (SELECT 1 FROM trading_challenges) THEN
        RAISE EXCEPTION 'Cannot roll back trading challenges while challenge data exists';
      END IF;
    END;
    $$;
  `);
  pgm.dropTable("trading_challenge_equity_snapshots");
  pgm.dropTable("trading_challenge_entries");
  pgm.dropTable("trading_challenges");
}
