/**
 * Report settings for one assignment (teachers and the admin): scoring
 * weights and flag thresholds, plus what teachers' feedback on flags says
 * about each threshold. Suggestions are only ever applied by a teacher
 * pressing Save; reports then recompute.
 */

import { useCallback, useEffect, useState } from 'react'
import { Button, Input, useToast } from '@/components/ui'
import { callAction } from '@/lib/call-action'
import { useMe } from '@/lib/use-me'
import {
  DEFAULT_FLAG_CONFIG,
  DEFAULT_WEIGHTS,
  FLAG_FIELDS,
  WEIGHT_FIELDS,
  type FlagConfig,
  type SettingField,
  type Weights,
} from '@/analysis/config'
import type { RuleCalibration } from '@/analysis/calibration'
import { RULE_SHORT } from './GroupReport'

type Values = Record<string, Record<string, number>>

function toValues(weights: Weights, flagConfig: FlagConfig): Values {
  return {
    weights: { ...(weights as unknown as Record<string, number>) },
    ...(structuredClone(flagConfig) as unknown as Values),
  }
}

export function ReportSettings({ assignmentId }: { assignmentId: string }) {
  const toast = useToast()
  const [values, setValues] = useState<Values | null>(null)
  const [saved, setSaved] = useState<string>('')
  const [calibration, setCalibration] = useState<{ feedbackCount: number; calibration: RuleCalibration[] } | null>(null)
  const [saving, setSaving] = useState(false)
  const me = useMe()
  /** The admin can learn from every section's feedback, not just this one's. */
  const [allSections, setAllSections] = useState(false)

  const load = useCallback(() => {
    callAction<{ weights: Weights; flagConfig: FlagConfig }>('assignment-settings-get', { assignmentId })
      .then((s) => {
        const v = toValues(s.weights, s.flagConfig)
        setValues(v)
        setSaved(JSON.stringify(v))
      })
      .catch(() => setValues(null))
    callAction<{ feedbackCount: number; calibration: RuleCalibration[] }>('calibration-get', {
      assignmentId,
      scope: allSections ? 'department' : 'section',
    })
      .then(setCalibration)
      .catch(() => setCalibration(null))
  }, [assignmentId, allSections])
  useEffect(load, [load])

  if (!values) return null
  const dirty = JSON.stringify(values) !== saved
  const set = (f: SettingField, n: number) =>
    setValues((v) => (v ? { ...v, [f.group]: { ...v[f.group], [f.key]: n } } : v))

  const save = async () => {
    setSaving(true)
    try {
      const { weights, ...flagConfig } = values
      await callAction('assignment-settings-set', { assignmentId, weights, flagConfig })
      setSaved(JSON.stringify(values))
      toast.success('Settings saved', 'Reports for this assignment will recompute when opened.')
      load()
    } catch (err) {
      toast.error('Not saved', err instanceof Error ? err.message : undefined)
    } finally {
      setSaving(false)
    }
  }

  return (
    <details className="rounded-lg border border-border bg-card p-5" data-testid="report-settings">
      <summary className="cursor-pointer text-sm font-semibold">Report settings and feedback</summary>
      <p className="mt-2 text-xs text-muted-foreground">
        These numbers decide the hypothetical share and when a flag appears, for this assignment only. Changing them
        never changes a grade; reports recompute when opened.
      </p>

      <Fields title="Scoring weights" fields={WEIGHT_FIELDS} values={values} onChange={set} />
      <Fields title="Flag thresholds" fields={FLAG_FIELDS} values={values} onChange={set} />

      <div className="mt-4 flex flex-wrap gap-2">
        <Button size="sm" onClick={() => void save()} disabled={!dirty || saving} data-testid="settings-save">
          {saving ? 'Saving…' : 'Save settings'}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => setValues(toValues(DEFAULT_WEIGHTS, DEFAULT_FLAG_CONFIG))}
          data-testid="settings-defaults"
        >
          Reset to defaults
        </Button>
        {dirty ? <span className="self-center text-xs text-muted-foreground">Unsaved changes</span> : null}
      </div>

      <section className="mt-6" data-testid="calibration">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">What your feedback says</h3>
          {me.isDepartmentAdmin ? (
            <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={allSections}
                onChange={(e) => setAllSections(e.target.checked)}
                data-testid="calibration-all-sections"
              />
              All sections (department-wide)
            </label>
          ) : null}
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          From every “Useful”, “False alarm” and “Should have flagged” mark given in{' '}
          {allSections ? 'every section of the department' : 'this section'}
          {calibration ? ` (${calibration.feedbackCount} students reviewed)` : ''}. A suggestion keeps every flag you
          marked useful and fires on as few false alarms as possible. Nothing changes until you save.
        </p>
        <ul className="mt-2 space-y-2 text-sm">
          {calibration?.calibration
            .filter((c) => c.param)
            .map((c) => {
              const field = FLAG_FIELDS.find((f) => f.group === c.rule && f.key === c.param)!
              return (
                <li
                  key={`${c.rule}.${c.param}`}
                  className="rounded-md border border-border p-3"
                  data-testid="calibration-rule"
                  data-rule={c.rule}
                  data-param={c.param}
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="font-medium" title={RULE_SHORT[c.rule]}>
                      {field.label}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {c.useful} useful · {c.falseAlarms} false alarms · {c.missed} missed
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Threshold now {c.current}. {c.suggestion ? `Suggested ${c.suggestion.value}: ${c.note}.` : c.note}
                  </p>
                  {c.suggestion ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      className="mt-2"
                      onClick={() => set(field, c.suggestion!.value)}
                      data-testid="calibration-use"
                    >
                      Use {c.suggestion.value}
                    </Button>
                  ) : null}
                </li>
              )
            })}
        </ul>
      </section>
    </details>
  )
}

function Fields({
  title,
  fields,
  values,
  onChange,
}: {
  title: string
  fields: SettingField[]
  values: Values
  onChange: (f: SettingField, n: number) => void
}) {
  return (
    <fieldset className="mt-4">
      <legend className="text-sm font-semibold">{title}</legend>
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        {fields.map((f) => (
          <label key={`${f.group}.${f.key}`} className="flex items-center justify-between gap-3 text-xs">
            <span className="text-muted-foreground">{f.label}</span>
            <Input
              type="number"
              className="h-8 w-24 shrink-0"
              min={f.min}
              max={f.max}
              step={f.step}
              value={values[f.group]?.[f.key] ?? ''}
              onChange={(e) => {
                const n = Number(e.target.value)
                if (e.target.value !== '' && Number.isFinite(n)) onChange(f, n)
              }}
              data-testid={`setting-${f.group}-${f.key}`}
            />
          </label>
        ))}
      </div>
    </fieldset>
  )
}
