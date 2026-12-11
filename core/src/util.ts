import type { Chain, Family } from './types.js'

/** `raw` (integer, possibly negative) at `decimals` as a full-precision decimal string. */
export function formatUnits(raw: bigint, decimals: number): string {
  const neg = raw < 0n
  let s = (neg ? -raw : raw).toString()
  if (decimals > 0) {
    s = s.padStart(decimals + 1, '0')
    const int = s.slice(0, -decimals)
    const frac = s.slice(-decimals).replace(/0+$/, '')
    s = frac ? `${int}.${frac}` : int
  }
  return neg ? `-${s}` : s
}

/** A decimal string → number, for valuing (precision past 15 digits does not matter for money). */
export const toNum = (amount: string) => Number(amount)

/** A number as a plain decimal string: no exponent, no rounding to cents. */
export function fmtNum(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return ''
  if (n === 0) return '0'
  const s = n.toPrecision(15)
  if (!/e/i.test(s)) return trimZeros(s)
  const [mant = '', expS = '0'] = n.toExponential(14).split('e')
  const neg = mant.startsWith('-')
  const digits = mant.replace('-', '').replace('.', '')
  const point = 1 + Number(expS) // d.ddd × 10^exp: the point sits after 1 + exp digits
  let out: string
  if (point <= 0) out = `0.${'0'.repeat(-point)}${digits}`
  else if (point >= digits.length) out = digits + '0'.repeat(point - digits.length)
  else out = `${digits.slice(0, point)}.${digits.slice(point)}`
  return (neg ? '-' : '') + trimZeros(out)
}

function trimZeros(s: string) {
  return s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s
}

export const isEvmAddress = (a: string) => /^0x[0-9a-fA-F]{40}$/.test(a)
export const isSolanaAddress = (a: string) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a)

export function familyOf(wallet: string): Family {
  if (isEvmAddress(wallet)) return 'evm'
  if (isSolanaAddress(wallet)) return 'solana'
  throw new Error(`not a Solana or EVM address: ${wallet}`)
}

/** The index's `chainId` field ("solana", "8453") → Chain. */
export function chainOf(chainId: string | number): Chain {
  if (chainId === 'solana') return 'solana'
  const n = Number(chainId)
  if (!Number.isInteger(n) || n <= 0) throw new Error(`unknown chainId ${chainId}`)
  return `eip155:${n}`
}

export const chainIdOf = (c: Chain): number | null => (c === 'solana' ? null : Number(c.slice(7)))

export const yearBounds = (year: number) => ({
  from: Date.UTC(year, 0, 1) / 1000,
  to: Date.UTC(year + 1, 0, 1) / 1000,
  fromIso: new Date(Date.UTC(year, 0, 1)).toISOString(),
  toIso: new Date(Date.UTC(year + 1, 0, 1)).toISOString(),
})

export const unix = (iso: string) => Math.floor(Date.parse(iso) / 1000)
export const iso = (t: number) => new Date(t * 1000).toISOString()

/** The native SOL "asset" everywhere in core: the wSOL mint, as the index books it. */
export const WSOL = 'So11111111111111111111111111111111111111112'
/** The native coin of an EVM chain, as an asset id. */
export const NATIVE = 'native'

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
export function b58encode(bytes: Uint8Array): string {
  let n = 0n
  for (const b of bytes) n = (n << 8n) | BigInt(b)
  let s = ''
  while (n > 0n) {
    s = B58[Number(n % 58n)] + s
    n /= 58n
  }
  for (const b of bytes) {
    if (b !== 0) break
    s = '1' + s
  }
  return s
}

/** Map with a default. */
export function groupBy<T, K>(xs: T[], key: (x: T) => K): Map<K, T[]> {
  const m = new Map<K, T[]>()
  for (const x of xs) {
    const k = key(x)
    const g = m.get(k)
    if (g) g.push(x)
    else m.set(k, [x])
  }
  return m
}

/** Run `fn` over `xs` with at most `n` in flight, keeping order. */
export async function mapLimit<T, R>(xs: T[], n: number, fn: (x: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(xs.length)
  let next = 0
  const workers = Array.from({ length: Math.min(n, xs.length) }, async () => {
    while (next < xs.length) {
      const i = next++
      out[i] = await fn(xs[i] as T, i)
    }
  })
  await Promise.all(workers)
  return out
}
