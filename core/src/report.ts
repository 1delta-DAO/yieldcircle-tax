import { CHAINS, canonicalAsset, nativeAsset } from './chains.js'
import { coverageGate } from './coverage.js'
import { protocolKeyOf, yearEvents } from './events.js'
import { deriveFromIndex, loadPrices, priceGap, type PriceBook } from './prices.js'
import { fillAmounts, lacksAmount, swapLegs } from './swaps.js'
import { evmTxDetail } from './tx/evm.js'
import { solanaTxDetail } from './tx/solana.js'
import type {
  Chain,
  CoverageResult,
  Fetchers,
  Flag,
  IndexEvent,
  OpenPosition,
  PositionSummary,
  Progress,
  Row,
  RowType,
  Truncation,
  TxDetail,
} from './types.js'
import { familyOf, formatUnits, groupBy, mapLimit, toNum, unix, yearBounds } from './util.js'

/** Index kind → row type (plan § M5). Anything else is kept as its own type, flagged `unmapped`. */
export const KIND_TO_ROW: Record<string, RowType> = {
  deposit: 'deposit',
  withdraw: 'withdraw',
  borrow: 'borrow',
  repay: 'repay',
  liquidated: 'liquidation',
  claim: 'claim',
}

/**
 * The row type of an index event. The index books a liquidation as two events: the collateral
 * seized (`liquidation`) and, on the borrow side, the debt it cleared (`liquidation_repay`). Only
 * the first is a disposal; the second is what it was sold for.
 */
export const rowTypeOf = (e: Pick<IndexEvent, 'kind' | 'side'>): RowType | undefined =>
  e.kind === 'liquidated' && e.side === 'borrow' ? 'liquidation_repay' : KIND_TO_ROW[e.kind]

const VENUES: Record<string, string> = {
  KAMINO: 'Kamino',
  PROJECT_0: 'Project 0',
  JUPITER_LEND: 'Jupiter Lend',
  SAVE: 'Save',
  LOOPSCALE: 'Loopscale',
  JUPITER_OFFERBOOK: 'Jupiter Offerbook',
}
const GATE_VENUES: Record<string, string> = { kamino: 'Kamino', project0: 'Project 0', 'jupiter-lend': 'Jupiter Lend' }
export const venueOf = (e: Pick<IndexEvent, 'lenderKey' | 'lenderName'>) =>
  VENUES[protocolKeyOf(e.lenderKey)] ?? e.lenderName ?? e.lenderKey
const marketOf = (e: IndexEvent) => e.marketName || e.lenderName || e.marketUid

/** Order keys inside a transaction: the index's events, then swaps, rent and fees. */
const ORDER = { swap: 1_000_000, rent: 2_000_000, fee: 3_000_000, gap: 4_000_000 }

export interface Report {
  year: number
  currency: string
  wallets: string[]
  generatedAt: string
  rows: Row[]
  positions: PositionSummary[]
  coverage: CoverageResult[]
  truncated: Truncation[]
  /** false: index-only, no fees, rent, swap legs or coverage check (no chain reads) */
  chainReads: boolean
  summary: ReportSummary
}

export interface ReportSummary {
  rows: number
  transactions: number
  byType: Record<string, number>
  feesValue: number
  feesUnpriced: number
  /** SOL paid into rent in the year and not refunded in it (decimal SOL) */
  rentLocked: string
  notCovered: number
  flagged: Record<string, number>
  prices: { coin: number; onchain: number; derived: number; none: number }
}

export interface ReportOptions {
  now?: Date
  onProgress?: Progress
  /** run the Solana coverage gate (default true) */
  coverage?: boolean
  /**
   * read transactions and accounts from the chain (default true). Off, the report holds the
   * index's events only: no fees, rent, loop swaps or coverage check, and it says so once.
   */
  chainReads?: boolean
  concurrency?: number
}

interface Draft extends Omit<Row, 'price' | 'value' | 'priceTime' | 'priceSource' | 'granularity' | 'feeValue'> {
  decimalsKnown: boolean
}

