import { describe, expect, it } from 'vitest'
import { DEFAULT_FLAG_CONFIG, DEFAULT_WEIGHTS, FLAG_FIELDS, validateSettings, WEIGHT_FIELDS } from './config'

describe('report settings', () => {
  it('has a form field for every weight and every numeric flag setting', () => {
    expect(WEIGHT_FIELDS.map((f) => f.key).sort()).toEqual(Object.keys(DEFAULT_WEIGHTS).sort())
    const flagKeys = Object.entries(DEFAULT_FLAG_CONFIG).flatMap(([rule, s]) =>
      Object.keys(s).map((k) => `${rule}.${k}`),
    )
    expect(FLAG_FIELDS.map((f) => `${f.group}.${f.key}`).sort()).toEqual(flagKeys.sort())
    for (const f of [...WEIGHT_FIELDS, ...FLAG_FIELDS]) {
      const value =
        f.group === 'weights'
          ? (DEFAULT_WEIGHTS as unknown as Record<string, number>)[f.key]!
          : (DEFAULT_FLAG_CONFIG as unknown as Record<string, Record<string, number>>)[f.group]![f.key]!
      expect(value, `${f.group}.${f.key}`).toBeGreaterThanOrEqual(f.min)
      expect(value, `${f.group}.${f.key}`).toBeLessThanOrEqual(f.max)
    }
  })

  it('accepts known numbers in range over the defaults', () => {
    const v = validateSettings({ heading: 1 }, { paste_heavy: { share: 0.8 } })
    expect(v.ok && v.weights.heading).toBe(1)
    expect(v.ok && v.weights.prose).toBe(1)
    expect(v.ok && v.flagConfig.paste_heavy.share).toBe(0.8)
    expect(v.ok && v.flagConfig.low_share.fraction).toBe(0.5)
  })

  it('rejects unknown keys, non-numbers and out-of-range values', () => {
    expect(validateSettings({ bogus: 1 }, {})).toMatchObject({ ok: false })
    expect(validateSettings({}, { bogus: {} })).toMatchObject({ ok: false })
    expect(validateSettings({}, { churn: { nope: 1 } })).toMatchObject({ ok: false })
    expect(validateSettings({ prose: '2' }, {})).toMatchObject({ ok: false })
    expect(validateSettings({ pastedMultiplier: 1.5 }, {})).toMatchObject({ ok: false })
    expect(validateSettings({}, { paste_heavy: { share: -0.1 } })).toMatchObject({ ok: false })
    expect(validateSettings([], {})).toMatchObject({ ok: false })
  })
})
