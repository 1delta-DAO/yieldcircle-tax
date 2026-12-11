import type { TxDetail } from '../types.js'
import { WSOL } from '../util.js'

/** Jito's eight tip accounts (jito-labs docs, "Tip accounts"). */
export const JITO_TIP_ACCOUNTS = new Set([
  '96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5',
  'HFqU5x63VTqvQss8hp11i4wVV8bD44PvwucfZ2bU7gRe',
  'Cw8CFyM9FkoMi7K7Crf6HNQqf4uEMzpKw6QNghXLvLkY',
  'ADaUMid9yfUytqMBgopwjb2DTLSokTSzL1zt6iGPaS49',
  'DfXygSm4jCyNCybVYYK6DwvWqjKee8pbDmJGcLWNDXjh',
  'ADuUkR4vqLUMWXxW9gh6D6L8pMSawimctcNZ5pGwDcEt',
  'DttWaMuVvTiduZRnguLF7jNxTgiMBZ1hyAumKUiL2KRL',
  '3AVi9Tg9Uo68tJfuvoKvqKNWKkC5wPdSSdeBnizKZ6jT',
])

type Raw = Record<string, any>

/** `Program log: Instruction: X` lines, in order, without repeats. */
export function instructionNames(raw: unknown): string[] {
  const logs: string[] = (raw as Raw)?.meta?.logMessages ?? []
  const out: string[] = []
  for (const l of logs) {
    const m = /^Program log: Instruction: (\S+)/.exec(l)
    if (m?.[1] && !out.includes(m[1])) out.push(m[1])
  }
  return out
}

/** Account keys in order: static keys, then the lookup-table keys (writable, then readonly). */
export function accountKeys(raw: Raw): string[] {
  const keys: unknown[] = raw.transaction?.message?.accountKeys ?? []
  const flat = keys.map((k) => (typeof k === 'string' ? k : String((k as Raw).pubkey)))
  // jsonParsed already lists the loaded keys (source: lookupTable); plain json does not
  const parsed = keys.length > 0 && typeof keys[0] !== 'string'
  if (!parsed) {
    const la = raw.meta?.loadedAddresses
    if (la) flat.push(...(la.writable ?? []), ...(la.readonly ?? []))
  }
  return flat
}

/** Every parsed instruction, top level and inner. */
function allInstructions(raw: Raw): Raw[] {
  const top: Raw[] = raw.transaction?.message?.instructions ?? []
  const inner: Raw[] = (raw.meta?.innerInstructions ?? []).flatMap((g: Raw) => g.instructions ?? [])
  return [...top, ...inner]
}

interface TokenBal {
  accountIndex: number
  mint: string
  owner?: string
  uiTokenAmount: { amount: string; decimals: number }
}

/**
 * `getTransaction` (encoding jsonParsed, maxSupportedTransactionVersion 0) → TxDetail for `wallet`.
 * See plan § M3 for the rules; amounts stay in raw units (lamports, token base units).
 */
