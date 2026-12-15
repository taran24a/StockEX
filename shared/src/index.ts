import { z } from "zod";

const paiseSchema = z.number().int().nonnegative().safe();
const positivePaiseSchema = z.number().int().positive().safe();
const symbolSchema = z.string().regex(/^[A-Z][A-Z0-9.-]{0,31}$/);
const quantitySchema = z.number().int().positive().safe();

export const HealthResponseSchema = z.object({
  status: z.literal("ok")
});

export const MarketDataProviderResponseSchema = z.object({
  provider: z.enum(["synthetic", "groww"]),
  tokenConfigured: z.boolean().optional(),
  quoteCount: z.number().int().nonnegative().optional(),
  lastQuoteAt: z.iso.datetime().nullable().optional(),
  connectionError: z.string().nullable().optional()
});

export const MarketFeedHealthResponseSchema = z.object({
  status: z.literal("ok"),
  provider: z.enum(["synthetic", "groww"]),
  tokenConfigured: z.boolean(),
  quoteCount: z.number().int().nonnegative(),
  lastQuoteAt: z.iso.datetime().nullable(),
  connectionError: z.string().nullable()
});

export const LandingPageContentSchema = z.object({
  features: z.array(z.object({ number: z.string().min(1).max(8), title: z.string().trim().min(1).max(100), copy: z.string().trim().min(1).max(400) })).max(12),
  steps: z.array(z.object({ number: z.string().min(1).max(8), title: z.string().trim().min(1).max(100), copy: z.string().trim().min(1).max(400) })).max(12),
  faqs: z.array(z.object({ question: z.string().trim().min(1).max(240), answer: z.string().trim().min(1).max(1000) })).max(30)
});

export const DatabaseHealthResponseSchema = z.object({
  status: z.enum(["ok", "error"]),
  database: z.string().min(1)
});

export const RegisterRequestSchema = z.object({
  email: z.email().max(254),
  displayName: z.string().trim().min(2).max(60),
  password: z.string().min(12).refine((value) => new TextEncoder().encode(value).byteLength <= 72, {
    message: "Password must be no more than 72 UTF-8 bytes"
  })
});

export const LoginRequestSchema = z.object({
  email: z.email().max(254),
  password: z.string().min(1).refine((value) => new TextEncoder().encode(value).byteLength <= 72, {
    message: "Password must be no more than 72 UTF-8 bytes"
  })
});

export const UserSchema = z.object({
  id: z.uuid(),
  email: z.email(),
  displayName: z.string(),
  role: z.enum(["user", "admin"])
});

export const AdminUserSchema = UserSchema.extend({
  createdAt: z.iso.datetime()
});

export const PaginationResponseSchema = z.object({
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
  total: z.number().int().nonnegative()
});

export const AdminUsersResponseSchema = z.object({
  users: z.array(AdminUserSchema),
  pagination: PaginationResponseSchema
});

export const AdminRoleUpdateSchema = z.object({
  role: z.enum(["user", "admin"])
});

export const AdminInstrumentImportRowSchema = z.object({
  symbol: z.string().regex(/^[A-Z][A-Z0-9.-]{0,31}$/),
  name: z.string().trim().min(1).max(120),
  sector: z.string().trim().min(1).max(80),
  tickSizePaise: z.coerce.number().int().positive().safe(),
  lastPricePaise: z.coerce.number().int().positive().safe(),
  exchange: z.enum(["NSE", "BSE"]).default("NSE"),
  providerSymbol: z.string().trim().regex(/^[A-Z0-9][A-Z0-9&._-]{0,31}$/).optional()
});

export const AdminInstrumentImportResponseSchema = z.object({
  imported: z.number().int().nonnegative().safe()
});

export const AdminAuditResponseSchema = z.object({
  events: z.array(z.object({
    id: z.uuid(),
    aggregateType: z.string(),
    aggregateId: z.uuid(),
    eventType: z.string(),
    sequenceNumber: z.number().int().positive().safe(),
    payload: z.record(z.string(), z.unknown()),
    requestId: z.uuid().nullable(),
    createdAt: z.iso.datetime()
  })),
  pagination: PaginationResponseSchema
});

export const AdminStatsResponseSchema = z.object({
  users: z.number().int().nonnegative().safe(),
  orders: z.number().int().nonnegative().safe(),
  volumePaise: paiseSchema,
  rejectedOrderPct: z.number().min(0).max(100)
});

export const SimulationControlsResponseSchema = z.object({
  marketMaker: z.object({ available: z.boolean(), running: z.boolean() }),
  ticker: z.object({ available: z.boolean(), running: z.boolean() })
});

export const SimulationControlRequestSchema = z.object({
  name: z.enum(["marketMaker", "ticker"]),
  running: z.boolean()
});

export const AuthResponseSchema = z.object({
  token: z.string().min(1),
  expiresAt: z.iso.datetime(),
  user: UserSchema
});

export const InstrumentSchema = z.object({
  id: z.uuid(),
  symbol: symbolSchema,
  name: z.string().trim().min(1).max(120),
  sector: z.string().trim().min(1).max(80),
  tickSizePaise: positivePaiseSchema,
  lastPricePaise: positivePaiseSchema,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime()
});

export const QuoteSchema = z.object({
  symbol: z.string().regex(/^[A-Z][A-Z0-9.-]{0,11}$/),
  name: z.string().min(1),
  pricePaise: positivePaiseSchema,
  changePaise: z.number().int().safe(),
  updatedAt: z.iso.datetime()
});

export const QuotesResponseSchema = z.object({
  quotes: z.array(QuoteSchema)
});

