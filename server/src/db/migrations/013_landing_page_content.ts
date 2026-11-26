import type { MigrationBuilder } from "node-pg-migrate";

export async function up(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(`
    INSERT INTO system_settings (key, value)
    VALUES ('landing_page_content', $content$
      {
        "features": [
          {"number":"01","title":"Explainable orders","copy":"See the price, quantity, and estimated value before you place a simulated order."},
          {"number":"02","title":"Risk guardian","copy":"Checks can flag insufficient funds and other order constraints before execution."},
          {"number":"03","title":"Trade replay","copy":"Review simulated fills and the decisions around them, then learn from the outcome."},
          {"number":"04","title":"Real-time updates","copy":"Follow the app’s market feed as quotes change—without placing a real trade."},
          {"number":"05","title":"Paper money only","copy":"Practice in a virtual portfolio. No deposits, real orders, or investment advice."}
        ],
        "steps": [
          {"number":"01","title":"Explore the market","copy":"Choose an instrument and observe its changing quote."},
          {"number":"02","title":"Place a practice order","copy":"Set a quantity, review the details, and see how checks apply."},
          {"number":"03","title":"Review what happened","copy":"Revisit the simulated outcome and build your understanding."}
        ],
        "faqs": [
          {"question":"Does TradeWise use real money?","answer":"No. TradeWise is a paper-trading simulator. Orders and portfolio activity use virtual money only."},
          {"question":"Are quotes and simulated fills the same thing?","answer":"No. Quotes come from the app’s market data feed. A simulated fill is a learning exercise inside TradeWise and is not sent to an exchange."},
          {"question":"Can I review a trade or a risk check?","answer":"Yes. The workspace includes simulated order history and trade replay features so you can review what happened."},
          {"question":"Is TradeWise financial advice?","answer":"No. TradeWise is an educational practice tool and does not provide financial advice or recommendations."}
        ]
      }
    $content$::jsonb)
    ON CONFLICT (key) DO NOTHING;
  `);
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  pgm.sql("DELETE FROM system_settings WHERE key = 'landing_page_content'");
}