/**
 * The whole pipeline (plan § M5): events → coverage gate → transaction detail → prices → rows.
 * Rows are sorted by time, then transaction, then log index.
 */
export async function buildReport(
  wallets: string[],
  year: number,
  currency: string,
  f: Fetchers,
  opts: ReportOptions = {},
): Promise<Report> {
  const progress: Progress = opts.onProgress ?? (() => {})
  const chain = opts.chainReads !== false
  const conc = opts.concurrency ?? 6
  const drafts: Draft[] = []
  const coverage: CoverageResult[] = []
  const truncated: Truncation[] = []
  const allEvents: { wallet: string; e: IndexEvent }[] = []
  const priorEvents: { wallet: string; e: IndexEvent }[] = []
  let laterEvents: { wallet: string; e: IndexEvent }[] | null = null
  const open = new Map<string, OpenPosition[] | null>()
  const metaCache = new Map<string, Promise<{ symbol: string; decimals: number } | null>>()
  const tokenMeta = (chain: Chain, asset: string) => {
    const k = `${chain}|${asset}`
    if (!metaCache.has(k)) metaCache.set(k, f.tokenMeta(chain, asset).catch(() => null))
    return metaCache.get(k)!
  }

  for (const [wi, wallet] of wallets.entries()) {
    const family = familyOf(wallet)
    progress(`events ${wi + 1}/${wallets.length}`, 0, 1)
    const ye = await yearEvents(wallet, family, year, f, opts.now)
    truncated.push(...ye.truncated)
    for (const e of ye.events) allEvents.push({ wallet, e })
    if (ye.priorComplete) for (const e of ye.prior) priorEvents.push({ wallet, e })
    else if (ye.prior.length)
      truncated.push({ wallet, reason: `history before ${year} could not all be read: positions carried into ${year} are not given an opening balance` })
    if (ye.later) for (const e of ye.later) (laterEvents ??= []).push({ wallet, e })
    open.set(wallet, await f.openPositions(wallet, family).catch(() => null))
    progress(`events ${wi + 1}/${wallets.length}`, 1, 1)

    // the coverage gate: what the chain has and the index does not
    let setupTx: { sig: string; blockTs: string }[] = []
    if (family === 'solana' && chain && opts.coverage !== false) {
      progress(`coverage ${wi + 1}/${wallets.length}`, 0, 1)
      const indexTx = new Set(ye.events.map((e) => e.txHash))
      const cov = await coverageGate({ wallet, year, indexTx }, f).catch((e) => {
        // the gate failing must not pass for "nothing missing"
        truncated.push({ wallet, reason: `the coverage check could not run: ${e instanceof Error ? e.message : e}` })
        return null
      })
      setupTx = cov?.setupTx ?? []
      if (cov) coverage.push({ wallet: cov.wallet, accounts: cov.accounts, missing: cov.missing })
      for (const m of cov?.missing ?? []) {
        if (m.class === 'setup') continue
        drafts.push({
          ...blank(wallet, 'solana', m.sig, m.blockTs),
          venue: GATE_VENUES[m.venue] ?? m.venue,
          market: m.instructions.join(' '),
          position: m.account,
          type: 'not_covered',
          flags: ['not_covered'],
          logIndex: ORDER.gap,
        })
      }
      progress(`coverage ${wi + 1}/${wallets.length}`, 1, 1)
    }

    // one transaction detail per hash
    const byTx = groupBy(ye.events, (e) => `${e.chain}|${e.txHash}`)
    const txs: { chain: Chain; hash: string; events: IndexEvent[]; time?: string }[] = [...byTx.values()].map((evs) => ({
      chain: evs[0]!.chain,
      hash: evs[0]!.txHash,
      events: evs,
    }))
    for (const s of setupTx) txs.push({ chain: 'solana', hash: s.sig, events: [], time: s.blockTs })
    let done = 0
    const txErrors: string[] = []
    // with chain reads off, still read the few transactions whose amount the index lacks
    const read = (t: (typeof txs)[number]) => chain || t.events.some(lacksAmount)
    const toRead = txs.filter(read).length
    const details = await mapLimit(txs, conc, async (t) => {
      if (!read(t)) return null
      const raw = await f.tx(t.chain, t.hash).catch((e) => {
        txErrors.push(`${t.hash}: ${e instanceof Error ? e.message : e}`)
        return null
      })
      progress(`transactions ${wi + 1}/${wallets.length}`, ++done, toRead)
      if (!raw) return null
      return t.chain === 'solana' ? solanaTxDetail(raw, wallet, t.hash) : evmTxDetail(raw, wallet, t.chain)
    })

    if (txErrors.length)
      truncated.push({ wallet, reason: `${txErrors.length} transactions could not be read (first: ${txErrors[0]})` })
    for (const [i, t] of txs.entries()) {
      const d = details[i] ?? null
      // a setup transaction we could not read has no rows at all: keep it visible
      if (!d && t.events.length === 0) {
        drafts.push({ ...blank(wallet, t.chain, t.hash, t.time ?? ''), venue: 'Setup', type: 'fee', flags: ['tx_unread'], logIndex: ORDER.fee })
        continue
      }
      drafts.push(...(await txRows(wallet, t.chain, t.hash, t.events, d, tokenMeta, chain)))
    }
  }

  // rent paid in the year and not refunded in it
  const refunded = new Set(drafts.filter((r) => r.type === 'rent_refund').map((r) => r.position))
  for (const r of drafts) if (r.type === 'rent_paid' && !refunded.has(r.position)) r.flags.push('rent_unrefunded')

  // prices
  progress('prices', 0, 1)
  const needs = drafts.filter((d) => d.asset).map((d) => ({ chain: d.chain, asset: d.asset }))
  for (const d of drafts) if (d.feeAsset) needs.push({ chain: d.chain, asset: d.feeAsset })
  const book = await loadPrices(needs, currency, year, f, {
    now: opts.now,
    onProgress: (a, b) => progress('prices', a, b),
  })
  if (book.errors.length)
    truncated.push({ wallet: '', reason: `prices could not be loaded for ${book.errors.length} tokens (first: ${book.errors[0]})` })
  const rows = drafts.map((d) => priceRow(d, book)).sort(compareRows)

  if (!chain)
    truncated.unshift({
      wallet: '',
      reason: 'Index-only report: chain reads are off, so network fees, Jito tips, rent, loop swaps and the coverage check are not included.',
    })
  const yearOver = Date.parse(`${year + 1}-01-01T00:00:00Z`) <= (opts.now ?? new Date()).getTime()
  const positions = summarizePositions(allEvents, rows, open, priorEvents, yearOver ? (laterEvents ?? []) : null)
  // interest from incomplete history is wrong, not approximate: drop it where the index was capped
  for (const p of positions) {
    const protocol = protocolKeyOf(p.lenderKey)
    const capped = truncated.some(
      (t) => t.wallet === p.wallet && (t.protocol ? t.protocol === protocol : t.chain ? t.chain === p.chain : /index serves/.test(t.reason)),
    )
    if (capped) p.interest = null
  }
  return {
    year,
    currency: currency.toUpperCase(),
    wallets,
    generatedAt: (opts.now ?? new Date()).toISOString(),
    rows,
    positions,
    coverage,
    truncated,
    chainReads: chain,
    summary: summarize(rows),
  }
}

