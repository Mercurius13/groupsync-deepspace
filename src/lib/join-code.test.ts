import { describe, expect, it } from 'vitest'
import { JOIN_CODE_ALPHABET, generateJoinCode, normalizeJoinCode, joinLockRemainingMs } from './join-code'

describe('join codes', () => {
  it('generates 6 characters from the unambiguous alphabet', () => {
    for (let i = 0; i < 200; i++) {
      const code = generateJoinCode()
      expect(code).toHaveLength(6)
      for (const ch of code) expect(JOIN_CODE_ALPHABET).toContain(ch)
      expect(normalizeJoinCode(code)).toBe(code)
    }
  })

  it('skips biased bytes instead of folding them into the alphabet', () => {
    // 255 is above the rejection limit for a 31-character alphabet; 0 maps to 'A'.
    const bytes = [255, 255, 0, 0, 0, 0, 0, 0]
    const code = generateJoinCode((b) => {
      b.set(bytes.slice(0, b.length).concat(Array(Math.max(0, b.length - bytes.length)).fill(0)))
      return b
    })
    expect(code).toBe('AAAAAA')
  })

  it('normalizes case, spaces and dashes, and rejects anything else', () => {
    expect(normalizeJoinCode(' abc-def ')).toBe('ABCDEF')
    expect(normalizeJoinCode('ABC DE2')).toBe('ABCDE2')
    expect(normalizeJoinCode('ABCDE')).toBeNull()
    expect(normalizeJoinCode('ABCDEFG')).toBeNull()
    expect(normalizeJoinCode('ABCDE0')).toBeNull()
    expect(normalizeJoinCode('ABCDEI')).toBeNull()
    expect(normalizeJoinCode(123456)).toBeNull()
  })
})

describe('join-code lockout', () => {
  it('allows four misses, locks on the fifth, and unlocks 10 minutes after the oldest of the last five', () => {
    const now = 1_000_000_000
    const at = (minAgo: number) => now - minAgo * 60_000
    expect(joinLockRemainingMs([], now)).toBe(0)
    expect(joinLockRemainingMs([at(1), at(2), at(3), at(4)], now)).toBe(0)
    expect(joinLockRemainingMs([at(1), at(2), at(3), at(4), at(5)], now)).toBe(5 * 60_000)
    expect(joinLockRemainingMs([at(1), at(2), at(3), at(4), at(11)], now)).toBe(0) // one is too old to count
    expect(joinLockRemainingMs([at(1), at(2), at(3), at(4), at(5), at(6), at(7)], now)).toBe(5 * 60_000)
  })
})
