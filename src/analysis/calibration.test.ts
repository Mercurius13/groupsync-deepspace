import { describe, expect, it } from 'vitest'
import { calibrate, type FeedbackSample } from './calibration'
import { DEFAULT_FLAG_CONFIG } from './config'

const of = (samples: FeedbackSample[], rule: string) =>
  calibrate(samples, DEFAULT_FLAG_CONFIG).find((c) => c.rule === rule)!

describe('calibration from teacher feedback', () => {
  it('waits for enough feedback before suggesting anything', () => {
    const c = of(
      [
        { rule: 'paste_heavy', measures: { paste_heavy: 0.65 }, verdict: 'false_alarm' },
        { rule: 'paste_heavy', measures: { paste_heavy: 0.9 }, verdict: 'useful' },
      ],
      'paste_heavy',
    )
    expect(c).toMatchObject({ useful: 1, falseAlarms: 1, suggestion: null })
    expect(c.note).toContain('2 of 5')
  })

  it('raises a threshold that fires on false alarms, keeping every useful flag', () => {
    const samples: FeedbackSample[] = [
      { rule: 'paste_heavy', measures: { paste_heavy: 0.62 }, verdict: 'false_alarm' },
      { rule: 'paste_heavy', measures: { paste_heavy: 0.66 }, verdict: 'false_alarm' },
      { rule: 'paste_heavy', measures: { paste_heavy: 0.7 }, verdict: 'false_alarm' },
      { rule: 'paste_heavy', measures: { paste_heavy: 0.85 }, verdict: 'useful' },
      { rule: 'paste_heavy', measures: { paste_heavy: 0.95 }, verdict: 'useful' },
    ]
    const c = of(samples, 'paste_heavy')
    expect(c.current).toBe(0.6)
    expect(c.suggestion).toMatchObject({ caughtNow: 2, caughtThen: 2, falseNow: 3, falseThen: 0 })
    expect(c.suggestion!.value).toBeGreaterThanOrEqual(0.7)
    expect(c.suggestion!.value).toBeLessThan(0.85)
  })

  it('lowers a threshold to catch students the teacher says it missed', () => {
    const samples: FeedbackSample[] = [
      { rule: 'paste_heavy', measures: { paste_heavy: 0.5 }, verdict: 'missed' },
      { rule: 'paste_heavy', measures: { paste_heavy: 0.55 }, verdict: 'missed' },
      { rule: 'paste_heavy', measures: { paste_heavy: 0.8 }, verdict: 'useful' },
      { rule: 'paste_heavy', measures: { paste_heavy: 0.2 }, verdict: 'false_alarm' },
      { rule: 'paste_heavy', measures: { paste_heavy: 0.9 }, verdict: 'useful' },
    ]
    const c = of(samples, 'paste_heavy')
    expect(c.suggestion).toMatchObject({ caughtNow: 2, caughtThen: 4, falseThen: 0 })
    expect(c.suggestion!.value).toBeLessThan(0.5)
    expect(c.suggestion!.value).toBeGreaterThanOrEqual(0.2)
  })

  it('handles "below" rules (low contribution) and leaves a fitting threshold alone', () => {
    const fitting: FeedbackSample[] = [
      { rule: 'low_share', measures: { low_share: 0.1 }, verdict: 'useful' },
      { rule: 'low_share', measures: { low_share: 0.2 }, verdict: 'useful' },
      { rule: 'low_share', measures: { low_share: 0.3 }, verdict: 'useful' },
      { rule: 'low_share', measures: { low_share: 0.9 }, verdict: 'missed' }, // the teacher thinks 0.9 of an equal share is low
      { rule: 'low_share', measures: { low_share: 0.45 }, verdict: 'false_alarm' },
    ]
    const c = of(fitting, 'low_share')
    expect(c.suggestion!.value).toBeGreaterThan(0.9)
    expect(c.suggestion).toMatchObject({ caughtThen: 4 })
    const fine = of(
      [
        { rule: 'low_share', measures: { low_share: 0.1 }, verdict: 'useful' },
        { rule: 'low_share', measures: { low_share: 0.2 }, verdict: 'useful' },
        { rule: 'low_share', measures: { low_share: 0.3 }, verdict: 'useful' },
        { rule: 'low_share', measures: { low_share: 0.4 }, verdict: 'useful' },
        { rule: 'low_share', measures: { low_share: 0.7 }, verdict: 'false_alarm' },
      ],
      'low_share',
    )
    expect(fine.suggestion).toBeNull()
  })

  it('never suggests a value outside the setting’s allowed range', () => {
    const samples: FeedbackSample[] = Array.from({ length: 6 }, (_, i) => ({
      rule: 'fast_typing' as const,
      measures: { fast_typing: 50 + i },
      verdict: 'missed' as const,
    }))
    // Catching these would need a threshold below the field's minimum (100), so nothing is suggested.
    expect(of(samples, 'fast_typing').suggestion).toBeNull()
    const reachable = samples.map((s) => ({ ...s, measures: { fast_typing: s.measures.fast_typing! * 10 } })) // 500–550 per minute
    expect(of(reachable, 'fast_typing').suggestion!.value).toBeGreaterThanOrEqual(100)
    expect(of(reachable, 'fast_typing').suggestion!.value).toBeLessThan(500)
  })

  it('does not offer thresholds for rules without one', () => {
    expect(of([], 'no_activity')).toBeUndefined()
  })

  it('calibrates both conditions of a two-condition rule', () => {
    const samples: FeedbackSample[] = [150, 170, 190, 120, 160].map((surviving, i) => ({
      rule: 'churn',
      measures: { churn: 0.9, churn_surviving: surviving },
      verdict: i < 3 ? 'false_alarm' : 'useful',
    }))
    const all = calibrate(samples, DEFAULT_FLAG_CONFIG).filter((c) => c.rule === 'churn')
    expect(all.map((c) => c.param).sort()).toEqual(['deletedRatio', 'maxSurviving'])
    // Useful flags had 120 and 160 surviving; false alarms 150, 170, 190. A cap at 130 keeps 120 only…
    const cap = all.find((c) => c.param === 'maxSurviving')!
    expect(cap.suggestion).not.toBeNull()
    expect(cap.suggestion!.caughtThen).toBe(2) // …but catching both useful ones (160) wins first
  })
})