function blank(wallet: string, chain: Chain, tx: string, time: string): Draft {
  return {
    time,
    wallet,
    chain,
    tx,
    venue: '',
    market: '',
    position: '',
    type: '',
    asset: '',
    symbol: '',
    amount: '',
    currency: '',
    feeAmount: null,
    feeAsset: null,
    feeSymbol: null,
    indexValueUsd: null,
    flags: [],
    logIndex: 0,
    seq: 0,
    decimalsKnown: true,
  }
}

/** The rows one transaction gives for one wallet. */
export async function txRows(
  wallet: string,
  chain: Chain,
  hash: string,
  events: IndexEvent[],
  d: TxDetail | null,
  tokenMeta: (chain: Chain, asset: string) => Promise<{ symbol: string; decimals: number } | null>,
  chainReads = true,
): Promise<Draft[]> {
  const out: Draft[] = []
  const time = events[0]?.blockTs ?? d?.blockTs ?? ''
  const first = events[0]
  const ctx = {
    venue: first ? venueOf(first) : d?.instructions.length ? 'Setup' : '',
    market: first ? marketOf(first) : (d?.instructions.join(' ') ?? ''),
    position: first?.posId ?? '',
  }
  const native = CHAINS[chain]
  // an EVM chain missing from the table: 18 decimals is the EVM norm; its price shows as missing
  const nat = native ?? { nativeSymbol: chain === 'solana' ? 'SOL' : 'NATIVE', nativeDecimals: chain === 'solana' ? 9 : 18 }

  // an amount the index lacks is read from the transaction, before anything is built on it
  const fill = d ? fillAmounts(d, events) : { filled: new Set<IndexEvent>(), open: new Set(events.filter(lacksAmount)) }
  for (const e of events) {
    const type = rowTypeOf(e)
    const known = e.decimals >= 0
    out.push({
      ...blank(wallet, chain, hash, e.blockTs),
      venue: venueOf(e),
      market: marketOf(e),
      position: e.posId,
      type: type ?? e.kind,
      asset: e.asset,
      symbol: e.symbol,
      amount: known ? formatUnits(BigInt(e.amountRaw), e.decimals) : e.amountRaw,
      indexValueUsd: e.amountUsd,
      flags: [...(type ? [] : (['unmapped'] as Flag[])), ...(fill.filled.has(e) ? (['amount_from_chain'] as Flag[]) : fill.open.has(e) ? (['amount_missing'] as Flag[]) : [])],
      logIndex: e.logIndex,
      seq: e.seq,
      decimalsKnown: known,
    })
  }
  // the transaction could not be read: its fee, rent and swap legs are unknown, and the rows say so
  if (!d) {
    if (chainReads) for (const r of out) r.flags.push('tx_unread')
    return out
  }
  // index-only report: the transaction was read for its amount alone
  if (!chainReads) return out

  // swap legs: what the balance changes show beyond the index's events
  const decimalsOf = new Map<string, number>()
  for (const e of events) if (e.decimals >= 0) decimalsOf.set(canonicalAsset(chain, e.asset), e.decimals)
  for (const x of d.deltas) if (x.decimals !== undefined) decimalsOf.set(canonicalAsset(chain, x.asset), x.decimals)
  const symbolOf = new Map<string, string>()
  for (const e of events) symbolOf.set(canonicalAsset(chain, e.asset), e.symbol)
  for (const [i, leg] of swapLegs(d, events).entries()) {
    let decimals = decimalsOf.get(leg.asset)
    let symbol = symbolOf.get(leg.asset)
    if (leg.asset === nativeAsset(chain) || leg.asset === 'native') {
      decimals ??= native?.nativeDecimals
      symbol ??= native?.nativeSymbol
    }
    if (decimals === undefined || !symbol) {
      const m = await tokenMeta(chain, leg.asset)
      decimals ??= m?.decimals
      symbol ||= m?.symbol
    }
    const abs = leg.raw < 0n ? -leg.raw : leg.raw
    out.push({
      ...blank(wallet, chain, hash, time),
      ...ctx,
      type: leg.type,
      asset: leg.asset,
      symbol: symbol ?? '',
      amount: decimals !== undefined ? formatUnits(abs, decimals) : abs.toString(),
      flags: leg.unmatched ? ['unmatched_delta'] : [],
      logIndex: ORDER.swap + i,
      decimalsKnown: decimals !== undefined,
    })
  }

  // rent (Solana)
  const sol = nat
  for (const [i, r] of d.rent.entries()) {
    const flags: Flag[] = r.dir === 'refunded' && r.to ? ['rent_refund_elsewhere'] : []
    out.push({
      ...blank(wallet, chain, hash, time),
      ...ctx,
      position: r.account,
      type: r.dir === 'paid' ? 'rent_paid' : 'rent_refund',
      asset: nativeAsset(chain),
      symbol: sol.nativeSymbol,
      amount: formatUnits(r.raw, sol.nativeDecimals),
      flags,
      logIndex: ORDER.rent + i,
    })
  }

  // tips
  for (const [i, t] of d.tips.entries())
    out.push({
      ...blank(wallet, chain, hash, time),
      ...ctx,
      type: 'fee',
      asset: nativeAsset(chain),
      symbol: sol.nativeSymbol,
      amount: formatUnits(t.raw, sol.nativeDecimals),
      flags: ['jito_tip'],
      logIndex: ORDER.fee + 1 + i,
    })

  // the network fee: on the transaction's first row, or a row of its own
  const feeRaw = d.fee.reduce((s, x) => s + x.raw, 0n)
  const paidByOther = d.feePayer.toLowerCase() !== wallet.toLowerCase()
  if (feeRaw > 0n || paidByOther) {
    if (out.length === 0)
      out.push({
        ...blank(wallet, chain, hash, time),
        ...ctx,
        type: 'fee',
        asset: nativeAsset(chain),
        symbol: sol.nativeSymbol,
        amount: formatUnits(feeRaw, sol.nativeDecimals),
        logIndex: ORDER.fee,
      })
    const head = out.reduce((a, b) => (compareRows(a, b) <= 0 ? a : b))
    if (feeRaw > 0n) {
      head.feeAmount = formatUnits(feeRaw, sol.nativeDecimals)
      head.feeAsset = nativeAsset(chain)
      head.feeSymbol = sol.nativeSymbol
    }
    if (paidByOther) head.flags.push('fee_paid_by_other')
  }
  if (!d.ok) for (const r of out) r.flags.push('tx_failed')
  return out
}

