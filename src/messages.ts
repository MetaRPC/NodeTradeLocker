// GENERATED from the proto file. Do not edit.
//
// Money, prices and quantities are decimal strings. 64-bit integers are strings. A field that is undefined means "not available", never zero.

export type Side = 'buy' | 'sell';
export type OrderType = 'market' | 'limit' | 'stop';
export type Period = 'M1' | 'M5' | 'M15' | 'M30' | 'H1' | 'H4' | 'D1' | 'W1' | 'MN1';
/** `value` sets an absolute price, `clear` removes the stop loss or take profit. Leave the whole field out to keep it unchanged. */
export type ProtectionChange = { value: string } | { clear: true };

export const CommandState = {
  COMMAND_STATE_UNSPECIFIED: 'COMMAND_STATE_UNSPECIFIED',
  ACCEPTED: 'ACCEPTED',
  DISPATCHING: 'DISPATCHING',
  SUBMITTED: 'SUBMITTED',
  COMPLETED: 'COMPLETED',
  REJECTED: 'REJECTED',
  EXPIRED_BEFORE_DISPATCH: 'EXPIRED_BEFORE_DISPATCH',
  EXECUTION_UNKNOWN: 'EXECUTION_UNKNOWN',
} as const;
/** A value this SDK version does not know arrives as `UNRECOGNIZED_<number>`. */
export type CommandState = (typeof CommandState)[keyof typeof CommandState] | `UNRECOGNIZED_${number}`;

export interface AuthenticationRequest {
  accessToken?: string;
  refreshToken?: string;
  email?: string;
  password?: string;
  server?: string;
}

export interface ProviderAccount {
  accountId: string;
  accountNumber: string;
  name: string;
  currency: string;
  live: boolean;
}

export interface AuthenticationReply {
  grantId: string;
  accounts: ProviderAccount[];
}

export interface ConnectRequest {
  grantId?: string;
  accountId: string;
}

/**
 * created_ms: when the connection was opened (unix ms). expires_ms: set only for trial connections (omitted = no expiry).
 */
export interface ConnectionData {
  id: string;
  accountId: string;
  environment: string;
  createdMs?: string;
  expiresMs?: string;
}

export interface ConnectionReply {
  data?: ConnectionData;
}

/**
 * Reconnect checks and repairs the broker link of an existing connection. No sign-in data is sent and nothing is sent to the market.
 * force_reconnection builds the link again even if it is alive. Forced reconnects are limited per account: see throttled and retry_after_ms.
 */
export interface ReconnectRequest {
  forceReconnection?: boolean;
}

/**
 * link_was_alive: the link answered before anything was changed; absent when it was not asked (a forced reconnect). link_was_recreated: this call built the link again.
 * throttled: a forced reconnect came too soon; the other fields then describe the last one and retry_after_ms is the wait. completed_ms: unix ms. actions: token_refreshed, caches_cleared, streams_restarted.
 */
export interface ReconnectData {
  id: string;
  accountId: string;
  environment: string;
  createdMs?: string;
  expiresMs?: string;
  linkWasAlive?: boolean;
  linkWasRecreated: boolean;
  tokensRefreshed: boolean;
  throttled: boolean;
  completedMs?: string;
  retryAfterMs?: string;
  actions: string[];
}

export interface ReconnectReply {
  data?: ReconnectData;
}

/**
 * Every field after free_margin is optional: omitted means the provider did not supply it (never zero).
 * profit: floating profit/loss of the open positions. margin_level: equity / margin x 100, only when margin > 0.
 */
export interface AccountSummaryReply {
  accountId: string;
  currency: string;
  balance?: string;
  equity?: string;
  margin?: string;
  freeMargin?: string;
  profit?: string;
  marginLevel?: string;
  leverage?: string;
  accountNumber: string;
  name: string;
}

export interface Instrument {
  id: string;
  name: string;
  digits: number;
  minQuantity?: string;
  maxQuantity?: string;
  quantityStep?: string;
  lotSize?: string;
  infoRouteId: string;
  tradeRouteId: string;
  tickSize?: string;
  tickValue?: string;
  baseCurrency: string;
  quoteCurrency: string;
  swapLong?: string;
  swapShort?: string;
  category: string;
  tradingEnabled?: boolean;
}

export interface InstrumentsReply {
  instruments: Instrument[];
}