export function solanaTxDetail(raw: unknown, wallet: string, hash?: string): TxDetail {
  const r = raw as Raw
  const meta = r.meta ?? {}
  const keys = accountKeys(r)
  const pre: bigint[] = (meta.preBalances ?? []).map((x: number | string) => BigInt(x))
  const post: bigint[] = (meta.postBalances ?? []).map((x: number | string) => BigInt(x))
  const preTok: TokenBal[] = meta.preTokenBalances ?? []
  const postTok: TokenBal[] = meta.postTokenBalances ?? []
  const ok = meta.err === null || meta.err === undefined
  const feePayer = keys[0] ?? ''
  const w = keys.indexOf(wallet)
  const txHash = hash ?? r.transaction?.signatures?.[0] ?? ''
  const blockTs = new Date(Number(r.blockTime ?? 0) * 1000).toISOString()

  const fee: TxDetail['fee'] = feePayer === wallet && meta.fee ? [{ asset: WSOL, raw: BigInt(meta.fee) }] : []
  const base: TxDetail = {
    chain: 'solana',
    txHash,
    blockTs,
    ok,
    feePayer,
    fee,
    tips: [],
    rent: [],
    deltas: [],
    instructions: instructionNames(r),
  }
  if (!ok || w < 0) return base

  const ixs = allInstructions(r)
  const sys = ixs.filter((i) => i.program === 'system' && i.parsed?.type)
  const tok = ixs.filter((i) => (i.program === 'spl-token' || i.program === 'spl-token-2022') && i.parsed?.type)

  // tips
  for (const i of sys) {
    const info = i.parsed.info ?? {}
    if (i.parsed.type === 'transfer' && info.source === wallet && JITO_TIP_ACCOUNTS.has(info.destination))
      base.tips.push({ asset: WSOL, raw: BigInt(info.lamports), to: info.destination })
  }

  const idx = (a: string) => keys.indexOf(a)
  const tokAt = (list: TokenBal[], i: number) => list.find((t) => t.accountIndex === i)
  /** the rent part of an account's lamports: a wSOL account also holds the wrapped SOL */
  const rentPart = (i: number, lamports: bigint, list: TokenBal[]) => {
    const t = tokAt(list, i)
    if (t && t.mint === WSOL) {
      const r = lamports - BigInt(t.uiTokenAmount.amount)
      return r > 0n ? r : 0n
    }
    return lamports
  }

  // rent paid: accounts the wallet funded at creation that still exist afterwards
  const allocated = new Set(
    sys.filter((i) => i.parsed.type === 'allocate' || i.parsed.type === 'assign').map((i) => i.parsed.info?.account),
  )
  const paid = new Set<string>()
  for (const i of sys) {
    const info = i.parsed.info ?? {}
    const t = i.parsed.type
    let account: string | undefined
    if ((t === 'createAccount' || t === 'createAccountWithSeed') && info.source === wallet) account = info.newAccount
    else if (t === 'transfer' && info.source === wallet && allocated.has(info.destination)) account = info.destination
    if (!account || paid.has(account)) continue
    const k = idx(account)
    if (k < 0 || pre[k] !== 0n || !post[k]) continue
    paid.add(account)
    const amount = rentPart(k, post[k] as bigint, postTok)
    if (amount > 0n) base.rent.push({ account, raw: amount, dir: 'paid' })
  }

  // rent refunded: accounts closed in this transaction
  const closes = new Map<string, string>() // account → destination
  for (const i of tok)
    if (i.parsed.type === 'closeAccount') closes.set(i.parsed.info?.account, i.parsed.info?.destination)
  const walletSigns = (() => {
    const k = r.transaction?.message?.accountKeys?.[w]
    return typeof k === 'object' ? !!k.signer : w < (r.transaction?.message?.header?.numRequiredSignatures ?? 1)
  })()
  for (let k = 0; k < keys.length; k++) {
    if (k === w || !pre[k] || post[k] !== 0n) continue
    const account = keys[k] as string
    const t = tokAt(preTok, k)
    const ownedByWallet = t?.owner === wallet
    const dest = closes.get(account)
    if (t && !ownedByWallet && dest !== wallet) continue // someone else's token account
    if (!t && !walletSigns) continue
    const amount = rentPart(k, pre[k] as bigint, preTok)
    if (amount <= 0n) continue
    const to = dest ?? (t ? undefined : wallet)
    base.rent.push({ account, raw: amount, dir: 'refunded', ...(to && to !== wallet ? { to } : {}) })
  }

  // deltas: tokens in accounts the wallet owns, plus native SOL net of fee, tips and rent
  const d = new Map<string, bigint>()
  const decimals = new Map<string, number>([[WSOL, 9]])
  const addD = (asset: string, v: bigint) => d.set(asset, (d.get(asset) ?? 0n) + v)
  const owned = new Set<number>()
  for (const t of [...preTok, ...postTok]) if (t.owner === wallet) owned.add(t.accountIndex)
  for (const k of owned) {
    const a = tokAt(postTok, k)
    const b = tokAt(preTok, k)
    const mint = (a ?? b)!.mint
    decimals.set(mint, (a ?? b)!.uiTokenAmount.decimals)
    addD(mint, BigInt(a?.uiTokenAmount.amount ?? '0') - BigInt(b?.uiTokenAmount.amount ?? '0'))
  }
  let native = (post[w] ?? 0n) - (pre[w] ?? 0n)
  for (const f of fee) native += f.raw
  for (const t of base.tips) native += t.raw
  for (const x of base.rent) {
    if (x.dir === 'paid') native += x.raw
    else if (!x.to) native -= x.raw
  }
  addD(WSOL, native)
  base.deltas = [...d].filter(([, v]) => v !== 0n).map(([asset, raw]) => ({ asset, raw, decimals: decimals.get(asset) }))
  return base
}