export const CandleSchema = z.object({
  instrumentId: z.uuid(),
  ts: z.iso.datetime(),
  openPaise: positivePaiseSchema,
  highPaise: positivePaiseSchema,
  lowPaise: positivePaiseSchema,
  closePaise: positivePaiseSchema,
  volume: z.number().int().nonnegative().safe()
}).refine(
  ({ openPaise, highPaise, lowPaise, closePaise }) =>
    highPaise >= lowPaise &&
    highPaise >= openPaise &&
    highPaise >= closePaise &&
    lowPaise <= openPaise &&
    lowPaise <= closePaise,
  { message: "Candle OHLC values are inconsistent" }
);

export const CandlesQuerySchema = z.object({
  interval: z.enum(["1m", "5m", "15m", "1h", "4h", "1d"]).default("1d"),
  limit: z.coerce.number().int().min(1).max(1000).default(100)
});
export const CandlesResponseSchema = z.object({
  candles: z.array(CandleSchema)
});

export const MarketInstrumentResponseSchema = z.object({
  instrument: InstrumentSchema,
  quote: QuoteSchema.nullable()
});

export const MarketInstrumentsResponseSchema = z.object({
  instruments: z.array(MarketInstrumentResponseSchema)
});

export const MarketDepthLevelSchema = z.object({
  pricePaise: positivePaiseSchema,
  quantity: quantitySchema,
  orderCount: z.number().int().positive().safe()
});

export const MarketDepthResponseSchema = z.object({
  bids: z.array(MarketDepthLevelSchema),
  asks: z.array(MarketDepthLevelSchema)
});

export const MarketRecentTradeSchema = z.object({
  id: z.uuid(),
  pricePaise: positivePaiseSchema,
  quantity: quantitySchema,
  aggressorSide: z.enum(["buy", "sell"]),
  executedAt: z.iso.datetime()
});
export const MarketRecentTradesResponseSchema = z.object({ trades: z.array(MarketRecentTradeSchema) });
export const MarketRecentTradesQuerySchema = z.object({ limit: z.coerce.number().int().min(1).max(50).default(20) });

export const WatchlistSchema = z.object({
  id: z.uuid(),
  name: z.string().trim().min(1).max(80),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime()
});

export const WatchlistDetailSchema = WatchlistSchema.extend({
  instruments: z.array(z.object({
    symbol: symbolSchema,
    name: z.string().min(1),
    pricePaise: positivePaiseSchema
  }))
});

export const CreateWatchlistRequestSchema = z.object({
  name: z.string().trim().min(1).max(80)
});

export const UpdateWatchlistRequestSchema = CreateWatchlistRequestSchema;
export const WatchlistsResponseSchema = z.object({
  watchlists: z.array(WatchlistDetailSchema)
});

export const WatchlistPriceAlertConditionSchema = z.enum(["above", "below"]);
export const WatchlistPriceAlertSchema = z.object({
  id: z.uuid(),
  watchlistId: z.uuid(),
  watchlistName: z.string().min(1).max(80),
  symbol: symbolSchema,
  instrumentName: z.string().min(1),
  condition: WatchlistPriceAlertConditionSchema,
  targetPricePaise: positivePaiseSchema,
  enabled: z.boolean(),
  triggeredAt: z.iso.datetime().nullable(),
  triggeredPricePaise: positivePaiseSchema.nullable(),
  createdAt: z.iso.datetime()
});
export const WatchlistPriceAlertsResponseSchema = z.object({
  alerts: z.array(WatchlistPriceAlertSchema)
});
export const CreateWatchlistPriceAlertRequestSchema = z.object({
  symbol: symbolSchema,
  condition: WatchlistPriceAlertConditionSchema,
  targetPricePaise: positivePaiseSchema
});
export const UpdateWatchlistPriceAlertRequestSchema = z.object({ enabled: z.boolean() });

export const OrderSideSchema = z.enum(["buy", "sell"]);
export const OrderTypeSchema = z.enum(["market", "limit"]);
export const OrderStatusSchema = z.enum([
  "pending",
  "open",
  "partially_filled",
  "filled",
  "cancelled",
  "rejected"
]);

export type OrderStatus = z.infer<typeof OrderStatusSchema>;

export const OrderStatusTransitions = {
  pending: ["open", "cancelled", "rejected"],
  open: ["partially_filled", "filled", "cancelled", "rejected"],
  partially_filled: ["filled", "cancelled"],
  filled: [],
  cancelled: [],
  rejected: []
} as const satisfies Readonly<Record<OrderStatus, readonly OrderStatus[]>>;

export function canTransitionOrderStatus(from: OrderStatus, to: OrderStatus): boolean {
  return OrderStatusTransitions[from].some((status) => status === to);
}

export const OrderRequestSchema = z.discriminatedUnion("type", [
  z.object({
    symbol: symbolSchema,
    side: OrderSideSchema,
    type: z.literal("market"),
    quantity: quantitySchema,
    idempotencyKey: z.string().trim().min(1).max(128).optional()
  }),
  z.object({
    symbol: symbolSchema,
    side: OrderSideSchema,
    type: z.literal("limit"),
    quantity: quantitySchema,
    limitPricePaise: positivePaiseSchema,
    idempotencyKey: z.string().trim().min(1).max(128).optional()
  })
]);

export const PlaceOrderRequestSchema = z.object({
  symbol: z.string().regex(/^[A-Z][A-Z0-9.-]{0,11}$/),
  side: OrderSideSchema,
  quantity: quantitySchema
});

export const OrderSchema = z.object({
  id: z.uuid(),
  symbol: z.string(),
  side: OrderSideSchema,
  quantity: quantitySchema,
  pricePaise: paiseSchema,
  totalPaise: paiseSchema,
  status: OrderStatusSchema,
  createdAt: z.iso.datetime()
});

export const OrderResponseSchema = z.object({
  id: z.uuid(),
  accountId: z.uuid(),
  instrumentId: z.uuid(),
  symbol: symbolSchema,
  side: OrderSideSchema,
  type: OrderTypeSchema,
  quantity: quantitySchema,
  limitPricePaise: positivePaiseSchema.nullable(),
  filledQuantity: z.number().int().nonnegative().safe(),
  status: OrderStatusSchema,
  idempotencyKey: z.string().max(128).nullable(),
  createdAt: z.iso.datetime()
});

