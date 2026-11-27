/**
 * Learning from teacher feedback, without a black box. Each piece of
 * feedback is a labelled example: a flag a teacher found useful (it should
 * fire), a false alarm (it should not), or a student the teacher says the
 * rule missed (it should have fired). For each rule we look for the
 * threshold that catches every example it should, while firing on as few
 * false alarms as possible, and show the teacher exactly what would change.
 * Nothing is applied automatically.
 *
 * Pure: no DeepSpace imports.
 */
import { FLAG_FIELDS, type FlagConfig } from './config'
import type { FlagRule } from './report'

export type Verdict = 'useful' | 'false_alarm' | 'missed'

export interface FeedbackSample {
  rule: FlagRule
  /** The student's measured values when the teacher gave feedback (Report.measures). */
  measures: Record<string, number>
  verdict: Verdict
}

type Direction = 'above' | 'below' | 'atMost' | 'atLeast'

/**
 * Every adjustable setting: the rule it belongs to, the measured value it is
 * compared with, and how. A rule with two conditions (churn, single session)
 * has two settings; each is calibrated on its own condition.
 */
export const CALIBRATIONS: { rule: FlagRule; param: string; measure: string; direction: Direction }[] = [
  // measures.low_share is the share relative to an equal share, compared with `fraction`.
  { rule: 'low_share', param: 'fraction', measure: 'low_share', direction: 'below' },
  { rule: 'last_minute', param: 'share', measure: 'last_minute', direction: 'above' },
  { rule: 'paste_heavy', param: 'share', measure: 'paste_heavy', direction: 'above' },
  { rule: 'churn', param: 'deletedRatio', measure: 'churn', direction: 'above' },
  { rule: 'churn', param: 'maxSurviving', measure: 'churn_surviving', direction: 'below' },
  { rule: 'single_session', param: 'maxSessions', measure: 'single_session', direction: 'atMost' },
  { rule: 'single_session', param: 'groupMinSessions', measure: 'single_session_group', direction: 'atLeast' },
  { rule: 'fast_typing', param: 'cpm', measure: 'fast_typing', direction: 'above' },
]

/** Rules with at least one threshold (those a teacher can say "should have fired"). */
export const CALIBRATED: Partial<Record<FlagRule, true>> = Object.fromEntries(CALIBRATIONS.map((c) => [c.rule, true]))

export const MIN_SAMPLES = 5

export interface RuleCalibration {
  rule: FlagRule
  param: string
  current: number | null
  useful: number
  falseAlarms: number
  missed: number
  /** null when there is too little feedback or no better threshold. */
  suggestion: {
    value: number
    /** Examples that should fire and do, now and with the suggestion. */
    caughtNow: number
    caughtThen: number
    /** False alarms that fire, now and with the suggestion. */
    falseNow: number
    falseThen: number
  } | null
  note: string
}

export function calibrate(samples: readonly FeedbackSample[], config: FlagConfig): RuleCalibration[] {
  return CALIBRATIONS.map((spec) => {
    const rule = spec.rule
    const mine = samples
      .filter((s) => s.rule === rule && typeof s.measures[spec.measure] === 'number')
      .map((s) => ({ verdict: s.verdict, measured: s.measures[spec.measure]! }))
    const useful = mine.filter((s) => s.verdict === 'useful').length
    const falseAlarms = mine.filter((s) => s.verdict === 'false_alarm').length
    const missed = mine.filter((s) => s.verdict === 'missed').length
    const current = (config as unknown as Record<string, Record<string, number>>)[rule]![spec.param]!
    const result = { rule, param: spec.param, current, useful, falseAlarms, missed }
    if (mine.length < MIN_SAMPLES) {
      return {
        ...result,
        suggestion: null,
        note: `Not enough feedback yet (${mine.length} of ${MIN_SAMPLES}).`,
      }
    }
    const should = mine.filter((s) => s.verdict !== 'false_alarm').map((s) => s.measured)
    const shouldNot = mine.filter((s) => s.verdict === 'false_alarm').map((s) => s.measured)
    const score = (t: number) => ({
      caught: should.filter((m) => fires(m, t, spec.direction)).length,
      falseFired: shouldNot.filter((m) => fires(m, t, spec.direction)).length,
    })
    const now = score(current)
    const field = FLAG_FIELDS.find((f) => f.group === rule && f.key === spec.param)!
    let best = { t: current, ...now }
    for (const raw of candidates(
      mine.map((s) => s.measured),
      spec.direction,
      field.step,
    )) {
      const t = clamp(roundTo(raw, field.step), field.min, field.max)
      const s = score(t)
      const better =
        s.caught > best.caught ||
        (s.caught === best.caught && s.falseFired < best.falseFired) ||
        (s.caught === best.caught &&
          s.falseFired === best.falseFired &&
          Math.abs(t - current) < Math.abs(best.t - current))
      if (better) best = { t, ...s }
    }
    const improves = best.caught > now.caught || (best.caught === now.caught && best.falseFired < now.falseFired)
    if (!improves || best.t === current) {
      return { ...result, suggestion: null, note: 'The current threshold already fits your feedback best.' }
    }
    return {
      ...result,
      suggestion: {
        value: best.t,
        caughtNow: now.caught,
        caughtThen: best.caught,
        falseNow: now.falseFired,
        falseThen: best.falseFired,
      },
      note: describe(rule, now, best, should.length, shouldNot.length),
    }
  })
}

export function fires(measured: number, threshold: number, direction: Direction): boolean {
  if (direction === 'above') return measured > threshold
  if (direction === 'below') return measured < threshold
  if (direction === 'atLeast') return measured >= threshold
  return measured <= threshold
}

/** Thresholds between (and just beyond) the measured values: the only places the outcome can change. */
function candidates(values: number[], direction: Direction, step: number): number[] {
  const u = [...new Set(values)].sort((a, b) => a - b)
  if (direction === 'atMost' || direction === 'atLeast') {
    const out: number[] = []
    for (let i = Math.floor(u[0]!) - 1; i <= Math.ceil(u.at(-1)!); i++) out.push(i)
    return out
  }
  const out: number[] = []
  for (let i = 0; i + 1 < u.length; i++) out.push((u[i]! + u[i + 1]!) / 2)
  const span = Math.max(1e-6, (u.at(-1)! - u[0]!) / 10)
  out.push(u[0]! - span, u.at(-1)! + span, ...u)
  // One setting step either side of each value, so rounding to the step can't land on a value.
  for (const v of u) out.push(v - step, v + step)
  return out
}

function roundTo(x: number, step: number): number {
  const decimals = Math.max(0, -Math.floor(Math.log10(step)))
  return Number((Math.round(x / step) * step).toFixed(decimals))
}

function clamp(x: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, x))
}

function describe(
  _rule: FlagRule,
  now: { caught: number; falseFired: number },
  then: { caught: number; falseFired: number },
  shouldCount: number,
  falseCount: number,
): string {
  const parts: string[] = []
  if (then.caught !== now.caught) parts.push(`would catch ${then.caught} of ${shouldCount} (now ${now.caught})`)
  if (then.falseFired !== now.falseFired)
    parts.push(`false alarms ${now.falseFired} → ${then.falseFired} of ${falseCount}`)
  return parts.join('; ')
}
