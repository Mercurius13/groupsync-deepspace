/**
 * Section join codes: 6 characters from an alphabet without look-alikes
 * (no 0/O, 1/I/L), so a code read aloud or off a slide is typed correctly.
 * 31^6 ≈ 887 million codes.
 */

export const JOIN_CODE_LENGTH = 6
export const JOIN_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'

const VALID = new RegExp(`^[${JOIN_CODE_ALPHABET}]{${JOIN_CODE_LENGTH}}$`)

export function generateJoinCode(random: (bytes: Uint8Array) => Uint8Array = (b) => crypto.getRandomValues(b)): string {
  // Rejection sampling keeps every character equally likely.
  const limit = 256 - (256 % JOIN_CODE_ALPHABET.length)
  let code = ''
  while (code.length < JOIN_CODE_LENGTH) {
    for (const byte of random(new Uint8Array(JOIN_CODE_LENGTH * 2))) {
      if (byte < limit && code.length < JOIN_CODE_LENGTH) {
        code += JOIN_CODE_ALPHABET[byte % JOIN_CODE_ALPHABET.length]
      }
    }
  }
  return code
}

/** Uppercases and strips spaces/dashes; null when the result isn't a valid code. */
export function normalizeJoinCode(input: unknown): string | null {
  if (typeof input !== 'string') return null
  const code = input.toUpperCase().replace(/[\s-]/g, '')
  return VALID.test(code) ? code : null
}

/** At most this many wrong (well-formed) codes per user per window, then joining is locked. */
export const JOIN_LOCK_MAX = 5
export const JOIN_LOCK_WINDOW_MS = 10 * 60_000

/** 0 when the user may try a code now; otherwise how long until the oldest counted miss expires. */
export function joinLockRemainingMs(missedAt: readonly number[], now: number): number {
  const recent = missedAt.filter((t) => now - t < JOIN_LOCK_WINDOW_MS).sort((a, b) => a - b)
  if (recent.length < JOIN_LOCK_MAX) return 0
  return recent[recent.length - JOIN_LOCK_MAX]! + JOIN_LOCK_WINDOW_MS - now
}
