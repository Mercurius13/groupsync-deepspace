import { describe, expect, it } from 'vitest'
import { DAY_MS, inviteEmail, MAX_PER_SECTION_PER_DAY, parseEmailList, remainingToday, safeAppOrigin } from './invites'

describe('join-code invites (P10)', () => {
  it('reads a pasted list in any common shape, once per address', () => {
    const p = parseEmailList('a@x.edu, B@X.edu;c@y.org\nDave Doe <d@z.com>  a@x.edu  not-an-email  e@nodot')
    expect(p.valid).toEqual(['a@x.edu', 'b@x.edu', 'c@y.org', 'd@z.com'])
    expect(p.invalid).toEqual(['not-an-email', 'e@nodot'])
    expect(parseEmailList(42)).toEqual({ valid: [], invalid: [] })
  })

  it('limits each section to a daily number of addresses', () => {
    const now = 10 * DAY_MS
    expect(remainingToday([], now)).toBe(MAX_PER_SECTION_PER_DAY)
    expect(remainingToday([{ count: 150, sentAt: now - 1000 }], now)).toBe(MAX_PER_SECTION_PER_DAY - 150)
    expect(remainingToday([{ count: 150, sentAt: now - DAY_MS - 1 }], now)).toBe(MAX_PER_SECTION_PER_DAY)
    expect(remainingToday([{ count: 500, sentAt: now }], now)).toBe(0)
  })

  it("links only to the app's own origins", () => {
    expect(safeAppOrigin('https://groupsync.app.space')).toBe('https://groupsync.app.space')
    expect(safeAppOrigin('http://127.0.0.1:5173')).toBe('http://127.0.0.1:5173')
    expect(safeAppOrigin('https://evil.example.com')).toBeNull()
    expect(safeAppOrigin('https://app.space.evil.com')).toBeNull()
    expect(safeAppOrigin('javascript:alert(1)')).toBeNull()
  })

  it('writes the code and a prefilled join link, escaping names', () => {
    const m = inviteEmail({
      sectionLabel: 'CS 001 <Intro>',
      teacherName: 'Alice & Co',
      joinCode: 'HF3JZU',
      origin: 'https://groupsync.app.space',
    })
    expect(m.link).toBe('https://groupsync.app.space/join?code=HF3JZU')
    expect(m.text).toContain('Join code: HF3JZU')
    expect(m.html).toContain('CS 001 &lt;Intro&gt;')
    expect(m.html).toContain('Alice &amp; Co')
    expect(m.html).not.toContain('<Intro>')
  })
})
