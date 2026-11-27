/**
 * Contribution report for one submitted group — for teachers and the
 * department admin. Every number is shown with how it was computed; the
 * score is labelled "Hypothetical" and flags are framed as things to review,
 * never verdicts (CLAUDE.md §4.3, §6).
 */

import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { callAction } from '@/lib/call-action'
import type { GroupReport as Report } from '@/actions/reports'
import type { Flag } from '@/analysis/report'
import { PersonName, usePeople } from './PersonName'
import { Button, Textarea } from '@/components/ui'
import { DECISION_LABEL, DECISIONS, NOTE_MAX, type Decision, type TeacherDecision } from '@/lib/decisions'
import type { FlagFeedback } from '@/actions/feedback-shared'
import { CALIBRATED } from '@/analysis/calibration'

const TYPES = ['prose', 'heading', 'list', 'tableText', 'tableNumeric'] as const
const TYPE_LABEL: Record<(typeof TYPES)[number], string> = {
  prose: 'prose',
  heading: 'headings',
  list: 'lists',
  tableText: 'table text',
  tableNumeric: 'table numbers',
}

/** Flag titles: things to review, never verdicts (CLAUDE.md §6). */
const RULE_TITLE: Record<Flag['rule'], string> = {
  low_share: 'Possible low contribution — review the evidence',
  last_minute: 'Most of their writing came in the last 24 hours',
  paste_heavy: 'Most of their text was pasted in large blocks',
  churn: 'Wrote and deleted a lot, little survives',
  single_session: 'All their work happened in one session',
  no_activity: 'No edits in this document',
  fast_typing: 'Typed faster than a person usually types — check where the text came from',
}

/** Short rule names for checkboxes and the calibration panel. */
export const RULE_SHORT: Record<Flag['rule'], string> = {
  low_share: 'Low contribution',
  last_minute: 'Last minute',
  paste_heavy: 'Paste heavy',
  churn: 'Churn',
  single_session: 'Single session',
  no_activity: 'No activity',
  fast_typing: 'Fast typing',
}

/** Rule, threshold and measured value, in words. */
const RULE_DETAIL: Record<Flag['rule'], (f: Flag) => { rule: string; threshold: string; measured: string }> = {
  low_share: (f) => ({
    rule: 'Hypothetical share below half an equal share',
    threshold: `below ${pct(f.threshold)}`,
    measured: pct(f.measured),
  }),
  last_minute: (f) => ({
    rule: 'Share of their writing in the last 24 h before the due date (or the last quarter of a shorter assignment), while teammates wrote earlier',
    threshold: `above ${pct(f.threshold)}`,
    measured: pct(f.measured),
  }),
  paste_heavy: (f) => ({
    rule: 'Pasted characters ÷ (typed + pasted)',
    threshold: `above ${pct(f.threshold)}`,
    measured: pct(f.measured),
  }),
  churn: (f) => ({
    rule: 'Own deletions ÷ characters written, with under 200 surviving',
    threshold: `above ${pct(f.threshold)}`,
    measured: pct(f.measured),
  }),
  single_session: (f) => ({
    rule: 'Editing sessions (30 min gap) while the group had 3 or more',
    threshold: `${f.threshold} or fewer`,
    measured: `${f.measured}`,
  }),
  no_activity: () => ({ rule: 'Edits by this student', threshold: 'none', measured: '0' }),
  fast_typing: (f) => ({
    rule: 'Fastest typing (not pasting), characters per minute over 15–60 s',
    threshold: `above ${f.threshold} per minute`,
    measured: `${f.measured} per minute`,
  }),
}

function pct(x: number) {
  return `${Math.round(x * 100)}%`
}

function when(ms: number | null) {
  return ms ? new Date(ms).toLocaleString() : '—'
}