export const V1OrderPlacementResponseSchema = z.object({
  order: OrderResponseSchema,
  fills: z.array(z.object({
    id: z.uuid(),
    symbol: symbolSchema,
    makerOrderId: z.uuid(),
    takerOrderId: z.uuid(),
    pricePaise: positivePaiseSchema,
    quantity: quantitySchema
  }))
});

export const OrdersResponseSchema = z.object({
  orders: z.array(OrderSchema)
});

export const PlaceOrderResponseSchema = z.object({
  order: OrderSchema
});

export const BalanceResponseSchema = z.object({
  balancePaise: paiseSchema
});

export const PositionSchema = z.object({
  symbol: z.string(),
  quantity: z.number().int().positive().safe(),
  averageCostPaise: paiseSchema,
  marketValuePaise: paiseSchema,
  profitLossPaise: z.number().int().safe()
});

export const PortfolioPositionSchema = z.object({
  accountId: z.uuid(),
  instrumentId: z.uuid(),
  symbol: symbolSchema,
  quantity: quantitySchema,
  averageCostPaise: paiseSchema
});

export const PortfolioResponseSchema = z.object({
  balancePaise: paiseSchema,
  positions: z.array(PositionSchema)
});

export const PortfolioSchema = z.object({
  accountId: z.uuid(),
  cashBalancePaise: paiseSchema,
  reservedBalancePaise: paiseSchema,
  positions: z.array(PortfolioPositionSchema)
});

export const AccountHoldingSchema = z.object({
  instrumentId: z.uuid(),
  symbol: symbolSchema,
  quantity: quantitySchema,
  averageCostPaise: paiseSchema,
  marketPricePaise: positivePaiseSchema,
  marketValuePaise: paiseSchema,
  unrealizedPnlPaise: z.number().int().safe()
});

export const AccountPortfolioResponseSchema = z.object({
  accountId: z.uuid(),
  cashBalancePaise: paiseSchema,
  reservedBalancePaise: paiseSchema,
  holdings: z.array(AccountHoldingSchema),
  totalEquityPaise: paiseSchema
});

export const EquityCurvePointSchema = z.object({
  timestamp: z.iso.datetime(),
  equityPaise: paiseSchema
});

export const HoldingContributionSchema = z.object({
  symbol: symbolSchema,
  dayChangeContributionPaise: z.number().int().safe()
});

export const PortfolioPerformanceResponseSchema = z.object({
  realizedPnlPaise: z.number().int().safe(),
  unrealizedPnlPaise: z.number().int().safe(),
  dayChangePaise: z.number().int().safe(),
  holdingContributions: z.array(HoldingContributionSchema),
  equityCurve: z.array(EquityCurvePointSchema)
});

export const PortfolioAnalyticsTradeSchema = z.object({
  symbol: symbolSchema,
  quantity: quantitySchema,
  realizedPnlPaise: z.number().int().safe(),
  executedAt: z.iso.datetime()
});

export const PortfolioAnalyticsResponseSchema = z.object({
  realizedPnlPaise: z.number().int().safe(),
  unrealizedPnlPaise: z.number().int().safe(),
  totalPnlPaise: z.number().int().safe(),
  closedTradeCount: z.number().int().nonnegative().safe(),
  winningTradeCount: z.number().int().nonnegative().safe(),
  losingTradeCount: z.number().int().nonnegative().safe(),
  breakevenTradeCount: z.number().int().nonnegative().safe(),
  winRatePct: z.number().min(0).max(100),
  bestTrade: PortfolioAnalyticsTradeSchema.nullable(),
  worstTrade: PortfolioAnalyticsTradeSchema.nullable()
});

export const PortfolioInsightMetricsSchema = z.object({
  totalEquityPaise: paiseSchema,
  cashBalancePaise: paiseSchema,
  contributedCapitalPaise: paiseSchema,
  returnPct: z.number().nullable(),
  realizedPnlPaise: z.number().int().safe(),
  unrealizedPnlPaise: z.number().int().safe(),
  dayChangePaise: z.number().int().safe(),
  holdings: z.array(z.object({
    symbol: symbolSchema,
    marketValuePaise: paiseSchema,
    unrealizedPnlPaise: z.number().int().safe(),
    dayChangeContributionPaise: z.number().int().safe()
  }))
});

export const AiExplainResponseSchema = z.object({
  source: z.enum(["ollama", "template"]),
  explanation: z.string().min(1).max(1200),
  highlights: z.array(z.string().min(1).max(240)).max(5),
  metrics: PortfolioInsightMetricsSchema,
  generatedAt: z.iso.datetime()
});

export const AiOrderExplainRequestSchema = z.object({ orderId: z.uuid() });
export const AiOrderExplainResponseSchema = z.object({
  source: z.enum(["ollama", "template"]),
  order: z.object({
    id: z.uuid(),
    symbol: symbolSchema,
    side: OrderSideSchema,
    type: OrderTypeSchema,
    quantity: quantitySchema,
    limitPricePaise: positivePaiseSchema.nullable()
  }),
  rejection: z.object({
    rule: z.enum(["MAX_ORDER_NOTIONAL", "MAX_SINGLE_STOCK_CONCENTRATION", "MAX_SECTOR_CONCENTRATION", "MAX_POSITION_QUANTITY", "DAILY_LOSS_LIMIT", "MAX_DRAWDOWN"]),
    reason: z.string().min(1).max(700),
    orderNotionalPaise: paiseSchema.nullable(),
    totalEquityPaise: paiseSchema.nullable()
  }),
  explanation: z.string().min(1).max(1200),
  highlights: z.array(z.string().min(1).max(240)).max(5),
  metrics: PortfolioInsightMetricsSchema,
  disclaimer: z.literal("Educational explanation based on recorded simulated-trading data. Not financial advice or a recommendation."),
  generatedAt: z.iso.datetime()
});

