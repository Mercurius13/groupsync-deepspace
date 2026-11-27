/**
 * Per-assignment analysis settings (CLAUDE.md §4.3, §4.4). Pure — shared by
 * the analysis engine and the actions that store them on an assignment.
 */
import type { ContentType } from './attribution'

export interface Weights extends Record<ContentType, number> {
  pastedMultiplier: number
  importedMultiplier: number
  /** Credit per character of teammates' text a student deleted (revising is work). Moves excluded. */
  editingOthers: number
  /** Credit per character a student wrote that teammates later deleted (effort that didn't survive). Moves excluded. */
  removedByOthers: number
}

export const DEFAULT_WEIGHTS: Weights = {
  prose: 1.0,
  heading: 0.5,
  list: 1.0,
  tableText: 1.5,
  tableNumeric: 2.0,
  pastedMultiplier: 0.5,
  importedMultiplier: 0.25,
  editingOthers: 0.25,
  removedByOthers: 0.5,
}

export interface FlagConfig {
  low_share: { fraction: number }
  /**
   * The window is the last `hours`, or the last `createdFraction` of the time the
   * time between the assignment's creation and its due date, if that is shorter. Fires only when the student stands
   * out: their teammates' combined share in the window is at or below `share`.
   */
  last_minute: { share: number; hours: number; createdFraction: number }
  paste_heavy: { share: number }
  churn: { deletedRatio: number; maxSurviving: number }
  single_session: { maxSessions: number; groupMinSessions: number }
  no_activity: Record<string, never>
  /** Typed (not pasted) text arriving faster than `cpm` characters per minute (over 15–60 s), for a student who typed at least `minChars`. */
  fast_typing: { cpm: number; minChars: number }
}

export const DEFAULT_FLAG_CONFIG: FlagConfig = {
  low_share: { fraction: 0.5 },
  last_minute: { share: 0.7, hours: 24, createdFraction: 0.25 },
  paste_heavy: { share: 0.6 },
  churn: { deletedRatio: 0.8, maxSurviving: 200 },
  single_session: { maxSessions: 1, groupMinSessions: 3 },
  no_activity: {},
  fast_typing: { cpm: 900, minChars: 300 },
}

/** Minutes of quiet that end a session (§4.1). */
export const SESSION_GAP_MS = 30 * 60_000
export const DEFAULT_TIME_ZONE = 'America/New_York'

/** Parses a stored JSON setting over the defaults; malformed input falls back to defaults. */
export function parseWeights(raw: unknown): Weights {
  return { ...DEFAULT_WEIGHTS, ...numbersOnly(parseJson(raw)) }
}

export function parseFlagConfig(raw: unknown): FlagConfig {
  const parsed = parseJson(raw)
  // Settings saved before the rename called it openFraction.
  const lm = parsed.last_minute as Record<string, unknown> | undefined
  if (lm && typeof lm === 'object' && 'openFraction' in lm && !('createdFraction' in lm)) {
    parsed.last_minute = { ...lm, createdFraction: lm.openFraction }
    delete (parsed.last_minute as Record<string, unknown>).openFraction
  }
  const out = structuredClone(DEFAULT_FLAG_CONFIG) as unknown as Record<string, Record<string, number>>
  for (const [rule, settings] of Object.entries(parsed)) {
    if (rule in out && settings && typeof settings === 'object') {
      Object.assign(out[rule]!, numbersOnly(settings as Record<string, unknown>))
    }
  }
  return out as unknown as FlagConfig
}

