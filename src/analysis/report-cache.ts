/**
 * When a cached contribution report can be reused (CLAUDE.md §4: "recompute
 * only on new rows"). Pure.
 *
 * A report depends on the log *and* on its inputs, so it is stale when the
 * log has rows past its cursor, or when anything else it was computed from
 * changed: members, instructors, due date, submission time, weights, flag
 * thresholds.
 */
import type { FlagConfig, Weights } from './config'

/** Bump when the engine's output changes, so reports cached by an older engine are recomputed. */
export const ENGINE_VERSION = 2

export interface ReportInputs {
  memberIds: readonly string[]
  instructorIds: readonly string[]
  dueAt: number
  submittedAt: number | null
  /** When the assignment was created; shapes the last-minute window. */
  createdAt?: number | null
  weights: Weights
  flagConfig: FlagConfig
}

export interface CachedReportMeta {
  logCursor: number
  inputsKey: string
}

/** Order-insensitive for id lists, so reordering members doesn't force a recompute. */
export function reportInputsKey(inputs: ReportInputs): string {
  return JSON.stringify({
    engine: ENGINE_VERSION,
    createdAt: inputs.createdAt ?? null,
    memberIds: [...inputs.memberIds].sort(),
    instructorIds: [...new Set(inputs.instructorIds)].sort(),
    dueAt: inputs.dueAt,
    submittedAt: inputs.submittedAt,
    weights: sortKeys(inputs.weights),
    flagConfig: sortKeys(inputs.flagConfig),
  })
}

export function isReportFresh(cached: CachedReportMeta | null, latestLogId: number, inputsKey: string): boolean {
  return cached !== null && cached.logCursor === latestLogId && cached.inputsKey === inputsKey
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys)
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value as object)
        .sort()
        .map((k) => [k, sortKeys((value as Record<string, unknown>)[k])]),
    )
  }
  return value
}