export interface SymbolRequest {
  symbolId: string;
}

export interface Quote {
  symbolId: string;
  bid?: string;
  ask?: string;
  timestampMs?: string;
}

export interface Position {
  id: string;
  symbolId: string;
  side: string;
  quantity?: string;
  price?: string;
  stopLoss?: string;
  takeProfit?: string;
  stopLossOrderId: string;
  takeProfitOrderId: string;
  openedMs?: string;
  comment: string;
  profit?: string;
  swap?: string;
  commission?: string;
  margin?: string;
  currentPrice?: string;
}

export interface Order {
  id: string;
  symbolId: string;
  side: string;
  type: string;
  status: string;
  quantity?: string;
  price?: string;
  positionId: string;
  correlationId: string;
  stopLoss?: string;
  takeProfit?: string;
  openedMs?: string;
}

export interface Snapshot {
  positions: Position[];
  orders: Order[];
  timestampMs?: string;
}

export interface PlaceOrderRequest {
  clientRequestId?: string;
  symbolId: string;
  side: Side;
  type: OrderType;
  quantity: string;
  price?: string;
  stopLoss?: string;
  takeProfit?: string;
}

export interface CancelOrderRequest {
  clientRequestId?: string;
  orderId: string;
}

export interface ModifyOrderRequest {
  clientRequestId?: string;
  orderId: string;
  quantity?: string;
  price?: string;
  stopLoss?: ProtectionChange;
  takeProfit?: ProtectionChange;
}

export interface ClosePositionRequest {
  clientRequestId?: string;
  positionId: string;
  quantity: string;
}

export interface ModifyPositionRequest {
  clientRequestId?: string;
  positionId: string;
  stopLoss?: ProtectionChange;
  takeProfit?: ProtectionChange;
}

export interface Command {
  clientRequestId: string;
  operation: string;
  state: CommandState;
  correlationId: string;
  orderId: string;
  positionId: string;
  errorCode: string;
  updatedMs?: string;
  createdMs?: string;
  confirmedPosition?: Position;
  confirmedOrder?: Order;
  /** The connection the trade was sent on. Set by the SDK. Printing, JSON and spreading leave it out: see `commandToPlain`. */
  connectionId?: string;
  /** The type of the order (OrderSend only). Set by the SDK when it knows it. */
  orderType?: OrderType;
}

export interface GetCommandRequest {
  clientRequestId: string;
  operation: string;
}

export interface HistoryRequest {
  fromMs?: string | bigint;
  toMs?: string | bigint;
  limit?: number;
}

export interface Deal {
  id: string;
  orderId: string;
  positionId: string;
  symbolId: string;
  side: string;
  quantity?: string;
  price?: string;
  timestampMs?: string;
  profit?: string;
  commission?: string;
  swap?: string;
  entry: string;
}

export interface HistoryReply {
  deals: Deal[];
  hasMore: boolean;
  coverage: string;
}

export interface BarsRequest {
  symbolId: string;
  period: Period;
  fromMs?: string | bigint;
  toMs?: string | bigint;
  limit?: number;
}

export interface Bar {
  timestampMs?: string;
  open?: string;
  high?: string;
  low?: string;
  close?: string;
  volume: string;
}

export interface BarsReply {
  bars: Bar[];
  hasMore: boolean;
}

export interface SubscribeRequest {
  symbolIds: string[];
}

export interface StreamEvent {
  sequence: string;
  kind: string;
  delivery: string;
  snapshot?: Snapshot;
  quote?: Quote;
  timestampMs?: string;
  account?: AccountSummaryReply;
}

export interface CapabilitiesReply {
  provider: string;
  environment: string;
  quoteDelivery: string;
  tradeDelivery: string;
  orderTypes: string[];
  quantityUnit: string;
  liveVerified: boolean;
  quantityMappingVerified: boolean;
  configurationStatus: string;
  features: string[];
}

export interface RequiredMarginRequest {
  symbolId: string;
  side: Side;
  quantity: string;
}

/**
 * margin is in `currency` (the account currency); source names who computed it (for example "provider_estimate").
 */
export interface RequiredMarginReply {
  margin?: string;
  currency: string;
  source: string;
}

/**
 * One line of the connection log: kind is connection, command or provider; code is a stable token; no credentials ever appear.
 */