function priceRow(d: Draft, book: PriceBook): Row {
  const { decimalsKnown, ...base } = d
  const row: Row = {
    ...base,
    currency: book.currency.toUpperCase(),
    price: null,
    value: null,
    priceTime: null,
    priceSource: null,
    granularity: null,
    feeValue: null,
  }
  const ts = unix(d.time)
  const fx = book.fx(ts)
  if (d.asset && d.amount && decimalsKnown) {
    const amount = toNum(d.amount)
    let p = book.at(d.chain, d.asset, ts)
    if (!p) {
      p = deriveFromIndex(amount, d.indexValueUsd, fx, ts)
      if (p) row.flags.push('derived')
    }
    if (p) {
      row.price = p.value
      row.value = amount * p.value
      row.priceTime = p.at
      row.priceSource = p.source
      row.granularity = p.granularity
      if (p.source !== 'derived' && priceGap(row.value, fx, d.indexValueUsd)) row.flags.push('price_gap')
    } else row.flags.push('no_price')
  } else if (d.asset && d.amount) row.flags.push('no_price')
  if (d.feeAmount && d.feeAsset) {
    const p = book.at(d.chain, d.feeAsset, ts)
    row.feeValue = p ? toNum(d.feeAmount) * p.value : null
  }
  return row
}

