import type { IndexEvent, OpenPosition } from './types.js'
import { chainOf } from './util.js'

/** One raw row of `/accounts/:a/events` (Solana or EVM index) → IndexEvent. */
export function mapIndexEvent(x: Record<string, any>): IndexEvent {
  return {
    chain: chainOf(x.chainId),
    txHash: String(x.txHash),
    logIndex: Number(x.logIndex ?? 0),
    seq: Number(x.seq ?? 0),
    blockTs: new Date(x.blockTs).toISOString(),
    family: String(x.family ?? ''),
    lenderKey: String(x.lenderKey ?? ''),
    lenderName: String(x.lenderName ?? x.lenderKey ?? ''),
    marketUid: String(x.marketUid ?? ''),
    marketName: String(x.marketName ?? ''),
    posId: String(x.posId ?? ''),
    kind: String(x.kind),
    side: String(x.side ?? ''),
    asset: x.asset ? String(x.asset) : '',
    symbol: String(x.symbol ?? ''),
    decimals: x.decimals === null || x.decimals === undefined ? -1 : Number(x.decimals),
    amountRaw: String(x.amountRaw ?? '0'),
    amountUsd: typeof x.amountUsd === 'number' && Number.isFinite(x.amountUsd) ? x.amountUsd : null,
  }
}

export function mapOpenPosition(x: Record<string, any>): OpenPosition {
  return { marketUid: String(x.marketUid ?? ''), posId: String(x.posId ?? ''), side: String(x.side ?? '') }
}
