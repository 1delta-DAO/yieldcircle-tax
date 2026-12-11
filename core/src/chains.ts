import type { Chain } from './types.js'
import { NATIVE, WSOL } from './util.js'

export interface ChainInfo {
  name: string
  /** CoinGecko asset platform id (`/coins/list?include_platform=true`) */
  platform: string
  /** CoinGecko onchain network id (`/onchain/networks/{network}`) */
  network: string
  /** CoinGecko coin id of the native coin, for fees */
  nativeCoin: string
  nativeSymbol: string
  nativeDecimals: number
  /** the wrapped native token, booked by the index where the user moved the native coin */
  wrapped: string
  explorer: string
}

/** One table for every chain the report knows. Unknown chains still report, with `no_price` rows. */
export const CHAINS: Record<string, ChainInfo> = {
  solana: {
    name: 'Solana', platform: 'solana', network: 'solana', nativeCoin: 'solana', nativeSymbol: 'SOL',
    nativeDecimals: 9, wrapped: WSOL, explorer: 'https://solscan.io/tx/',
  },
  'eip155:1': {
    name: 'Ethereum', platform: 'ethereum', network: 'eth', nativeCoin: 'ethereum', nativeSymbol: 'ETH',
    nativeDecimals: 18, wrapped: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2', explorer: 'https://etherscan.io/tx/',
  },
  'eip155:10': {
    name: 'OP Mainnet', platform: 'optimistic-ethereum', network: 'optimism', nativeCoin: 'ethereum', nativeSymbol: 'ETH',
    nativeDecimals: 18, wrapped: '0x4200000000000000000000000000000000000006', explorer: 'https://optimistic.etherscan.io/tx/',
  },
  'eip155:56': {
    name: 'BNB Chain', platform: 'binance-smart-chain', network: 'bsc', nativeCoin: 'binancecoin', nativeSymbol: 'BNB',
    nativeDecimals: 18, wrapped: '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c', explorer: 'https://bscscan.com/tx/',
  },
  'eip155:137': {
    name: 'Polygon', platform: 'polygon-pos', network: 'polygon_pos', nativeCoin: 'polygon-ecosystem-token', nativeSymbol: 'POL',
    nativeDecimals: 18, wrapped: '0x0d500b1d8e8ef31e21c99d1db9a6444d3adf1270', explorer: 'https://polygonscan.com/tx/',
  },
  // Monad: platform, network and WMON not yet checked against CoinGecko; a miss shows as `no_price`
  'eip155:143': {
    name: 'Monad', platform: 'monad', network: 'monad', nativeCoin: 'monad', nativeSymbol: 'MON',
    nativeDecimals: 18, wrapped: '0x3bd359c1119da7da1d913d1c4d2b7c461115433a', explorer: 'https://monadscan.com/tx/',
  },
  'eip155:8453': {
    name: 'Base', platform: 'base', network: 'base', nativeCoin: 'ethereum', nativeSymbol: 'ETH',
    nativeDecimals: 18, wrapped: '0x4200000000000000000000000000000000000006', explorer: 'https://basescan.org/tx/',
  },
  'eip155:42161': {
    name: 'Arbitrum One', platform: 'arbitrum-one', network: 'arbitrum', nativeCoin: 'ethereum', nativeSymbol: 'ETH',
    nativeDecimals: 18, wrapped: '0x82af49447d8a07e3bd95bd0d56f35241523fbab1', explorer: 'https://arbiscan.io/tx/',
  },
  'eip155:43114': {
    name: 'Avalanche', platform: 'avalanche', network: 'avax', nativeCoin: 'avalanche-2', nativeSymbol: 'AVAX',
    nativeDecimals: 18, wrapped: '0xb31f66aa3c1e785363f0875a1b74e27b85fd66c7', explorer: 'https://snowtrace.io/tx/',
  },
}

export const chainInfo = (c: Chain): ChainInfo | undefined => CHAINS[c]

/** The asset id fees and native moves are booked in: wSOL on Solana, `native` on EVM. */
export const nativeAsset = (c: Chain) => (c === 'solana' ? WSOL : NATIVE)

/**
 * The asset core books a token under: native and wrapped native are one asset, so a deposit of
 * ETH through a gateway (index: WETH; balance: ETH) nets out instead of looking like a swap.
 */
export function canonicalAsset(c: Chain, asset: string): string {
  if (c === 'solana') return asset
  const a = asset.toLowerCase()
  const w = CHAINS[c]?.wrapped
  return w && a === w ? NATIVE : a
}