export const LeagueEntrySchema = z.object({
  rank: z.number().int().positive().safe(),
  displayName: z.string().min(1).max(60),
  currentEquityPaise: paiseSchema,
  returnPct: z.number(),
  maxDrawdownPct: z.number().min(0).max(100),
  riskAdjustedScore: z.number(),
  updatedAt: z.iso.datetime()
});

export const LeagueResponseSchema = z.object({
  entries: z.array(LeagueEntrySchema),
  pagination: PaginationResponseSchema
});

export const ChallengeStatusSchema = z.enum(["scheduled", "active", "completed"]);
export const ChallengeEntryStatusSchema = z.enum(["not_joined", "joined", "disqualified"]);
export const LeagueChallengeSchema = z.object({
  id: z.uuid(),
  name: z.string().min(3).max(80),
  description: z.string().max(500),
  startsAt: z.iso.datetime(),
  endsAt: z.iso.datetime(),
  activatedAt: z.iso.datetime().nullable(),
  completedAt: z.iso.datetime().nullable(),
  status: ChallengeStatusSchema,
  participantCount: z.number().int().nonnegative().safe(),
  entryStatus: ChallengeEntryStatusSchema,
  canJoin: z.boolean(),
  canLeave: z.boolean()
});
export const LeagueChallengesResponseSchema = z.object({ challenges: z.array(LeagueChallengeSchema) });
export const ChallengeJoinResponseSchema = z.object({ joined: z.literal(true) });
export const CreateLeagueChallengeRequestSchema = z.object({
  name: z.string().trim().min(3).max(80),
  description: z.string().trim().max(500).default(""),
  startsAt: z.iso.datetime(),
  endsAt: z.iso.datetime()
});
export const LeagueChallengeLeaderboardEntrySchema = z.object({
  rank: z.number().int().positive().safe(),
  displayName: z.string().min(1).max(60),
  currentEquityPaise: paiseSchema.nullable(),
  returnPct: z.number().nullable(),
  maxDrawdownPct: z.number().min(0).max(100).nullable(),
  riskAdjustedScore: z.number().nullable(),
  disqualified: z.boolean()
});
export const LeagueChallengeLeaderboardResponseSchema = z.object({
  challenge: LeagueChallengeSchema,
  entries: z.array(LeagueChallengeLeaderboardEntrySchema),
  pagination: z.object({ limit: z.number().int().positive(), offset: z.number().int().nonnegative(), total: z.number().int().nonnegative() })
});

export const FillSchema = z.object({
  id: z.uuid(),
  orderId: z.uuid(),
  counterOrderId: z.uuid().nullable(),
  pricePaise: positivePaiseSchema,
  quantity: quantitySchema,
  feePaise: paiseSchema,
  executedAt: z.iso.datetime()
});

export const LedgerEntryTypeSchema = z.enum([
  "deposit",
  "withdrawal",
  "virtual_reset",
  "reserve",
  "release",
  "trade_debit",
  "trade_credit",
  "fee"
]);

export const LedgerEntrySchema = z.object({
  id: z.uuid(),
  accountId: z.uuid(),
  fillId: z.uuid().nullable(),
  entryType: LedgerEntryTypeSchema,
  amountPaise: z.number().int().safe(),
  balanceAfterPaise: paiseSchema,
  createdAt: z.iso.datetime()
}).refine(({ entryType, amountPaise }) => entryType === "virtual_reset" || amountPaise !== 0, {
  message: "Ledger amount must be nonzero unless it records a virtual account reset",
  path: ["amountPaise"]
});

export const PaginatedLedgerResponseSchema = z.object({
  entries: z.array(LedgerEntrySchema),
  pagination: z.object({
    limit: z.number().int().positive(),
    offset: z.number().int().nonnegative(),
    total: z.number().int().nonnegative()
  })
});

const riskPercentSchema = z.number().positive().max(100).multipleOf(0.01);

// The three guardian limits are optional: null clears a limit, and leaving the field out keeps the saved value.
export const RiskRulesInputSchema = z.object({
  maxOrderNotionalPaise: positivePaiseSchema,
  maxSingleStockConcentrationPct: riskPercentSchema,
  maxSectorConcentrationPct: riskPercentSchema,
  maxPositionQuantity: quantitySchema.nullable().optional(),
  maxDailyLossPaise: positivePaiseSchema.nullable().optional(),
  maxDrawdownPct: riskPercentSchema.nullable().optional()
});

