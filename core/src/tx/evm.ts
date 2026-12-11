import type { Chain, TxDetail } from '../types.js'
import { NATIVE } from '../util.js'

/** keccak256("Transfer(address,address,uint256)") */
export const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'

type Raw = Record<string, any>

const big = (x: unknown) => (x === null || x === undefined || x === '0x' ? 0n : BigInt(x as string))
const topicAddr = (t: string | undefined) => (t ? `0x${t.slice(-40)}`.toLowerCase() : '')

/**
 * `{ tx, receipt, blockTimestamp? }` (eth_getTransactionByHash, eth_getTransactionReceipt) → TxDetail.
 * The fee is booked when the wallet sent the transaction; `l1Fee` is added on OP-stack chains.
 * Native coin that reaches the wallet through internal calls is not visible here.
 */
export function evmTxDetail(raw: unknown, wallet: string, chain: Chain): TxDetail {
  const { tx = {}, receipt = {}, blockTimestamp } = (raw ?? {}) as Raw
  const me = wallet.toLowerCase()
  const from = String(tx.from ?? receipt.from ?? '').toLowerCase()
  const ok = receipt.status === undefined || big(receipt.status) === 1n
  const gasPrice = big(receipt.effectiveGasPrice ?? tx.gasPrice)
  const feeRaw = big(receipt.gasUsed) * gasPrice + big(receipt.l1Fee)
  const detail: TxDetail = {
    chain,
    txHash: String(tx.hash ?? receipt.transactionHash ?? ''),
    blockTs: blockTimestamp ? new Date(Number(big(blockTimestamp)) * 1000).toISOString() : '',
    ok,
    feePayer: from,
    fee: from === me && feeRaw > 0n ? [{ asset: NATIVE, raw: feeRaw }] : [],
    tips: [],
    rent: [],
    deltas: [],
    instructions: [],
  }
  if (!ok) return detail

  const d = new Map<string, bigint>()
  const add = (a: string, v: bigint) => d.set(a, (d.get(a) ?? 0n) + v)
  for (const log of (receipt.logs ?? []) as Raw[]) {
    const topics: string[] = log.topics ?? []
    // ERC-20 only: ERC-721 Transfer has the id as a 4th topic
    if (topics[0]?.toLowerCase() !== TRANSFER_TOPIC || topics.length !== 3) continue
    const asset = String(log.address).toLowerCase()
    const value = big(log.data)
    if (topicAddr(topics[2]) === me) add(asset, value)
    if (topicAddr(topics[1]) === me) add(asset, -value)
  }
  const value = big(tx.value)
  if (value > 0n) {
    if (from === me) add(NATIVE, -value)
    if (String(tx.to ?? '').toLowerCase() === me) add(NATIVE, value)
  }
  detail.deltas = [...d].filter(([, v]) => v !== 0n).map(([asset, raw]) => ({ asset, raw }))
  return detail
}
