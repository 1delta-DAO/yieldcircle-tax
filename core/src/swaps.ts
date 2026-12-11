import { canonicalAsset } from './chains.js'
import type { IndexEvent, TxDetail } from './types.js'

/** How each index kind moves the wallet's own token balance. */
export const WALLET_EFFECT: Record<string, 1 | -1 | 0> = {
  deposit: -1,
  withdraw: 1,
  borrow: 1,
  repay: -1,
  redeemed: 1,
  claim: 1,
  // seized from the position, not from the wallet
  liquidated: 0,
}

export interface SwapLeg {
  asset: string
  raw: bigint
  type: 'swap_out' | 'swap_in'
  /** one-sided: something moved that neither the index nor a swap explains */
  unmatched: boolean
}

/**
 * Swap legs (plan § M3): the wallet's balance changes minus what the index's events for the
 * transaction explain. A negative remainder is a `swap_out`, a positive one a `swap_in`. If the
 * remainder only goes one way (a share token minted, a transfer), each leg is flagged as unmatched.
 */
export function swapLegs(detail: Pick<TxDetail, 'chain' | 'deltas'>, events: IndexEvent[]): SwapLeg[] {
  const c = detail.chain
  const rest = new Map<string, bigint>()
  for (const d of detail.deltas) {
    const a = canonicalAsset(c, d.asset)
    rest.set(a, (rest.get(a) ?? 0n) + d.raw)
  }
  for (const e of events) {
    const eff = WALLET_EFFECT[e.kind] ?? 0
    if (!eff || !e.asset) continue
    const a = canonicalAsset(c, e.asset)
    rest.set(a, (rest.get(a) ?? 0n) - BigInt(eff) * BigInt(e.amountRaw))
  }
  const legs = [...rest].filter(([, v]) => v !== 0n)
  const hasOut = legs.some(([, v]) => v < 0n)
  const hasIn = legs.some(([, v]) => v > 0n)
  return legs
    .map(([asset, raw]) => ({
      asset,
      raw,
      type: raw < 0n ? ('swap_out' as const) : ('swap_in' as const),
      unmatched: !(hasOut && hasIn),
    }))
    .sort((a, b) => (a.type === b.type ? (a.asset < b.asset ? -1 : 1) : a.type === 'swap_out' ? -1 : 1))
}