export const RiskRulesSchema = RiskRulesInputSchema.extend({
  maxPositionQuantity: quantitySchema.nullable().default(null),
  maxDailyLossPaise: positivePaiseSchema.nullable().default(null),
  maxDrawdownPct: riskPercentSchema.nullable().default(null),
  accountId: z.uuid(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime()
});

export const RiskLimitStatusSchema = z.enum(["ok", "warning", "breach", "not_set"]);
const signedPercentSchema = z.number().finite();

export const RiskGuardianResponseSchema = z.object({
  asOf: z.iso.datetime(),
  tradingDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  equityPaise: paiseSchema,
  cashPaise: paiseSchema,
  reservedPaise: paiseSchema,
  buyingPowerPaise: z.number().int().safe(),
  investedPaise: paiseSchema,
  cashPct: signedPercentSchema,
  investedPct: signedPercentSchema,
  rules: RiskRulesSchema,
  stocks: z.array(z.object({
    symbol: symbolSchema,
    sector: z.string().min(1),
    quantity: quantitySchema,
    pricePaise: paiseSchema,
    marketValuePaise: paiseSchema,
    concentrationPct: z.number().nonnegative(),
    limitPct: z.number().positive(),
    status: RiskLimitStatusSchema
  })),
  sectors: z.array(z.object({
    name: z.string().min(1),
    symbols: z.array(symbolSchema),
    marketValuePaise: paiseSchema,
    concentrationPct: z.number().nonnegative(),
    limitPct: z.number().positive(),
    status: RiskLimitStatusSchema
  })),
  diversification: z.object({
    holdingsCount: z.number().int().nonnegative(),
    sectorCount: z.number().int().nonnegative(),
    hhi: z.number().min(0).max(1),
    effectiveHoldings: z.number().nonnegative(),
    largestPositionPct: z.number().nonnegative(),
    rating: z.enum(["no_holdings", "concentrated", "moderate", "diversified"])
  }),
  positions: z.array(z.object({
    symbol: symbolSchema,
    quantity: quantitySchema,
    pendingBuyQuantity: z.number().int().nonnegative(),
    limit: quantitySchema.nullable(),
    utilisationPct: z.number().nonnegative().nullable(),
    status: RiskLimitStatusSchema
  })),
  dailyLoss: z.object({
    startOfDayEquityPaise: paiseSchema,
    pnlPaise: z.number().int().safe(),
    pnlPct: signedPercentSchema,
    lossPaise: paiseSchema,
    limitPaise: positivePaiseSchema.nullable(),
    utilisationPct: z.number().nonnegative().nullable(),
    status: RiskLimitStatusSchema
  }),
  drawdown: z.object({
    peakEquityPaise: paiseSchema,
    currentPct: z.number().min(0).max(100),
    maxPct: z.number().min(0).max(100),
    limitPct: z.number().positive().nullable(),
    status: RiskLimitStatusSchema
  }),
  recommendations: z.array(z.object({
    id: z.string().min(1),
    severity: z.enum(["info", "warning", "critical"]),
    title: z.string().min(1),
    explanation: z.string().min(1),
    formula: z.string().min(1),
    action: z.string().min(1).nullable()
  }))
});

export const RiskPreviewRequestSchema = z.object({
  symbol: symbolSchema,
  side: OrderSideSchema,
  quantity: quantitySchema
});

export const RiskPreviewResponseSchema = z.object({
  symbol: symbolSchema,
  sector: z.string().trim().min(1),
  side: OrderSideSchema,
  quantity: quantitySchema,
  pricePaise: positivePaiseSchema,
  orderNotionalPaise: positivePaiseSchema,
  totalEquityPaise: paiseSchema,
  currentStockPct: z.number().nonnegative(),
  projectedStockPct: z.number().nonnegative(),
  currentSectorPct: z.number().nonnegative(),
  projectedSectorPct: z.number().nonnegative(),
  rejection: z.string().min(1).nullable()
});

export const RiskAlertReadRequestSchema = z.object({
  acknowledged: z.boolean()
});

export const RiskConcentrationSchema = z.object({
  name: z.string().trim().min(1),
  marketValuePaise: paiseSchema,
  concentrationPct: z.number().nonnegative().max(100)
});

export const RiskSummarySchema = z.object({
  accountId: z.uuid(),
  totalEquityPaise: paiseSchema,
  singleStocks: z.array(RiskConcentrationSchema.extend({
    name: symbolSchema,
    sector: z.string().trim().min(1)
  })),
  sectors: z.array(RiskConcentrationSchema),
  warnings: z.array(z.string())
});

export const RiskAlertSchema = z.object({
  id: z.uuid(),
  accountId: z.uuid(),
  ruleId: z.uuid().nullable(),
  orderId: z.uuid().nullable(),
  alertType: z.string().trim().min(1).max(64),
  severity: z.enum(["info", "warning", "critical"]),
  message: z.string().min(1),
  details: z.record(z.string(), z.unknown()),
  acknowledgedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime()
});

export const RiskAlertsResponseSchema = z.object({
  alerts: z.array(RiskAlertSchema),
  pagination: z.object({
    limit: z.number().int().positive(),
    offset: z.number().int().nonnegative(),
    total: z.number().int().nonnegative()
  })
});

export const OrderTimelineEventSchema = z.object({
  id: z.uuid(),
  eventType: z.string().min(1),
  sequenceNumber: z.number().int().positive().safe(),
  message: z.string().min(1),
  payload: z.record(z.string(), z.unknown()),
  createdAt: z.iso.datetime()
});

export const OrderTimelineResponseSchema = z.object({
  orderId: z.uuid(),
  events: z.array(OrderTimelineEventSchema)
});

export const RecentOrderNotificationSchema = z.object({
  id: z.uuid(),
  orderId: z.uuid(),
  eventType: z.string().min(1),
  message: z.string().min(1),
  payload: z.record(z.string(), z.unknown()),
  createdAt: z.iso.datetime()
});

export const RecentOrderNotificationsResponseSchema = z.object({
  events: z.array(RecentOrderNotificationSchema)
});

export const OrderReplayFrameSchema = z.object({
  eventId: z.uuid(),
  eventType: z.string().min(1),
  message: z.string().min(1),
  createdAt: z.iso.datetime(),
  cashBalancePaise: paiseSchema,
  holdings: z.array(z.object({
    symbol: symbolSchema,
    quantity: z.number().int().nonnegative().safe(),
    averageCostPaise: paiseSchema
  }))
});

export const OrderReplayResponseSchema = z.object({
  orderId: z.uuid(),
  frames: z.array(OrderReplayFrameSchema)
});

export const OrderInvestigationEventCategorySchema = z.enum([
  "validation",
  "risk",
  "lifecycle",
  "matching",
  "fill",
  "cancellation",
  "rejection"
]);

export const OrderInvestigationStageSchema = z.object({
  key: z.enum(["placement", "authentication", "validation", "risk", "matching", "outcome"]),
  label: z.string().min(1),
  status: z.enum(["passed", "failed", "pending", "skipped", "system", "not_recorded"]),
  detail: z.string().min(1),
  at: z.iso.datetime().nullable()
});

export const OrderInvestigationResponseSchema = z.object({
  viewer: z.enum(["owner", "admin"]),
  order: OrderResponseSchema.extend({
    remainingQuantity: z.number().int().nonnegative().safe(),
    cancelReason: z.string().nullable(),
    cancelReasonText: z.string().nullable(),
    reservedAmountPaise: paiseSchema,
    averageFillPricePaise: paiseSchema.nullable()
  }),
  stages: z.array(OrderInvestigationStageSchema),
  events: z.array(z.object({
    id: z.uuid(),
    eventType: z.string().min(1),
    category: OrderInvestigationEventCategorySchema,
    sequenceNumber: z.number().int().positive().safe(),
    message: z.string().min(1),
    payload: z.record(z.string(), z.unknown()),
    requestId: z.uuid().nullable(),
    createdAt: z.iso.datetime()
  })),
  fills: z.array(z.object({
    id: z.uuid(),
    role: z.enum(["maker", "taker"]),
    pricePaise: positivePaiseSchema,
    quantity: quantitySchema,
    notionalPaise: paiseSchema,
    feePaise: paiseSchema.nullable(),
    executionSequence: z.number().int().positive().safe(),
    executedAt: z.iso.datetime()
  })),
  ledger: z.array(z.object({
    id: z.uuid(),
    fillId: z.uuid().nullable(),
    entryType: z.string().min(1),
    amountPaise: z.number().int().safe(),
    balanceAfterPaise: paiseSchema,
    realizedPnlPaise: z.number().int().safe(),
    linkedBy: z.enum(["fill", "transaction"]),
    createdAt: z.iso.datetime()
  })),
  impact: z.object({
    cashChangePaise: z.number().int().safe(),
    reservedChangePaise: z.number().int().safe(),
    sharesChange: z.number().int().safe(),
    feesPaise: paiseSchema,
    realizedPnlPaise: z.number().int().safe()
  })
});

export const PortfolioDifferenceSchema = z.object({
  field: z.string().min(1),
  live: z.unknown(),
  rebuilt: z.unknown()
});

export const PortfolioVerifyResponseSchema = z.object({
  match: z.boolean(),
  differences: z.array(PortfolioDifferenceSchema)
});

export const WebSocketChannelSchema = z.enum(["quotes", "orders", "portfolio", "alerts"]);

export const WebSocketClientMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("authenticate"),
    token: z.string().min(1)
  }),
  z.object({
    type: z.literal("subscribe"),
    channels: z.array(WebSocketChannelSchema).min(1)
  }),
  z.object({
    type: z.literal("unsubscribe"),
    channels: z.array(WebSocketChannelSchema).min(1)
  })
]);