export function compareRows(a: Pick<Row, 'time' | 'tx' | 'logIndex' | 'seq'>, b: Pick<Row, 'time' | 'tx' | 'logIndex' | 'seq'>) {
  return (
    (a.time < b.time ? -1 : a.time > b.time ? 1 : 0) ||
    (a.tx < b.tx ? -1 : a.tx > b.tx ? 1 : 0) ||
    a.logIndex - b.logIndex ||
    a.seq - b.seq
  )
}

const IN_KINDS = new Set(['deposit', 'borrow'])
const OUT_KINDS = new Set(['withdraw', 'repay', 'liquidated', 'redeemed'])

/**
 * Per position (wallet, market, position account, side): what went in and out in the year, in
 * tokens and in currency at the time. Interest is out − in (supply: earned; borrow: paid), and only
 * for a position the index no longer holds, that started with an inflow and was never liquidated.
 * A position emptied and filled again gives one entry per round.
 *
 * `prior` is the index's history from before the year. A round still running when the year began
 * carries its balance in as `opening`, and its interest is out − in − opening over its whole life,
 * counted in the year it closes. Rounds that ended before the year are left out.
 *
 * `later` (a past year only: the rows after it, null while the year runs) sets the status at the
 * year's end instead of today's: a round emptied by then is closed; one still holding a balance is
 * open when it is held today or moves after the year, else the records disagree (unknown).
 */
