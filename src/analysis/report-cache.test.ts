import { describe, expect, it } from 'vitest'
import { DEFAULT_FLAG_CONFIG, DEFAULT_WEIGHTS } from './config'
import { isReportFresh, reportInputsKey, type ReportInputs } from './report-cache'

const base: ReportInputs = {
  memberIds: ['bob', 'evelyn'],
  instructorIds: ['alice', 'jason'],
  dueAt: 1000,
  submittedAt: 900,
  weights: DEFAULT_WEIGHTS,
  flagConfig: DEFAULT_FLAG_CONFIG,
}

describe('report cache', () => {
  it('reuses a report only when the log has no new rows and nothing else changed', () => {
    const key = reportInputsKey(base)
    expect(isReportFresh({ logCursor: 72, inputsKey: key }, 72, key)).toBe(true)
    expect(isReportFresh({ logCursor: 72, inputsKey: key }, 73, key)).toBe(false) // new rows
    expect(isReportFresh(null, 72, key)).toBe(false) // never computed
  })

  it('goes stale when members, instructors, dates, weights or thresholds change', () => {
    const key = reportInputsKey(base)
    const changed: Partial<ReportInputs>[] = [
      { memberIds: ['bob'] },
      { instructorIds: ['alice'] },
      { dueAt: 2000 },
      { submittedAt: 950 },
      { weights: { ...DEFAULT_WEIGHTS, heading: 2 } },
      { flagConfig: { ...DEFAULT_FLAG_CONFIG, paste_heavy: { share: 0.9 } } },
    ]
    for (const change of changed) {
      expect(reportInputsKey({ ...base, ...change }), JSON.stringify(change)).not.toBe(key)
    }
  })

  it('ignores the order of ids and of keys', () => {
    const key = reportInputsKey(base)
    expect(reportInputsKey({ ...base, memberIds: ['evelyn', 'bob'], instructorIds: ['jason', 'alice', 'alice'] })).toBe(
      key,
    )
    const reordered = Object.fromEntries(Object.entries(DEFAULT_WEIGHTS).reverse()) as typeof DEFAULT_WEIGHTS
    expect(reportInputsKey({ ...base, weights: reordered })).toBe(key)
  })
})
