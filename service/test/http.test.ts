import { describe, expect, it } from 'vitest'
import { redact } from '../src/http.js'

describe('redact', () => {
  it('never shows an RPC key, wherever the provider puts it', () => {
    expect(redact('https://mainnet.helius-rpc.com/?api-key=abc123')).toBe('https://mainnet.helius-rpc.com/***')
    expect(redact('https://solana-mainnet.g.alchemy.com/v2/abc123')).toBe('https://solana-mainnet.g.alchemy.com/***')
    expect(redact('https://my-node.example.net/secretpath/abc123')).toBe('https://my-node.example.net/***')
  })
  it('keeps CoinGecko and index URLs readable, credentials masked', () => {
    expect(redact('https://pro-api.coingecko.com/api/v3/coins/list?x_cg_pro_api_key=abc')).not.toContain('abc')
    expect(redact('https://sol-positions.1delta.io/accounts/x/events?limit=500')).toContain('/accounts/x/events')
  })
})