export interface JournalEntry {
  timestampMs?: string;
  kind: string;
  message: string;
  code: string;
}

export interface JournalReply {
  entries: JournalEntry[];
}

/** [accessor name, kind, label, required in a request] of every field. Used by codec.ts. */
export type FieldSpec = readonly [string, string, string, boolean];
export const FIELDS: Record<string, Record<string, FieldSpec>> = {
  Empty: {},
  AuthenticationRequest: {
    accessToken: ['AccessToken', 'string', '', false],
    refreshToken: ['RefreshToken', 'string', '', false],
    email: ['Email', 'string', '', false],
    password: ['Password', 'string', '', false],
    server: ['Server', 'string', '', false],
  },
  ProviderAccount: {
    accountId: ['AccountId', 'string', '', false],
    accountNumber: ['AccountNumber', 'string', '', false],
    name: ['Name', 'string', '', false],
    currency: ['Currency', 'string', '', false],
    live: ['Live', 'bool', '', false],
  },
  AuthenticationReply: {
    grantId: ['GrantId', 'string', '', false],
    accounts: ['Accounts', 'message:ProviderAccount', 'repeated', false],
  },
  ConnectRequest: {
    grantId: ['GrantId', 'string', '', false],
    accountId: ['AccountId', 'string', '', true],
  },
  ConnectionData: {
    id: ['Id', 'string', '', false],
    accountId: ['AccountId', 'string', '', false],
    environment: ['Environment', 'string', '', false],
    createdMs: ['CreatedMs', 'int64', '', false],
    expiresMs: ['ExpiresMs', 'int64', '', false],
  },
  ConnectionReply: {
    data: ['Data', 'message:ConnectionData', '', false],
  },
  ReconnectRequest: {
    forceReconnection: ['ForceReconnection', 'bool', 'optional', false],
  },
  ReconnectData: {
    id: ['Id', 'string', '', false],
    accountId: ['AccountId', 'string', '', false],
    environment: ['Environment', 'string', '', false],
    createdMs: ['CreatedMs', 'int64', '', false],
    expiresMs: ['ExpiresMs', 'int64', '', false],
    linkWasAlive: ['LinkWasAlive', 'bool', 'optional', false],
    linkWasRecreated: ['LinkWasRecreated', 'bool', '', false],
    tokensRefreshed: ['TokensRefreshed', 'bool', '', false],
    throttled: ['Throttled', 'bool', '', false],
    completedMs: ['CompletedMs', 'int64', '', false],
    retryAfterMs: ['RetryAfterMs', 'int64', '', false],
    actions: ['Actions', 'string', 'repeated', false],
  },
  ReconnectReply: {
    data: ['Data', 'message:ReconnectData', '', false],
  },
  AccountSummaryReply: {
    accountId: ['AccountId', 'string', '', false],
    currency: ['Currency', 'string', '', false],
    balance: ['Balance', 'decimal', '', false],
    equity: ['Equity', 'decimal', '', false],
    margin: ['Margin', 'decimal', '', false],
    freeMargin: ['FreeMargin', 'decimal', '', false],
    profit: ['Profit', 'decimal', '', false],
    marginLevel: ['MarginLevel', 'decimal', '', false],
    leverage: ['Leverage', 'decimal', '', false],
    accountNumber: ['AccountNumber', 'string', '', false],
    name: ['Name', 'string', '', false],
  },
  Instrument: {
    id: ['Id', 'string', '', false],
    name: ['Name', 'string', '', false],
    digits: ['Digits', 'int32', '', false],
    minQuantity: ['MinQuantity', 'decimal', '', false],
    maxQuantity: ['MaxQuantity', 'decimal', '', false],
    quantityStep: ['QuantityStep', 'decimal', '', false],
    lotSize: ['LotSize', 'decimal', '', false],
    infoRouteId: ['InfoRouteId', 'string', '', false],
    tradeRouteId: ['TradeRouteId', 'string', '', false],
    tickSize: ['TickSize', 'decimal', '', false],
    tickValue: ['TickValue', 'decimal', '', false],
    baseCurrency: ['BaseCurrency', 'string', '', false],
    quoteCurrency: ['QuoteCurrency', 'string', '', false],
    swapLong: ['SwapLong', 'decimal', '', false],
    swapShort: ['SwapShort', 'decimal', '', false],
    category: ['Category', 'string', '', false],
    tradingEnabled: ['TradingEnabled', 'bool', 'optional', false],
  },
  InstrumentsReply: {
    instruments: ['Instruments', 'message:Instrument', 'repeated', false],
  },
  SymbolRequest: {
    symbolId: ['SymbolId', 'string', '', true],
  },
  Quote: {
    symbolId: ['SymbolId', 'string', '', false],
    bid: ['Bid', 'decimal', '', false],
    ask: ['Ask', 'decimal', '', false],
    timestampMs: ['TimestampMs', 'int64', '', false],
  },
  Position: {
    id: ['Id', 'string', '', false],
    symbolId: ['SymbolId', 'string', '', false],
    side: ['Side', 'string', '', false],
    quantity: ['Quantity', 'decimal', '', false],
    price: ['Price', 'decimal', '', false],
    stopLoss: ['StopLoss', 'decimal', '', false],
    takeProfit: ['TakeProfit', 'decimal', '', false],
    stopLossOrderId: ['StopLossOrderId', 'string', '', false],
    takeProfitOrderId: ['TakeProfitOrderId', 'string', '', false],
    openedMs: ['OpenedMs', 'int64', '', false],
    comment: ['Comment', 'string', '', false],
    profit: ['Profit', 'decimal', '', false],
    swap: ['Swap', 'decimal', '', false],
    commission: ['Commission', 'decimal', '', false],
    margin: ['Margin', 'decimal', '', false],
    currentPrice: ['CurrentPrice', 'decimal', '', false],
  },
  Order: {
    id: ['Id', 'string', '', false],
    symbolId: ['SymbolId', 'string', '', false],
    side: ['Side', 'string', '', false],
    type: ['Type', 'string', '', false],
    status: ['Status', 'string', '', false],
    quantity: ['Quantity', 'decimal', '', false],
    price: ['Price', 'decimal', '', false],
    positionId: ['PositionId', 'string', '', false],
    correlationId: ['CorrelationId', 'string', '', false],
    stopLoss: ['StopLoss', 'decimal', '', false],
    takeProfit: ['TakeProfit', 'decimal', '', false],
    openedMs: ['OpenedMs', 'int64', '', false],
  },
  Snapshot: {
    positions: ['Positions', 'message:Position', 'repeated', false],
    orders: ['Orders', 'message:Order', 'repeated', false],
    timestampMs: ['TimestampMs', 'int64', '', false],
  },
  PlaceOrderRequest: {
    clientRequestId: ['ClientRequestId', 'string', '', false],
    symbolId: ['SymbolId', 'string', '', true],
    side: ['Side', 'string', '', true],
    type: ['Type', 'string', '', true],
    quantity: ['Quantity', 'decimal', '', true],
    price: ['Price', 'decimal', '', false],
    stopLoss: ['StopLoss', 'decimal', '', false],
    takeProfit: ['TakeProfit', 'decimal', '', false],
  },
  CancelOrderRequest: {
    clientRequestId: ['ClientRequestId', 'string', '', false],
    orderId: ['OrderId', 'string', '', true],
  },
  ModifyOrderRequest: {
    clientRequestId: ['ClientRequestId', 'string', '', false],
    orderId: ['OrderId', 'string', '', true],
    quantity: ['Quantity', 'decimal', '', false],
    price: ['Price', 'decimal', '', false],
    stopLoss: ['StopLoss', 'protection', '', false],
    takeProfit: ['TakeProfit', 'protection', '', false],
  },
  ClosePositionRequest: {
    clientRequestId: ['ClientRequestId', 'string', '', false],
    positionId: ['PositionId', 'string', '', true],
    quantity: ['Quantity', 'decimal', '', true],
  },
  ModifyPositionRequest: {
    clientRequestId: ['ClientRequestId', 'string', '', false],
    positionId: ['PositionId', 'string', '', true],
    stopLoss: ['StopLoss', 'protection', '', false],
    takeProfit: ['TakeProfit', 'protection', '', false],
  },
  Command: {
    clientRequestId: ['ClientRequestId', 'string', '', false],
    operation: ['Operation', 'string', '', false],
    state: ['State', 'enum:CommandState', '', false],
    correlationId: ['CorrelationId', 'string', '', false],
    orderId: ['OrderId', 'string', '', false],
    positionId: ['PositionId', 'string', '', false],
    errorCode: ['ErrorCode', 'string', '', false],
    updatedMs: ['UpdatedMs', 'int64', '', false],
    createdMs: ['CreatedMs', 'int64', '', false],
    confirmedPosition: ['ConfirmedPosition', 'message:Position', '', false],
    confirmedOrder: ['ConfirmedOrder', 'message:Order', '', false],
  },
  GetCommandRequest: {
    clientRequestId: ['ClientRequestId', 'string', '', true],
    operation: ['Operation', 'string', '', true],
  },
  HistoryRequest: {
    fromMs: ['FromMs', 'int64', '', false],
    toMs: ['ToMs', 'int64', '', false],
    limit: ['Limit', 'int32', '', false],
  },
  Deal: {
    id: ['Id', 'string', '', false],
    orderId: ['OrderId', 'string', '', false],
    positionId: ['PositionId', 'string', '', false],
    symbolId: ['SymbolId', 'string', '', false],
    side: ['Side', 'string', '', false],
    quantity: ['Quantity', 'decimal', '', false],
    price: ['Price', 'decimal', '', false],
    timestampMs: ['TimestampMs', 'int64', '', false],
    profit: ['Profit', 'decimal', '', false],
    commission: ['Commission', 'decimal', '', false],
    swap: ['Swap', 'decimal', '', false],
    entry: ['Entry', 'string', '', false],
  },
  HistoryReply: {
    deals: ['Deals', 'message:Deal', 'repeated', false],
    hasMore: ['HasMore', 'bool', '', false],
    coverage: ['Coverage', 'string', '', false],
  },
  BarsRequest: {
    symbolId: ['SymbolId', 'string', '', true],
    period: ['Period', 'string', '', true],
    fromMs: ['FromMs', 'int64', '', false],
    toMs: ['ToMs', 'int64', '', false],
    limit: ['Limit', 'int32', '', false],
  },
  Bar: {
    timestampMs: ['TimestampMs', 'int64', '', false],
    open: ['Open', 'decimal', '', false],
    high: ['High', 'decimal', '', false],
    low: ['Low', 'decimal', '', false],
    close: ['Close', 'decimal', '', false],
    volume: ['Volume', 'string', '', false],
  },
  BarsReply: {
    bars: ['Bars', 'message:Bar', 'repeated', false],
    hasMore: ['HasMore', 'bool', '', false],
  },
  SubscribeRequest: {
    symbolIds: ['SymbolIds', 'string', 'repeated', true],
  },
  StreamEvent: {
    sequence: ['Sequence', 'uint64', '', false],
    kind: ['Kind', 'string', '', false],
    delivery: ['Delivery', 'string', '', false],
    snapshot: ['Snapshot', 'message:Snapshot', '', false],
    quote: ['Quote', 'message:Quote', '', false],
    timestampMs: ['TimestampMs', 'int64', '', false],
    account: ['Account', 'message:AccountSummaryReply', '', false],
  },
  CapabilitiesReply: {
    provider: ['Provider', 'string', '', false],
    environment: ['Environment', 'string', '', false],
    quoteDelivery: ['QuoteDelivery', 'string', '', false],
    tradeDelivery: ['TradeDelivery', 'string', '', false],
    orderTypes: ['OrderTypes', 'string', 'repeated', false],
    quantityUnit: ['QuantityUnit', 'string', '', false],
    liveVerified: ['LiveVerified', 'bool', '', false],
    quantityMappingVerified: ['QuantityMappingVerified', 'bool', '', false],
    configurationStatus: ['ConfigurationStatus', 'string', '', false],
    features: ['Features', 'string', 'repeated', false],
  },
  RequiredMarginRequest: {
    symbolId: ['SymbolId', 'string', '', true],
    side: ['Side', 'string', '', true],
    quantity: ['Quantity', 'decimal', '', true],
  },
  RequiredMarginReply: {
    margin: ['Margin', 'decimal', '', false],
    currency: ['Currency', 'string', '', false],
    source: ['Source', 'string', '', false],
  },
  JournalEntry: {
    timestampMs: ['TimestampMs', 'int64', '', false],
    kind: ['Kind', 'string', '', false],
    message: ['Message', 'string', '', false],
    code: ['Code', 'string', '', false],
  },
  JournalReply: {
    entries: ['Entries', 'message:JournalEntry', 'repeated', false],
  },
};