export const WebSocketServerMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ready"), userId: z.uuid() }),
  z.object({
    type: z.literal("subscribed"),
    channels: z.array(WebSocketChannelSchema)
  }),
  z.object({
    type: z.literal("quote"),
    data: QuoteSchema
  }),
  z.object({
    type: z.literal("order.update"),
    data: z.object({
      id: z.uuid(),
      aggregateId: z.uuid(),
      eventType: z.string().min(1),
      payload: z.record(z.string(), z.unknown())
    })
  }),
  z.object({
    type: z.literal("portfolio.update"),
    data: z.object({
      accountId: z.uuid(),
      fillId: z.uuid(),
      symbol: symbolSchema,
      side: OrderSideSchema,
      quantity: quantitySchema,
      pricePaise: positivePaiseSchema,
      feePaise: paiseSchema
    })
  }),
  z.object({
    type: z.literal("watchlist.alert.triggered"),
    data: z.object({
      alertId: z.uuid(),
      watchlistId: z.uuid(),
      symbol: symbolSchema,
      condition: WatchlistPriceAlertConditionSchema,
      targetPricePaise: positivePaiseSchema,
      triggeredPricePaise: positivePaiseSchema,
      triggeredAt: z.iso.datetime()
    })
  }),
  z.object({
    type: z.literal("error"),
    code: z.string().min(1),
    message: z.string().min(1)
  })
]);

export const DomainEventSchema = z.object({
  id: z.uuid(),
  aggregateType: z.string().trim().min(1).max(64),
  aggregateId: z.uuid(),
  eventType: z.string().trim().min(1).max(128),
  sequenceNumber: z.number().int().positive().safe(),
  payload: z.record(z.string(), z.unknown()),
  requestId: z.uuid().nullable(),
  createdAt: z.iso.datetime()
});

export const ProfileResponseSchema = z.object({
  user: UserSchema,
  avatarUrl: z.url().nullable()
});

export const ProfileDetailsResponseSchema = ProfileResponseSchema.extend({
  createdAt: z.iso.datetime(),
  resetCooldownHours: z.number().int().positive(),
  lastResetAt: z.iso.datetime().nullable(),
  nextResetAt: z.iso.datetime().nullable()
});

export const UpdateProfileRequestSchema = z.object({
  displayName: z.string().trim().min(2).max(60)
});

export const ChangePasswordRequestSchema = z.object({
  currentPassword: z.string().min(1).refine((value) => new TextEncoder().encode(value).byteLength <= 72, {
    message: "Password must be no more than 72 UTF-8 bytes"
  }),
  newPassword: z.string().min(12).refine((value) => new TextEncoder().encode(value).byteLength <= 72, {
    message: "Password must be no more than 72 UTF-8 bytes"
  })
});

export const ResetVirtualAccountResponseSchema = z.object({
  cashBalancePaise: paiseSchema,
  cancelledOrders: z.number().int().nonnegative().safe(),
  clearedPositions: z.number().int().nonnegative().safe(),
  nextResetAt: z.iso.datetime()
});