export function summarizePositions(
  events: { wallet: string; e: IndexEvent }[],
  rows: Row[],
  open: Map<string, OpenPosition[] | null>,
  prior: { wallet: string; e: IndexEvent }[] = [],
  later: { wallet: string; e: IndexEvent }[] | null = null,
): PositionSummary[] {
  const valueOf = new Map<string, number | null>()
  for (const r of rows) valueOf.set(`${r.chain}|${r.tx}|${r.logIndex}|${r.seq}|${r.wallet}`, r.value)
  const inYear = new Set(events.map(({ e }) => e))
  const keyOf = ({ wallet, e }: { wallet: string; e: IndexEvent }) => `${wallet}|${e.chain}|${e.marketUid}|${e.posId}|${e.side}`
  const active = new Set(events.map(keyOf))
  const movesLater = new Set((later ?? []).map(keyOf))
  // only the history of positions that have events in the year; both lists are in time order, prior first
  const all = [...prior.filter((x) => active.has(keyOf(x))), ...events]
  const groups = groupBy(all, keyOf)
  const out: PositionSummary[] = []
  for (const g of groups.values()) {
    const { wallet, e: e0 } = g[0]!
    type Round = {
      evs: IndexEvent[]
      inRaw: bigint
      outRaw: bigint
      /** what the round held when the year began */
      openRaw: bigint
      inV: number | null
      outV: number | null
      liquidated: boolean
      /** an event before the year the index booked with no amount: the opening balance is not known */
      priorHole: boolean
    }
    const fresh = (): Round => ({ evs: [], inRaw: 0n, outRaw: 0n, openRaw: 0n, inV: 0, outV: 0, liquidated: false, priorHole: false })
    const rounds: Round[] = [fresh()]
    // totals over the whole round, the year's and the years before
    const life = new Map<Round, { inRaw: bigint; outRaw: bigint }>([[rounds[0]!, { inRaw: 0n, outRaw: 0n }]])
    for (const { e } of g) {
      let r = rounds[rounds.length - 1]!
      let l = life.get(r)!
      const now = inYear.has(e)
      if (IN_KINDS.has(e.kind)) {
        // everything that went in has come out again: this inflow opens a new round
        if (l.inRaw > 0n && l.outRaw >= l.inRaw) {
          rounds.push((r = fresh()))
          life.set(r, (l = { inRaw: 0n, outRaw: 0n }))
        }
        l.inRaw += BigInt(e.amountRaw)
      } else if (OUT_KINDS.has(e.kind)) {
        l.outRaw += BigInt(e.amountRaw)
        if (e.kind === 'liquidated') r.liquidated = true
      }
      r.evs.push(e)
      if (!now) {
        if (lacksAmount(e)) r.priorHole = true
        continue
      }
      const v = valueOf.get(`${e.chain}|${e.txHash}|${e.logIndex}|${e.seq}|${wallet}`) ?? null
      if (IN_KINDS.has(e.kind)) {
        r.inRaw += BigInt(e.amountRaw)
        r.inV = r.inV === null || v === null ? null : r.inV + v
      } else if (OUT_KINDS.has(e.kind)) {
        r.outRaw += BigInt(e.amountRaw)
        r.outV = r.outV === null || v === null ? null : r.outV + v
      }
    }
    for (const r of rounds) {
      const l = life.get(r)!
      r.openRaw = l.inRaw - r.inRaw - (l.outRaw - r.outRaw)
    }
    // a round with no event in the year ended before it: not this year's
    const kept = rounds.filter((r) => r.evs.some((e) => inYear.has(e)))
    const held = open.get(wallet)
    const dec = e0.decimals >= 0 ? e0.decimals : 0
    for (const [i, r] of kept.entries()) {
      const l = life.get(r)!
      const last = r === rounds[rounds.length - 1]
      // the same account, side and asset under another market id is the same holding: a Loopscale
      // loan keeps its account when its collateral is exchanged, but its market is named after the collateral
      const tail = (uid: string) => uid.slice(uid.lastIndexOf(':') + 1)
      const heldNow = held?.some(
        (p) => p.posId === e0.posId && p.side === e0.side && (p.marketUid === e0.marketUid || (!!e0.posId && tail(p.marketUid) === tail(e0.marketUid))),
      )
      let status: PositionSummary['status'] = !last
        ? 'closed'
        : later
          ? // a past year: as it stood on 31 December
            l.outRaw >= l.inRaw || r.liquidated
            ? 'closed'
            : heldNow || movesLater.has(keyOf(g[0]!))
              ? 'open'
              : 'unknown'
          : !held
            ? 'unknown'
            : heldNow
              ? 'open'
              : 'closed'
      // the index does not hold it, yet less came out than went in: the records disagree
      if (status === 'closed' && l.outRaw < l.inRaw && !r.liquidated) status = 'unknown'
      const startsWithInflow = IN_KINDS.has(r.evs[0]!.kind)
      const year = r.evs.filter((e) => inYear.has(e))
      const carried = r.evs[0] !== year[0]
      out.push({
        wallet,
        chain: e0.chain,
        venue: venueOf(e0),
        market: marketOf(e0),
        marketUid: e0.marketUid,
        lenderKey: e0.lenderKey,
        position: e0.posId,
        side: e0.side,
        asset: e0.asset,
        symbol: e0.symbol,
        in: { amount: formatUnits(r.inRaw, dec), value: r.inV },
        out: { amount: formatUnits(r.outRaw, dec), value: r.outV },
        ...(carried && r.openRaw >= 0n ? { opening: { amount: formatUnits(r.openRaw, dec), since: r.evs[0]!.blockTs } } : {}),
        status,
        interest:
          status === 'closed' && startsWithInflow && !r.liquidated && !r.priorHole ? formatUnits(l.outRaw - l.inRaw, dec) : null,
        events: year.length,
        from: year[0]!.blockTs,
        to: year[year.length - 1]!.blockTs,
        ...(kept.length > 1 ? { round: i + 1, rounds: kept.length } : {}),
      })
    }
  }
  return out.sort((a, b) => (a.wallet + a.venue + a.market + a.side < b.wallet + b.venue + b.market + b.side ? -1 : 1))
}

