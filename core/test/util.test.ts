import { describe, expect, it } from 'vitest'
import { chainOf, familyOf, fmtNum, formatUnits } from '../src/util.js'

describe('formatUnits', () => {
  it('keeps every decimal and trims trailing zeros', () => {
    expect(formatUnits(1234500n, 6)).toBe('1.2345')
    expect(formatUnits(1n, 9)).toBe('0.000000001')
    expect(formatUnits(5000000000n, 9)).toBe('5')
    expect(formatUnits(-2039280n, 9)).toBe('-0.00203928')
    expect(formatUnits(42n, 0)).toBe('42')
  })
})

describe('fmtNum', () => {
  it('never uses an exponent and does not round to cents', () => {
    expect(fmtNum(1e-7)).toBe('0.0000001')
    expect(fmtNum(0.123456789012)).toBe('0.123456789012')
    expect(fmtNum(1.5e21)).toBe('1500000000000000000000')
    expect(fmtNum(-0.000012)).toBe('-0.000012')
    expect(fmtNum(12.3)).toBe('12.3')
    expect(fmtNum(null)).toBe('')
    expect(fmtNum(0)).toBe('0')
  })
})

describe('addresses', () => {
  it('tells Solana from EVM', () => {
    expect(familyOf('0x' + 'a'.repeat(40))).toBe('evm')
    expect(familyOf('So11111111111111111111111111111111111111112')).toBe('solana')
    expect(() => familyOf('nope')).toThrow()
  })
  it('maps the index chainId', () => {
    expect(chainOf('solana')).toBe('solana')
    expect(chainOf('8453')).toBe('eip155:8453')
  })
})