export const ResetVirtualAccountRequestSchema = z.object({
  confirm: z.literal("RESET")
});

export const VirtualResetCooldownSchema = z.object({
  cooldownHours: z.number().int().positive().max(8760)
});

export const VirtualResetCooldownResponseSchema = VirtualResetCooldownSchema.extend({
  updatedAt: z.iso.datetime()
});

export const AvatarResponseSchema = z.object({
  avatarUrl: z.url()
});

export const AvatarFileMetadataSchema = z.object({
  mimeType: z.enum(["image/jpeg", "image/png", "image/webp"]),
  size: z.number().int().positive().max(2 * 1024 * 1024)
});

// SYLLABUS: validation
export const TradeQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0)
});

export const PaginationQuerySchema = TradeQuerySchema;

export const AdminAuditQuerySchema = z.object({
  ...TradeQuerySchema.shape,
  aggregateType: z.string().trim().min(1).max(64).optional(),
  aggregateId: z.uuid().optional(),
  eventType: z.string().trim().min(1).max(128).optional(),
  requestId: z.uuid().optional()
});

export const OrdersQuerySchema = TradeQuerySchema.extend({
  symbol: symbolSchema.optional(),
  side: OrderSideSchema.optional(),
  status: OrderStatusSchema.optional(),
  date: z.iso.date().optional()
});

export const PaginatedOrdersResponseSchema = z.object({
  orders: z.array(OrderResponseSchema),
  pagination: z.object({
    limit: z.number().int().positive(),
    offset: z.number().int().nonnegative(),
    total: z.number().int().nonnegative()
  })
});

export const TradeSchema = z.object({
  id: z.uuid(),
  symbol: z.string(),
  side: z.enum(["buy", "sell"]),
  quantity: z.number().int().positive().safe(),
  pricePaise: paiseSchema,
  totalPaise: paiseSchema,
  createdAt: z.iso.datetime()
});

export const TradesResponseSchema = z.object({
  trades: z.array(TradeSchema)
});

export const ErrorResponseSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional()
  })
});