function parseJson(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string' || !raw) return {}
  try {
    const v: unknown = JSON.parse(raw)
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function numbersOnly(obj: Record<string, unknown>): Record<string, number> {
  return Object.fromEntries(
    Object.entries(obj).filter((e): e is [string, number] => typeof e[1] === 'number' && Number.isFinite(e[1])),
  )
}

/** One editable number in the report settings: where it lives, its label, and its allowed range. */
export interface SettingField {
  /** 'weights' or a flag rule name. */
  group: 'weights' | keyof FlagConfig
  key: string
  label: string
  min: number
  max: number
  step: number
}

export const WEIGHT_FIELDS: SettingField[] = [
  { group: 'weights', key: 'prose', label: 'Prose', min: 0, max: 5, step: 0.05 },
  { group: 'weights', key: 'heading', label: 'Headings', min: 0, max: 5, step: 0.05 },
  { group: 'weights', key: 'list', label: 'Lists', min: 0, max: 5, step: 0.05 },
  { group: 'weights', key: 'tableText', label: 'Table text', min: 0, max: 5, step: 0.05 },
  { group: 'weights', key: 'tableNumeric', label: 'Table numbers', min: 0, max: 5, step: 0.05 },
  { group: 'weights', key: 'pastedMultiplier', label: 'Pasted text counts ×', min: 0, max: 1, step: 0.05 },
  { group: 'weights', key: 'importedMultiplier', label: 'Imported text counts ×', min: 0, max: 1, step: 0.05 },
  {
    group: 'weights',
    key: 'editingOthers',
    label: 'Credit per teammate character revised',
    min: 0,
    max: 2,
    step: 0.05,
  },
  {
    group: 'weights',
    key: 'removedByOthers',
    label: 'Credit per own character teammates removed',
    min: 0,
    max: 2,
    step: 0.05,
  },
]

export const FLAG_FIELDS: SettingField[] = [
  {
    group: 'low_share',
    key: 'fraction',
    label: 'Low contribution: below this fraction of an equal share',
    min: 0,
    max: 1,
    step: 0.05,
  },
  {
    group: 'last_minute',
    key: 'share',
    label: 'Last minute: share of writing in the window above',
    min: 0,
    max: 1,
    step: 0.05,
  },
  { group: 'last_minute', key: 'hours', label: 'Last minute: window, hours', min: 1, max: 240, step: 1 },
  {
    group: 'last_minute',
    key: 'createdFraction',
    label: 'Last minute: or this fraction of the time from creation to due date, if shorter',
    min: 0.01,
    max: 1,
    step: 0.01,
  },
  { group: 'paste_heavy', key: 'share', label: 'Paste heavy: pasted share above', min: 0, max: 1, step: 0.05 },
  { group: 'churn', key: 'deletedRatio', label: 'Churn: deleted own text ÷ written above', min: 0, max: 5, step: 0.05 },
  {
    group: 'churn',
    key: 'maxSurviving',
    label: 'Churn: only when fewer surviving characters than',
    min: 0,
    max: 100000,
    step: 10,
  },
  {
    group: 'single_session',
    key: 'maxSessions',
    label: 'Single session: this many sessions or fewer',
    min: 0,
    max: 20,
    step: 1,
  },
  {
    group: 'single_session',
    key: 'groupMinSessions',
    label: 'Single session: while the group had at least',
    min: 0,
    max: 100,
    step: 1,
  },
  {
    group: 'fast_typing',
    key: 'cpm',
    label: 'Fast typing: characters per minute above',
    min: 100,
    max: 10000,
    step: 10,
  },
  {
    group: 'fast_typing',
    key: 'minChars',
    label: 'Fast typing: only for students who typed at least',
    min: 0,
    max: 100000,
    step: 10,
  },
]

export type ValidatedSettings = { ok: true; weights: Weights; flagConfig: FlagConfig } | { ok: false; error: string }

/**
 * Validates teacher-edited settings: only known numbers, each within its range.
 * Missing values keep their defaults.
 */
export function validateSettings(rawWeights: unknown, rawFlags: unknown): ValidatedSettings {
  const weights = { ...DEFAULT_WEIGHTS } as unknown as Record<string, number>
  const flagConfig = structuredClone(DEFAULT_FLAG_CONFIG) as unknown as Record<string, Record<string, number>>
  const w = rawWeights ?? {}
  const f = rawFlags ?? {}
  if (typeof w !== 'object' || Array.isArray(w) || typeof f !== 'object' || Array.isArray(f)) {
    return { ok: false, error: 'Settings must be objects' }
  }
  for (const [key, value] of Object.entries(w as Record<string, unknown>)) {
    const field = WEIGHT_FIELDS.find((x) => x.key === key)
    if (!field) return { ok: false, error: `Unknown weight "${key}"` }
    const bad = outOfRange(field, value)
    if (bad) return { ok: false, error: bad }
    weights[key] = value as number
  }
  for (const [rule, settings] of Object.entries(f as Record<string, unknown>)) {
    if (!(rule in flagConfig)) return { ok: false, error: `Unknown flag "${rule}"` }
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
      return { ok: false, error: `Settings for "${rule}" must be an object` }
    }
    for (const [key, value] of Object.entries(settings as Record<string, unknown>)) {
      const field = FLAG_FIELDS.find((x) => x.group === rule && x.key === key)
      if (!field) return { ok: false, error: `Unknown setting "${rule}.${key}"` }
      const bad = outOfRange(field, value)
      if (bad) return { ok: false, error: bad }
      flagConfig[rule]![key] = value as number
    }
  }
  return { ok: true, weights: weights as unknown as Weights, flagConfig: flagConfig as unknown as FlagConfig }
}

function outOfRange(field: SettingField, value: unknown): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return `${field.label}: must be a number`
  if (value < field.min || value > field.max) return `${field.label}: must be between ${field.min} and ${field.max}`
  return null
}
