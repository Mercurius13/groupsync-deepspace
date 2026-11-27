/**
 * Join-code email invites (P10) — the pure parts: reading a pasted address
 * list, the per-section rate limit, and the message itself. Sending goes
 * through the DeepSpace email/send integration (src/actions/invites.ts).
 */

/** At most this many addresses per send. */
export const MAX_PER_SEND = 50
/** At most this many addresses per section per rolling day. */
export const MAX_PER_SECTION_PER_DAY = 200
export const DAY_MS = 24 * 3600_000

const EMAIL = /^[^\s@<>(),;:"[\]]+@[^\s@<>(),;:"[\]]+\.[a-z]{2,}$/i

export interface ParsedEmails {
  valid: string[]
  invalid: string[]
}

/** Commas, semicolons, spaces or new lines; "Name <a@b.c>" works; duplicates dropped (case-insensitive). */
export function parseEmailList(input: unknown): ParsedEmails {
  if (typeof input !== 'string') return { valid: [], invalid: [] }
  const seen = new Set<string>()
  const valid: string[] = []
  const invalid: string[] = []
  const tokens = input
    .replace(/</g, ' <')
    .split(/[\s,;]+/)
    .map((t) => t.trim())
    .filter(Boolean)
  // Words before a "<address>" are a display name ("Dave Doe <d@z.com>"): skip them.
  const isAngle = (t: string | undefined) => !!t && /^<[^<>]+>$/.test(t)
  for (let i = 0; i < tokens.length; i++) {
    let t = tokens[i]!
    if (!t.includes('@') && !isAngle(t)) {
      let j = i + 1
      while (j < tokens.length && !tokens[j]!.includes('@')) j++
      if (isAngle(tokens[j])) continue
    }
    if (isAngle(t)) t = t.slice(1, -1)
    const email = t.toLowerCase()
    if (!EMAIL.test(email)) {
      invalid.push(t)
    } else if (!seen.has(email)) {
      seen.add(email)
      valid.push(email)
    }
  }
  return { valid, invalid }
}

/** How many more addresses this section may email now, given earlier sends. */
export function remainingToday(sends: readonly { count: number; sentAt: number }[], now: number): number {
  const used = sends.filter((s) => now - s.sentAt < DAY_MS).reduce((a, s) => a + s.count, 0)
  return Math.max(0, MAX_PER_SECTION_PER_DAY - used)
}

/** Accepts the app's own origins only: *.app.space over https, or localhost in dev. */
export function safeAppOrigin(origin: unknown): string | null {
  if (typeof origin !== 'string') return null
  return /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.app\.space$/.test(origin) ||
    /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)
    ? origin
    : null
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

export function inviteEmail(opts: { sectionLabel: string; teacherName: string; joinCode: string; origin: string }) {
  const link = `${opts.origin}/join?code=${encodeURIComponent(opts.joinCode)}`
  const subject = `Join ${opts.sectionLabel} on GroupSync`
  const text = [
    `${opts.teacherName} invited you to ${opts.sectionLabel} on GroupSync.`,
    '',
    `Join code: ${opts.joinCode}`,
    `Join here: ${link}`,
    '',
    'Sign in, then enter the code if it is not filled in for you.',
  ].join('\n')
  const html = [
    `<p>${escapeHtml(opts.teacherName)} invited you to <strong>${escapeHtml(opts.sectionLabel)}</strong> on GroupSync.</p>`,
    `<p>Join code: <strong style="font-size:18px;letter-spacing:2px">${escapeHtml(opts.joinCode)}</strong></p>`,
    `<p><a href="${escapeHtml(link)}">Join the section</a></p>`,
    '<p style="color:#666">Sign in, then enter the code if it is not filled in for you.</p>',
  ].join('')
  return { subject, text, html, link }
}