export type HealthResponse = z.infer<typeof HealthResponseSchema>;
export type MarketDataProviderResponse = z.infer<typeof MarketDataProviderResponseSchema>;
export type MarketFeedHealthResponse = z.infer<typeof MarketFeedHealthResponseSchema>;
export type RegisterRequest = z.infer<typeof RegisterRequestSchema>;
export type LoginRequest = z.infer<typeof LoginRequestSchema>;
export type User = z.infer<typeof UserSchema>;
export type AdminUser = z.infer<typeof AdminUserSchema>;
export type AdminUsersResponse = z.infer<typeof AdminUsersResponseSchema>;
export type AdminRoleUpdate = z.infer<typeof AdminRoleUpdateSchema>;
export type AdminInstrumentImportRow = z.infer<typeof AdminInstrumentImportRowSchema>;
export type AdminInstrumentImportResponse = z.infer<typeof AdminInstrumentImportResponseSchema>;
export type AdminAuditQuery = z.infer<typeof AdminAuditQuerySchema>;
export type AdminAuditResponse = z.infer<typeof AdminAuditResponseSchema>;
export type AdminStatsResponse = z.infer<typeof AdminStatsResponseSchema>;
export type SimulationControlsResponse = z.infer<typeof SimulationControlsResponseSchema>;
export type SimulationControlRequest = z.infer<typeof SimulationControlRequestSchema>;
export type AuthResponse = z.infer<typeof AuthResponseSchema>;
export type InstrumentRecord = z.infer<typeof InstrumentSchema>;
export type Instrument = z.infer<typeof QuoteSchema>;
export type Quote = z.infer<typeof QuoteSchema>;
export type QuotesResponse = z.infer<typeof QuotesResponseSchema>;
export type Candle = z.infer<typeof CandleSchema>;
export type CandlesQuery = z.infer<typeof CandlesQuerySchema>;
export type CandlesResponse = z.infer<typeof CandlesResponseSchema>;
export type MarketInstrumentResponse = z.infer<typeof MarketInstrumentResponseSchema>;
export type MarketInstrumentsResponse = z.infer<typeof MarketInstrumentsResponseSchema>;
export type MarketDepthResponse = z.infer<typeof MarketDepthResponseSchema>;
export type MarketRecentTrade = z.infer<typeof MarketRecentTradeSchema>;
export type MarketRecentTradesResponse = z.infer<typeof MarketRecentTradesResponseSchema>;
export type Watchlist = z.infer<typeof WatchlistSchema>;
export type WatchlistDetail = z.infer<typeof WatchlistDetailSchema>;
export type CreateWatchlistRequest = z.infer<typeof CreateWatchlistRequestSchema>;
export type WatchlistsResponse = z.infer<typeof WatchlistsResponseSchema>;
export type WatchlistPriceAlert = z.infer<typeof WatchlistPriceAlertSchema>;
export type WatchlistPriceAlertCondition = z.infer<typeof WatchlistPriceAlertConditionSchema>;
export type WatchlistPriceAlertsResponse = z.infer<typeof WatchlistPriceAlertsResponseSchema>;
export type OrderSide = z.infer<typeof OrderSideSchema>;
export type OrderType = z.infer<typeof OrderTypeSchema>;
export type OrderRequest = z.infer<typeof OrderRequestSchema>;
export type PlaceOrderRequest = z.infer<typeof PlaceOrderRequestSchema>;
export type Order = z.infer<typeof OrderSchema>;
export type OrderResponse = z.infer<typeof OrderResponseSchema>;
export type V1OrderPlacementResponse = z.infer<typeof V1OrderPlacementResponseSchema>;
export type OrdersResponse = z.infer<typeof OrdersResponseSchema>;
export type PlaceOrderResponse = z.infer<typeof PlaceOrderResponseSchema>;
export type BalanceResponse = z.infer<typeof BalanceResponseSchema>;
export type Position = z.infer<typeof PositionSchema>;
export type PortfolioPosition = z.infer<typeof PortfolioPositionSchema>;
export type PortfolioResponse = z.infer<typeof PortfolioResponseSchema>;
export type Portfolio = z.infer<typeof PortfolioSchema>;
export type AccountHolding = z.infer<typeof AccountHoldingSchema>;
export type AccountPortfolioResponse = z.infer<typeof AccountPortfolioResponseSchema>;
export type EquityCurvePoint = z.infer<typeof EquityCurvePointSchema>;
export type HoldingContribution = z.infer<typeof HoldingContributionSchema>;
export type PortfolioPerformanceResponse = z.infer<typeof PortfolioPerformanceResponseSchema>;
export type PortfolioAnalyticsResponse = z.infer<typeof PortfolioAnalyticsResponseSchema>;
export type PortfolioAnalyticsTrade = z.infer<typeof PortfolioAnalyticsTradeSchema>;
export type PortfolioInsightMetrics = z.infer<typeof PortfolioInsightMetricsSchema>;
export type AiExplainResponse = z.infer<typeof AiExplainResponseSchema>;
export type AiOrderExplainRequest = z.infer<typeof AiOrderExplainRequestSchema>;
export type AiOrderExplainResponse = z.infer<typeof AiOrderExplainResponseSchema>;
export type LeagueEntry = z.infer<typeof LeagueEntrySchema>;
export type LeagueResponse = z.infer<typeof LeagueResponseSchema>;
export type LeagueChallenge = z.infer<typeof LeagueChallengeSchema>;
export type LeagueChallengesResponse = z.infer<typeof LeagueChallengesResponseSchema>;
export type LeagueChallengeLeaderboardResponse = z.infer<typeof LeagueChallengeLeaderboardResponseSchema>;
export type Fill = z.infer<typeof FillSchema>;
export type LedgerEntryType = z.infer<typeof LedgerEntryTypeSchema>;
export type LedgerEntry = z.infer<typeof LedgerEntrySchema>;
export type PaginatedLedgerResponse = z.infer<typeof PaginatedLedgerResponseSchema>;
export type RiskRules = z.infer<typeof RiskRulesSchema>;
export type RiskGuardianResponse = z.infer<typeof RiskGuardianResponseSchema>;
export type RiskRulesInput = z.infer<typeof RiskRulesInputSchema>;
export type RiskPreviewRequest = z.infer<typeof RiskPreviewRequestSchema>;
export type RiskPreviewResponse = z.infer<typeof RiskPreviewResponseSchema>;
export type RiskAlertReadRequest = z.infer<typeof RiskAlertReadRequestSchema>;
export type RiskSummary = z.infer<typeof RiskSummarySchema>;
export type RiskAlert = z.infer<typeof RiskAlertSchema>;
export type RiskAlertsResponse = z.infer<typeof RiskAlertsResponseSchema>;
export type OrderTimelineEvent = z.infer<typeof OrderTimelineEventSchema>;
export type OrderTimelineResponse = z.infer<typeof OrderTimelineResponseSchema>;
export type RecentOrderNotification = z.infer<typeof RecentOrderNotificationSchema>;
export type RecentOrderNotificationsResponse = z.infer<typeof RecentOrderNotificationsResponseSchema>;
export type OrderReplayFrame = z.infer<typeof OrderReplayFrameSchema>;
export type OrderReplayResponse = z.infer<typeof OrderReplayResponseSchema>;
export type OrderInvestigationResponse = z.infer<typeof OrderInvestigationResponseSchema>;
export type OrderInvestigationStage = z.infer<typeof OrderInvestigationStageSchema>;
export type OrderInvestigationEventCategory = z.infer<typeof OrderInvestigationEventCategorySchema>;
export type PortfolioVerifyResponse = z.infer<typeof PortfolioVerifyResponseSchema>;
export type WebSocketChannel = z.infer<typeof WebSocketChannelSchema>;
export type WebSocketClientMessage = z.infer<typeof WebSocketClientMessageSchema>;
export type WebSocketServerMessage = z.infer<typeof WebSocketServerMessageSchema>;
export type DomainEvent = z.infer<typeof DomainEventSchema>;
export type ProfileResponse = z.infer<typeof ProfileResponseSchema>;
export type ProfileDetailsResponse = z.infer<typeof ProfileDetailsResponseSchema>;
export type UpdateProfileRequest = z.infer<typeof UpdateProfileRequestSchema>;
export type ChangePasswordRequest = z.infer<typeof ChangePasswordRequestSchema>;
export type ResetVirtualAccountResponse = z.infer<typeof ResetVirtualAccountResponseSchema>;
export type ResetVirtualAccountRequest = z.infer<typeof ResetVirtualAccountRequestSchema>;
export type VirtualResetCooldown = z.infer<typeof VirtualResetCooldownSchema>;
export type VirtualResetCooldownResponse = z.infer<typeof VirtualResetCooldownResponseSchema>;
export type AvatarResponse = z.infer<typeof AvatarResponseSchema>;
export type AvatarFileMetadata = z.infer<typeof AvatarFileMetadataSchema>;
export type TradeQuery = z.infer<typeof TradeQuerySchema>;
export type LandingPageContent = z.infer<typeof LandingPageContentSchema>;
export type OrdersQuery = z.infer<typeof OrdersQuerySchema>;
export type PaginatedOrdersResponse = z.infer<typeof PaginatedOrdersResponseSchema>;
export type PaginationQuery = z.infer<typeof PaginationQuerySchema>;
export type PaginationResponse = z.infer<typeof PaginationResponseSchema>;
export type Trade = z.infer<typeof TradeSchema>;
export type TradesResponse = z.infer<typeof TradesResponseSchema>;
export type ErrorResponse = z.infer<typeof ErrorResponseSchema>;