export function summarize(rows: Row[]): ReportSummary {
  const byType: Record<string, number> = {}
  const flagged: Record<string, number> = {}
  const prices = { coin: 0, onchain: 0, derived: 0, none: 0 }
  let feesValue = 0
  let feesUnpriced = 0
  const rent = new Map<string, bigint>()
  for (const r of rows) {
    byType[r.type] = (byType[r.type] ?? 0) + 1
    for (const fl of r.flags) flagged[fl] = (flagged[fl] ?? 0) + 1
    if (r.asset && r.amount) prices[r.priceSource ?? 'none']++
    // the network fee lives in the fee columns; a tip is a row of its own
    if (r.feeAmount) r.feeValue === null ? feesUnpriced++ : (feesValue += r.feeValue)
    if (r.type === 'fee' && r.flags.includes('jito_tip')) r.value === null ? feesUnpriced++ : (feesValue += r.value)
    if (r.type === 'rent_paid' || r.type === 'rent_refund') {
      const lamports = BigInt(Math.round(toNum(r.amount) * 1e9))
      const k = r.position
      rent.set(k, (rent.get(k) ?? 0n) + (r.type === 'rent_paid' ? lamports : -lamports))
    }
  }
  let locked = 0n
  for (const v of rent.values()) if (v > 0n) locked += v
  return {
    rows: rows.length,
    transactions: new Set(rows.map((r) => `${r.chain}|${r.tx}`)).size,
    byType,
    feesValue,
    feesUnpriced,
    rentLocked: formatUnits(locked, 9),
    notCovered: byType.not_covered ?? 0,
    flagged,
    prices,
  }
}

export { yearBounds }
