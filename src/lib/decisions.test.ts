import { describe, expect, it } from 'vitest'
import { decisionRecordId, DECISION_LABEL, DECISIONS, parseDecision } from './decisions'

describe('teacher decisions', () => {
  it('accepts exactly the three decisions from the spec', () => {
    expect([...DECISIONS].sort()).toEqual(['low_contribution_confirmed', 'needs_discussion', 'not_a_concern'])
    for (const d of DECISIONS) expect(parseDecision(d)).toBe(d)
    for (const bad of ['', 'freeloader', 'NOT_A_CONCERN', null, 3, undefined]) expect(parseDecision(bad)).toBeNull()
  })

  it('never labels anyone a freeloader', () => {
    for (const label of Object.values(DECISION_LABEL)) expect(label.toLowerCase()).not.toContain('freeloader')
  })

  it('keys one decision per student per group', () => {
    expect(decisionRecordId('g1', 'u1')).toBe(decisionRecordId('g1', 'u1'))
    expect(decisionRecordId('g1', 'u1')).not.toBe(decisionRecordId('g1', 'u2'))
    expect(decisionRecordId('g1', 'u1')).not.toBe(decisionRecordId('g2', 'u1'))
  })
})
