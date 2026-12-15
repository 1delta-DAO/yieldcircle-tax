/**
 * The contract between the milestones (docs/implementation-plan.md § M0).
 * Core does no I/O: everything that reaches the network is a `Fetchers` method.
 */

export type Chain = 'solana' | `eip155:${number}`
/** Which index a wallet lives in: base58 → solana, 0x… → evm (all EVM chains at once). */
export type Family = 'solana' | 'evm'

/** One row of `/accounts/:a/events`, the fields we use. */
export interface IndexEvent {
  chain: Chain
  txHash: string
  logIndex: number
  seq: number
  blockTs: string
  family: string
  lenderKey: string
  lenderName: string
  marketUid: string
  marketName: string
  posId: string
  kind: string
  side: string
  asset: string
  symbol: string
  decimals: number
  amountRaw: string
  amountUsd: number | null
}

export interface TxDetail {
  chain: Chain
  txHash: string
  blockTs: string
  /** false when the transaction failed: no economic effect, but the fee was still paid */
  ok: boolean
  feePayer: string
  /** network fee (base + priority, plus the L1 fee on OP-stack chains), when the wallet paid it */
  fee: { asset: string; raw: bigint }[]
  /** Jito tips and similar transfers to block builders */
  tips: { asset: string; raw: bigint; to: string }[]
  rent: { account: string; raw: bigint; dir: 'paid' | 'refunded'; to?: string }[]
  /** the wallet's net token changes, fee, tips and rent taken out; native SOL is the wSOL mint */
  deltas: { asset: string; raw: bigint; decimals?: number }[]
  /** instruction names, for the coverage gate */
  instructions: string[]
}

export type PriceSource = 'coin' | 'onchain' | 'derived'

export interface Price {
  value: number
  at: string
  source: PriceSource
  granularity: string
}

/** A price series: points sorted by time, `t` in unix seconds. */
export interface Series {
  points: [t: number, price: number][]
  source: PriceSource
  granularity: string
  /** the CoinGecko coin id or `network:pool` the series came from */
  ref: string
}

export type RowType =
  | 'deposit'
  | 'withdraw'
  | 'borrow'
  | 'repay'
  | 'liquidation'
  | 'liquidation_repay'
  | 'claim'
  | 'swap_out'
  | 'swap_in'
  | 'fee'
  | 'rent_paid'
  | 'rent_refund'
  | 'not_covered'

export type Flag =
  | 'price_gap'
  | 'derived'
  | 'no_price'
  | 'not_covered'
  | 'rent_unrefunded'
  | 'rent_refund_elsewhere'
  | 'fee_paid_by_other'
  | 'unmapped'
  | 'unmatched_delta'
  | 'amount_from_chain'
  | 'amount_missing'
  | 'jito_tip'
  | 'tx_failed'
  | 'tx_unread'
  | 'truncated'

/** One economic effect. The columns of design.md § 5, plus `wallet` (a report may span several). */
export interface Row {
  time: string
  wallet: string
  chain: Chain
  tx: string
  venue: string
  market: string
  position: string
  /** a RowType, or an unknown index kind kept as-is with the `unmapped` flag */
  type: RowType | string
  asset: string
  symbol: string
  /** decimal string, full precision */
  amount: string
  price: number | null
  value: number | null
  currency: string
  priceTime: string | null
  priceSource: PriceSource | null
  granularity: string | null
  feeAmount: string | null
  feeAsset: string | null
  feeSymbol: string | null
  feeValue: number | null
  indexValueUsd: number | null
  flags: Flag[]
  /** ordering keys, not exported */
  logIndex: number
  seq: number
}

export interface PositionSummary {
  wallet: string
  chain: Chain
  venue: string
  market: string
  marketUid: string
  lenderKey: string
  position: string
  side: string
  asset: string
  symbol: string
  /** token amounts as decimal strings, values in the report currency */
  in: { amount: string; value: number | null }
  out: { amount: string; value: number | null }
  status: 'open' | 'closed' | 'unknown'
  /** out − in for a supply position closed in the year (earned), in − out … for a borrow (paid) */
  interest: string | null
  events: number
  /** a position carried into the year: what it held on 1 January, and when the round began */
  opening?: { amount: string; since: string }
  /** time of its first and last event in the year */
  from?: string
  to?: string
  /** set when the position was emptied and filled again in the year: this entry is round `round` of `rounds` */
  round?: number
  rounds?: number
}

export interface CoverageResult {
  wallet: string
  accounts: { venue: string; account: string; chainTx: number; indexHas: number }[]
  missing: { venue: string; account: string; sig: string; blockTs: string; instructions: string[]; class: TxClass }[]
}

export type TxClass = 'economic' | 'setup' | 'unknown'

export interface Truncation {
  wallet: string
  reason: string
  kind?: string
  protocol?: string
  chain?: Chain
}

export interface EventsQuery {
  limit: number
  since?: string
  /** Solana only: rows before this time (exclusive) */
  until?: string
  kinds?: string[]
  protocols?: string[]
  /** EVM only: one chain */
  chain?: Chain
}

export interface SignatureInfo {
  sig: string
  blockTime: number
  ok: boolean
}

export interface OpenPosition {
  marketUid: string
  posId: string
  side: string
}

/** Passed into core; the Worker and the CLI implement them. */
export interface Fetchers {
  /** one page of `/accounts/:a/events`, newest first, mapped to IndexEvent */
  events(wallet: string, family: Family, q: EventsQuery): Promise<IndexEvent[]>
  /** what the wallet holds now (`/positions/:a`) */
  openPositions(wallet: string, family: Family): Promise<OpenPosition[]>
  /** raw RPC JSON: Solana getTransaction (jsonParsed), EVM { tx, receipt } */
  tx(chain: Chain, hash: string): Promise<unknown | null>
  /** Solana: the position accounts the wallet owns now */
  positionAccounts(wallet: string): Promise<{ venue: string; account: string }[]>
  /** Solana: getSignaturesForAddress back to `fromTs` (unix seconds) */
  signatures(account: string, fromTs: number): Promise<SignatureInfo[]>
  /** CoinGecko id for (chain, token address), or null */
  coinId(chain: Chain, asset: string): Promise<string | null>
  /** `/coins/{id}/market_chart/range` points, unix seconds */
  coinSeries(id: string, currency: string, from: number, to: number): Promise<[number, number][]>
  /** the top pool for a token on CoinGecko's onchain API, or null */
  topPool(chain: Chain, asset: string): Promise<string | null>
  /** onchain OHLCV close prices in USD, unix seconds */
  poolSeries(chain: Chain, pool: string, asset: string, timeframe: 'hour' | 'day', from: number, to: number): Promise<[number, number][]>
  /** symbol and decimals of a token the index has no row for (a swap leg) */
  tokenMeta(chain: Chain, asset: string): Promise<{ symbol: string; decimals: number } | null>
}

export interface Progress {
  (stage: string, done: number, total: number): void
}