export function GroupReport({ groupId, documentId }: { groupId: string; documentId?: string | null }) {
  const { nameOf } = usePeople()
  const [report, setReport] = useState<Report | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [decisions, setDecisions] = useState<TeacherDecision[]>([])
  const [feedback, setFeedback] = useState<FlagFeedback[]>([])
  const [feedbackError, setFeedbackError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    callAction<Report>('group-report', { groupId })
      .then((r) => {
        if (!live) return
        setReport(r)
        setDecisions(r.decisions)
        setFeedback(r.feedback ?? [])
      })
      .catch((err: unknown) => live && setError(err instanceof Error ? err.message : 'Could not load the report'))
    return () => {
      live = false
    }
  }, [groupId])

  const feedbackFor = (studentId: string): FlagFeedback =>
    feedback.find((x) => x.studentId === studentId) ?? {
      groupId,
      studentId,
      verdicts: {},
      missed: [],
      decidedBy: '',
      decidedAt: 0,
    }
  const sendFeedback = async (
    studentId: string,
    verdicts: FlagFeedback['verdicts'],
    missed: FlagFeedback['missed'],
  ) => {
    setFeedbackError(null)
    try {
      const saved = await callAction<FlagFeedback>('flag-feedback-set', { groupId, studentId, verdicts, missed })
      setFeedback((all) => [...all.filter((x) => x.studentId !== studentId), saved])
    } catch (err) {
      setFeedbackError(err instanceof Error ? err.message : 'Feedback not saved')
    }
  }

  if (error) return <p className="text-sm text-muted-foreground">{error}</p>
  if (!report) return <p className="text-sm text-muted-foreground">Computing report…</p>

  const w = report.weights
  return (
    <div className="space-y-4 text-sm" data-testid="group-report">
      {report.finalizedAt ? (
        <p className="rounded-md border border-border bg-muted/40 p-2 text-xs" data-testid="report-finalized">
          Grades finalised {when(report.finalizedAt)}. This report is frozen and the keystroke history was deleted, so
          the replay and settings changes no longer apply to this group.
        </p>
      ) : null}
      <p className="text-muted-foreground">
        Generated {when(report.generatedAt)}
        {report.cached ? ' (no new edits since)' : ''}. Numbers come from every saved edit; you make the call.
      </p>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] border-collapse text-left">
          <thead className="text-xs text-muted-foreground">
            <tr className="border-b border-border">
              <th className="py-2 pr-3 font-medium">Student</th>
              <th className="py-2 pr-3 font-medium">Hypothetical share</th>
              <th className="py-2 pr-3 font-medium">Typed</th>
              <th className="py-2 pr-3 font-medium">Pasted · moved</th>
              <th className="py-2 pr-3 font-medium">Surviving</th>
              <th className="py-2 pr-3 font-medium">Deleted (own / others')</th>
              <th className="py-2 pr-3 font-medium">Removed by others</th>
              <th className="py-2 pr-3 font-medium">Days · sessions · minutes</th>
              <th className="py-2 font-medium">Last-minute window</th>
            </tr>
          </thead>
          <tbody>
            {report.perStudent.map((s) => (
              <tr key={s.userId} className="border-b border-border align-top" data-testid="report-row">
                <td className="py-2 pr-3">
                  <PersonName userId={s.userId} />
                  <div className="text-xs text-muted-foreground">
                    {when(s.firstEditAt)} → {when(s.lastEditAt)}
                  </div>
                </td>
                <td className="py-2 pr-3 font-medium" data-testid="report-share">
                  {pct(s.share)}
                  <div className="text-xs font-normal text-muted-foreground">
                    weighted {s.weightedSurviving.toFixed(1)}
                  </div>
                </td>
                <td className="py-2 pr-3">
                  {s.typedChars}
                  {s.offlineChars ? (
                    <div className="text-xs text-muted-foreground">{s.offlineChars} typed offline</div>
                  ) : null}
                </td>
                <td className="py-2 pr-3">
                  {s.pastedChars}
                  {s.movedChars ? <div className="text-xs text-muted-foreground">{s.movedChars} moved</div> : null}
                </td>
                <td className="py-2 pr-3">
                  {s.survivingChars}
                  <div className="text-xs text-muted-foreground">
                    {TYPES.filter((t) => s.survivingByType[t])
                      .map((t) => `${s.survivingByType[t]} ${TYPE_LABEL[t]}`)
                      .join(', ') || 'none'}
                    {s.survivingPastedChars ? ` · ${s.survivingPastedChars} pasted` : ''}
                  </div>
                </td>
                <td className="py-2 pr-3">
                  {s.deletedOwn} / {s.deletedOthers}
                </td>
                <td className="py-2 pr-3">{s.removedByOthers ?? 0}</td>
                <td className="py-2 pr-3">
                  {s.activeDays} · {s.sessions} · {s.activeMinutes ?? '—'}
                  {s.afterSubmissionRows ? (
                    <div className="text-xs text-muted-foreground">
                      +{s.afterSubmissionRows} edits after submission (not scored)
                    </div>
                  ) : null}
                </td>
                <td className="py-2">{pct(s.lastMinuteShare)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <details className="rounded-md border border-border p-3">
        <summary className="cursor-pointer font-medium">How the hypothetical share is computed</summary>
        <p className="mt-2 text-muted-foreground">
          Weighted = Σ surviving characters × type weight ({TYPES.map((t) => `${TYPE_LABEL[t]} ${w[t]}`).join(', ')}),
          minus {(1 - w.pastedMultiplier).toFixed(2)} × the weighted surviving characters that were pasted, plus{' '}
          {w.editingOthers ?? 0} × teammates’ characters they deleted (revising), plus {w.removedByOthers ?? 0} × their
          own characters teammates deleted. Moved text (cut and pasted back, or undone) counts for whoever first wrote
          it. Share = a student’s weighted total ÷ the group’s. Scores describe the document as submitted; later edits
          are listed, not scored. It is a starting point for your judgement, not a grade.
        </p>
      </details>

      <section>
        <h4 className="font-semibold">Things to review</h4>
        {report.flags.length === 0 ? <p className="text-muted-foreground">Nothing stood out.</p> : null}
        <ul className="mt-2 space-y-2">
          {report.flags.map((f) => (
            <FlagCard
              key={f.id}
              flag={f}
              name={nameOf(f.userId)}
              documentId={documentId ?? null}
              verdict={feedbackFor(f.userId).verdicts[f.rule] ?? null}
              onVerdict={(v) => {
                const fb = feedbackFor(f.userId)
                const verdicts = { ...fb.verdicts }
                if (v) verdicts[f.rule] = v
                else delete verdicts[f.rule]
                void sendFeedback(f.userId, verdicts, fb.missed)
              }}
            />
          ))}
        </ul>
      </section>

      <section>
        <h4 className="font-semibold">Your decisions</h4>
        <p className="text-xs text-muted-foreground">
          Your own record, one per student. GroupSync never changes a grade or score because of a flag or a decision,
          and never tells students about either.
        </p>
        <div className="mt-2 space-y-2">
          {report.perStudent.map((s) => (
            <DecisionCard
              key={s.userId}
              groupId={groupId}
              studentId={s.userId}
              flagCount={report.flags.filter((f) => f.userId === s.userId).length}
              initial={decisions.find((d) => d.studentId === s.userId) ?? null}
              onSaved={(d) => setDecisions((all) => [...all.filter((x) => x.studentId !== d.studentId), d])}
              missedPicker={
                <MissedRules
                  flaggedRules={report.flags.filter((f) => f.userId === s.userId).map((f) => f.rule)}
                  missed={feedbackFor(s.userId).missed}
                  onChange={(missed) => void sendFeedback(s.userId, feedbackFor(s.userId).verdicts, missed)}
                />
              }
            />
          ))}
          {feedbackError ? <p className="text-xs text-destructive">{feedbackError}</p> : null}
        </div>
      </section>

      {report.integrity.length || report.instructorEdits.length ? (
        <section>
          <h4 className="font-semibold">Notes on the record</h4>
          <ul className="mt-1 list-inside list-disc text-muted-foreground">
            {report.instructorEdits.map((e) => (
              <li key={`i-${e.userId}`}>
                Instructor edits by {nameOf(e.userId)}: {e.rows} edits, {e.insertedChars} characters — not counted for
                any student.
              </li>
            ))}
            {report.integrity.map((w, i) => (
              <li key={`w-${i}`}>
                {w.kind === 'non_member_rows' && `${nameOf(w.userId)} is not in this group but made ${w.rows} edits.`}
                {w.kind === 'late_rows' &&
                  `${nameOf(w.userId)} made ${w.rows} edits after the due date (counted, marked late).`}
                {w.kind === 'after_submission_rows' &&
                  `${nameOf(w.userId)} made ${w.rows} edits after the group submitted (kept, not scored).`}
                {w.kind === 'client_id_conflict' &&
                  'One editing session was linked to two different people; check the replay.'}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  )
}

function replayLink(documentId: string, at?: number) {
  return `/documents/${documentId}/replay${at === undefined ? '' : `?t=${at}`}`
}

function FlagCard({
  flag: f,
  name,
  documentId,
  verdict,
  onVerdict,
}: {
  flag: Flag
  name: string
  documentId: string | null
  verdict: 'useful' | 'false_alarm' | null
  onVerdict: (v: 'useful' | 'false_alarm' | null) => void
}) {
  const d = RULE_DETAIL[f.rule](f)
  return (
    <li className="rounded-md border border-border p-3" data-testid="report-flag" data-rule={f.rule}>
      <p>
        <span className="font-medium">{name}</span> — {RULE_TITLE[f.rule]}
      </p>
      <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 text-xs text-muted-foreground">
        <dt>Rule</dt>
        <dd>{d.rule}</dd>
        <dt>Threshold</dt>
        <dd>{d.threshold}</dd>
        <dt>Measured</dt>
        <dd data-testid="flag-measured">{d.measured}</dd>
      </dl>
      {f.evidence.length ? (
        <ul className="mt-2 list-inside list-disc text-xs text-muted-foreground">
          {f.evidence.map((e) => (
            <li key={`${f.id}-${e.logId}-${e.summary}`}>
              {documentId ? (
                <Link
                  to={replayLink(documentId, e.at)}
                  className="underline underline-offset-2 hover:text-foreground"
                  data-testid="evidence-replay"
                >
                  {when(e.at)}
                </Link>
              ) : (
                when(e.at)
              )}{' '}
              — {e.summary}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-xs text-muted-foreground">No single moment to point to.</p>
      )}
      {documentId ? (
        <Link
          to={replayLink(documentId, f.evidence[0]?.at)}
          className="mt-2 inline-block text-xs font-medium underline underline-offset-2"
          data-testid="flag-replay"
        >
          {f.evidence.length ? 'Watch in replay' : 'Watch the whole replay'}
        </Link>
      ) : null}
      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground" data-testid="flag-feedback">
        <span>Was this flag helpful?</span>
        {(['useful', 'false_alarm'] as const).map((v) => (
          <button
            key={v}
            type="button"
            aria-pressed={verdict === v}
            onClick={() => onVerdict(verdict === v ? null : v)}
            className={`rounded-full border px-2 py-0.5 ${verdict === v ? 'border-foreground text-foreground' : 'border-border'}`}
            data-testid={`flag-${v}`}
          >
            {v === 'useful' ? 'Useful' : 'False alarm'}
          </button>
        ))}
      </div>
    </li>
  )
}

function DecisionCard({
  groupId,
  studentId,
  flagCount,
  initial,
  onSaved,
  missedPicker,
}: {
  groupId: string
  studentId: string
  flagCount: number
  initial: TeacherDecision | null
  onSaved: (d: TeacherDecision) => void
  missedPicker?: React.ReactNode
}) {
  const { nameOf } = usePeople()
  const [decision, setDecision] = useState<Decision | ''>(initial?.decision ?? '')
  const [note, setNote] = useState(initial?.note ?? '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const dirty = decision !== (initial?.decision ?? '') || note.trim() !== (initial?.note ?? '')

  const save = async () => {
    if (!decision) return
    setSaving(true)
    setError(null)
    try {
      onSaved(await callAction<TeacherDecision>('decision-set', { groupId, studentId, decision, note }))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save')
    } finally {
      setSaving(false)
    }
  }

  const clear = async () => {
    setSaving(true)
    setError(null)
    try {
      const d = await callAction<TeacherDecision>('decision-set', { groupId, studentId, decision: null })
      setDecision('')
      setNote('')
      onSaved(d)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not clear')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="rounded-md border border-border p-3" data-testid="decision-card" data-student={studentId}>
      <div className="flex flex-wrap items-center gap-2">
        <PersonName userId={studentId} />
        <span className="text-xs text-muted-foreground">
          {flagCount === 0 ? 'no flags' : flagCount === 1 ? '1 flag' : `${flagCount} flags`}
        </span>
        <select
          aria-label={`Decision for ${nameOf(studentId)}`}
          className="ml-auto rounded-md border border-border bg-background px-2 py-1 text-sm"
          value={decision}
          onChange={(e) => setDecision(e.target.value as Decision | '')}
          data-testid="decision-select"
        >
          <option value="">No decision yet</option>
          {DECISIONS.map((d) => (
            <option key={d} value={d}>
              {DECISION_LABEL[d]}
            </option>
          ))}
        </select>
      </div>
      <Textarea
        className="mt-2"
        rows={2}
        maxLength={NOTE_MAX}
        placeholder="Note (optional) — what you saw, what you will do"
        value={note}
        onChange={(e) => setNote(e.target.value)}
        aria-label={`Note for ${nameOf(studentId)}`}
        data-testid="decision-note"
      />
      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <Button
          size="sm"
          onClick={() => void save()}
          disabled={!decision || !dirty || saving}
          data-testid="decision-save"
        >
          {saving ? 'Saving…' : initial?.decision ? 'Update decision' : 'Save decision'}
        </Button>
        {initial?.decision ? (
          <>
            <span data-testid="decision-saved">
              {DECISION_LABEL[initial.decision]} — recorded by {nameOf(initial.decidedBy)}, {when(initial.decidedAt)}
            </span>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void clear()}
              disabled={saving}
              data-testid="decision-clear"
            >
              Clear decision
            </Button>
          </>
        ) : initial ? (
          <span data-testid="decision-saved">
            Cleared by {nameOf(initial.decidedBy)}, {when(initial.decidedAt)}
          </span>
        ) : null}
        {error ? <span className="text-destructive">{error}</span> : null}
      </div>
      {initial?.history.length ? (
        <details className="mt-2 text-xs text-muted-foreground" data-testid="decision-history">
          <summary className="cursor-pointer">Earlier versions ({initial.history.length})</summary>
          <ul className="mt-1 space-y-1">
            {[...initial.history].reverse().map((v, i) => (
              <li key={i}>
                {v.decision ? DECISION_LABEL[v.decision] : 'Cleared'}
                {v.note ? ` — “${v.note}”` : ''} · {nameOf(v.decidedBy)}, {when(v.decidedAt)}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {missedPicker}
    </div>
  )
}

/** "Should have been flagged for…": rules with a threshold that didn't fire for this student. */
function MissedRules({
  flaggedRules,
  missed,
  onChange,
}: {
  flaggedRules: Flag['rule'][]
  missed: Flag['rule'][]
  onChange: (missed: Flag['rule'][]) => void
}) {
  const options = (Object.keys(CALIBRATED) as Flag['rule'][]).filter((r) => !flaggedRules.includes(r))
  if (options.length === 0) return null
  return (
    <details className="mt-2 text-xs text-muted-foreground" open={missed.length > 0}>
      <summary className="cursor-pointer">Should a rule have flagged this student? ({missed.length} marked)</summary>
      <div className="mt-1 flex flex-wrap gap-3" data-testid="missed-rules">
        {options.map((r) => (
          <label key={r} className="inline-flex items-center gap-1">
            <input
              type="checkbox"
              checked={missed.includes(r)}
              onChange={(e) => onChange(e.target.checked ? [...missed, r] : missed.filter((x) => x !== r))}
              data-testid={`missed-${r}`}
            />
            {RULE_SHORT[r]}
          </label>
        ))}
      </div>
    </details>
  )
}
