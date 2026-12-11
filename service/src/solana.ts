import { b58encode, type SignatureInfo } from '@yieldcircle-tax/core'
import { cached, fetchJson, type Cache, type Limiter } from './http.js'

/**
 * The chain side of the coverage gate (port of scripts/coverage_check.py) and the
 * transaction reads. Program ids and offsets: docs/coverage.md § Method.
 */
export const KAMINO = 'KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD'
export const PROJECT0 = 'MFv2hWf31Z9kbCa1snEPYctwafyhdvnV7FZnsebVacA'
export const JL_VAULTS = 'jupr81YtYssSyPt8jbnGuiWon5f6x9TcDEFxYe3Bdzi'
const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'

const VENUES: { venue: string; program: string; account: string; ownerOffset: number }[] = [
  { venue: 'kamino', program: KAMINO, account: 'Obligation', ownerOffset: 64 },
  { venue: 'project0', program: PROJECT0, account: 'MarginfiAccount', ownerOffset: 40 },
]

/** Anchor account discriminator: sha256("account:<Name>")[0..8], base58 for memcmp. */
export async function discriminator(name: string): Promise<string> {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`account:${name}`))
  return b58encode(new Uint8Array(h).slice(0, 8))
}

export class SolanaRpc {
  constructor(
    private url: string,
    private limiter: Limiter,
    private cache: Cache,
  ) {}

  async call<T = any>(method: string, params: unknown[]): Promise<T> {
    for (let i = 0; i < 6; i++) {
      const r = await fetchJson<{ result?: T; error?: { code: number; message: string } }>(this.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        limiter: this.limiter,
      })
      if (!r.error) return r.result as T
      if (r.error.code === 429 || r.error.code === -32429 || /rate|too many/i.test(r.error.message)) {
        await new Promise((res) => setTimeout(res, 1500 * 2 ** i))
        continue
      }
      throw new Error(`${method}: ${r.error.message}`)
    }
    throw new Error(`${method}: rate limited`)
  }

  /** getTransaction, jsonParsed, cached for good (a confirmed transaction never changes). */
  tx(sig: string): Promise<unknown | null> {
    // version 1 transactions exist on mainnet; an RPC that does not know version 1 is asked for 0
    const get = (v: number) =>
      this.call('getTransaction', [sig, { encoding: 'jsonParsed', maxSupportedTransactionVersion: v, commitment: 'confirmed' }])
    return cached(this.cache, `sol:tx:${sig}`, undefined, () =>
      get(1).catch((e) => (/maxSupportedTransactionVersion|version/i.test(String(e)) && !/version \(1\)/.test(String(e)) ? get(0) : Promise.reject(e))),
    )
  }

  /** Every signature on `account` back to `fromTs`, newest first. */
  async signatures(account: string, fromTs: number): Promise<SignatureInfo[]> {
    const out: SignatureInfo[] = []
    let before: string | undefined
    for (;;) {
      const page = await this.call<{ signature: string; blockTime: number | null; err: unknown }[]>('getSignaturesForAddress', [
        account,
        { limit: 1000, ...(before ? { before } : {}) },
      ])
      for (const s of page) {
        if ((s.blockTime ?? 0) < fromTs) return out
        out.push({ sig: s.signature, blockTime: s.blockTime ?? 0, ok: s.err === null })
      }
      if (page.length < 1000) return out
      before = page[page.length - 1]!.signature
    }
  }

  /** Kamino obligations, Project 0 accounts and Jupiter Lend positions the wallet owns now. */
  async positionAccounts(wallet: string): Promise<{ venue: string; account: string }[]> {
    const found: { venue: string; account: string }[] = []
    for (const v of VENUES) {
      const res = await this.call<{ pubkey: string }[]>('getProgramAccounts', [
        v.program,
        {
          encoding: 'base64',
          dataSlice: { offset: 0, length: 0 },
          filters: [
            { memcmp: { offset: 0, bytes: await discriminator(v.account) } },
            { memcmp: { offset: v.ownerOffset, bytes: wallet } },
          ],
        },
      ])
      found.push(...res.map((a) => ({ venue: v.venue, account: a.pubkey })))
    }
    // Jupiter Lend: the wallet's NFTs (decimals 0, amount 1), each matched to a Position by its mint at offset 14
    const nfts: string[] = []
    for (const programId of [TOKEN, TOKEN_2022]) {
      const toks = await this.call<{ value: any[] }>('getTokenAccountsByOwner', [wallet, { programId }, { encoding: 'jsonParsed' }])
      for (const t of toks.value) {
        const info = t.account?.data?.parsed?.info
        if (info?.tokenAmount?.decimals === 0 && info?.tokenAmount?.amount === '1') nfts.push(info.mint)
      }
    }
    const posDisc = await discriminator('Position')
    for (const mint of nfts) {
      const res = await this.call<{ pubkey: string }[]>('getProgramAccounts', [
        JL_VAULTS,
        {
          encoding: 'base64',
          dataSlice: { offset: 0, length: 0 },
          filters: [{ memcmp: { offset: 0, bytes: posDisc } }, { memcmp: { offset: 14, bytes: mint } }],
        },
      ])
      found.push(...res.map((a) => ({ venue: 'jupiter-lend', account: a.pubkey })))
    }
    return found
  }

  /** A mint's decimals (getAccountInfo jsonParsed), cached for good. */
  mintDecimals(mint: string): Promise<number | null> {
    return cached(this.cache, `sol:mint:${mint}`, undefined, async () => {
      const r = await this.call<{ value: any }>('getAccountInfo', [mint, { encoding: 'jsonParsed' }])
      const d = r.value?.data?.parsed?.info?.decimals
      return typeof d === 'number' ? d : null
    })
  }
}
