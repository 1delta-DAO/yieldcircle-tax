import { cached, fetchJson, type Cache, type Limiter } from './http.js'

/** EVM reads over plain JSON-RPC: one URL per chain id (`RPC_URL_<chainId>`). */
export class EvmRpc {
  constructor(
    private urls: Record<number, string>,
    private limiter: Limiter,
    private cache: Cache,
  ) {}

  has(chainId: number) {
    return !!this.urls[chainId]
  }

  async call<T = any>(chainId: number, method: string, params: unknown[]): Promise<T> {
    const url = this.urls[chainId]
    if (!url) throw new Error(`no RPC_URL_${chainId}`)
    const r = await fetchJson<{ result?: T; error?: { message: string } }>(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      limiter: this.limiter,
    })
    if (r.error) throw new Error(`${method}: ${r.error.message}`)
    return r.result as T
  }

  /** `{ tx, receipt, blockTimestamp }`, cached for good. Null when the chain has no RPC configured. */
  tx(chainId: number, hash: string): Promise<unknown | null> {
    if (!this.has(chainId)) return Promise.resolve(null)
    return cached(this.cache, `evm:${chainId}:tx:${hash}`, undefined, async () => {
      const [tx, receipt] = await Promise.all([
        this.call<any>(chainId, 'eth_getTransactionByHash', [hash]),
        this.call<any>(chainId, 'eth_getTransactionReceipt', [hash]),
      ])
      if (!tx || !receipt) return null
      const block = await this.call<any>(chainId, 'eth_getBlockByNumber', [receipt.blockNumber, false])
      return { tx, receipt, blockTimestamp: block?.timestamp ?? null }
    })
  }

  /** ERC-20 symbol() and decimals(), cached for good. */
  tokenMeta(chainId: number, token: string): Promise<{ symbol: string; decimals: number } | null> {
    if (!this.has(chainId)) return Promise.resolve(null)
    return cached(this.cache, `evm:${chainId}:meta:${token}`, undefined, async () => {
      const [d, s] = await Promise.all([
        this.call<string>(chainId, 'eth_call', [{ to: token, data: '0x313ce567' }, 'latest']).catch(() => null),
        this.call<string>(chainId, 'eth_call', [{ to: token, data: '0x95d89b41' }, 'latest']).catch(() => null),
      ])
      if (!d || d === '0x') return null
      return { decimals: Number(BigInt(d)), symbol: decodeString(s) }
    })
  }
}

/** ABI string (or bytes32) return value → text. */
export function decodeString(hex: string | null): string {
  if (!hex || hex === '0x') return ''
  const b = hex.slice(2)
  const bytes = (h: string) => new TextDecoder().decode(Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16)))
  if (b.length === 64) return bytes(b).replace(/\0+$/, '')
  const len = Number(BigInt(`0x${b.slice(64, 128)}`))
  return bytes(b.slice(128, 128 + len * 2))
}
