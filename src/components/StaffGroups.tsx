/**
 * A teacher's (or the department admin's) view of one assignment's groups:
 * group names they chose, members by name, submission status, "View
 * document" once submitted, move a student to another group, and create a
 * new group from ungrouped students. Used on the assignment page and the
 * Groups tab.
 */

import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { Button, Input, Label, useToast } from '@/components/ui'
import { callAction } from '@/lib/call-action'
import type { GroupSummary } from '@/actions/groups'
import { PersonName, usePeople } from './PersonName'
import { GroupReport } from './GroupReport'
import { FINALIZE_PHRASE } from '@/actions/org-errors'

export interface AssignmentView {
  assignmentId: string
  sectionId: string
  title: string
  prompt: string
  dueAt: number
  role: 'admin' | 'teacher' | 'student'
  groups: GroupSummary[]
}

type Member = { userId: string; role: 'teacher' | 'student' }

const selectClass =
  'h-8 rounded-md border border-input bg-transparent px-2 text-xs shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'

export function StaffGroups({ view, onChange }: { view: AssignmentView; onChange: () => void }) {
  const toast = useToast()
  const { nameOf } = usePeople()
  const [students, setStudents] = useState<string[]>([])
  const [name, setName] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [openReports, setOpenReports] = useState<string[]>([])
  const toggleReport = (groupId: string) =>
    setOpenReports((open) => (open.includes(groupId) ? open.filter((id) => id !== groupId) : [...open, groupId]))

  useEffect(() => {
    callAction<{ members: Member[] }>('section-members', { sectionId: view.sectionId })
      .then((d) => setStudents(d.members.filter((m) => m.role === 'student').map((m) => m.userId)))
      .catch(() => setStudents([]))
  }, [view.sectionId])

  const grouped = useMemo(() => new Set(view.groups.flatMap((g) => g.memberIds)), [view.groups])
  const ungrouped = students.filter((id) => !grouped.has(id))

  const run = async (label: string, work: () => Promise<unknown>) => {
    try {
      await work()
      onChange()
    } catch (err) {
      toast.error(label, err instanceof Error ? err.message : undefined)
    }
  }

  const create = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    await run('Group not created', () =>
      callAction('group-create', { assignmentId: view.assignmentId, name, memberIds: picked }),
    )
    setName('')
    setPicked([])
    setBusy(false)
  }

  const moveTo = (groupId: string, userId: string) =>
    run('Student not moved', () => callAction('group-move-student', { groupId, userId }))

  const remove = (group: GroupSummary, userId: string) =>
    run('Student not removed', () =>
      callAction('group-set-members', {
        groupId: group.groupId,
        memberIds: group.memberIds.filter((id) => id !== userId),
      }),
    )

  return (
    <div className="space-y-4">
      {view.groups.length === 0 ? <p className="text-sm text-muted-foreground">No groups yet.</p> : null}
      <ul className="space-y-3">
        {view.groups.map((g) => (
          <li key={g.groupId} className="rounded-md border border-border p-3" data-testid="staff-group">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="font-medium" data-testid="group-name">
                {g.name}
              </span>
              <span className="text-sm text-muted-foreground" data-testid="group-status">
                {g.finalizedAt
                  ? `Grades finalised ${new Date(g.finalizedAt).toLocaleString()}`
                  : g.submittedAt
                    ? `Submitted ${new Date(g.submittedAt).toLocaleString()}`
                    : 'Not submitted'}
                {g.reopenHistory.length ? ` · reopened ${g.reopenHistory.length}×` : ''}
              </span>
            </div>
            {g.submittedAt && g.submittedMemberIds && g.submittedMemberIds.join() !== g.memberIds.join() ? (
              <p className="mt-1 text-xs text-muted-foreground">
                Scored as submitted by: {g.submittedMemberIds.map(nameOf).join(', ')} (membership changed since)
              </p>
            ) : null}
            <ul className="mt-2 space-y-1 text-sm">
              {g.memberIds.length === 0 ? <li className="text-muted-foreground">No students</li> : null}
              {g.memberIds.map((id) => (
                <li key={id} className="flex flex-wrap items-center gap-2" data-testid="group-member">
                  <PersonName userId={id} />
                  <select
                    aria-label={`Move ${nameOf(id)}`}
                    className={selectClass}
                    value=""
                    onChange={(e) => {
                      if (e.target.value === '__remove') void remove(g, id)
                      else if (e.target.value) void moveTo(e.target.value, id)
                    }}
                  >
                    <option value="">Move to…</option>
                    {view.groups
                      .filter((other) => other.groupId !== g.groupId)
                      .map((other) => (
                        <option key={other.groupId} value={other.groupId}>
                          {other.name}
                        </option>
                      ))}
                    <option value="__remove">Remove from group</option>
                  </select>
                </li>
              ))}
            </ul>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {g.submittedAt && g.documentId ? (
                <Link to={`/documents/${g.documentId}`}>
                  <Button size="sm" variant="secondary">
                    View document
                  </Button>
                </Link>
              ) : null}
              {g.submittedAt && g.documentId ? (
                <Link to={`/documents/${g.documentId}/replay`}>
                  <Button size="sm" variant="secondary">
                    Replay
                  </Button>
                </Link>
              ) : null}
              {g.submittedAt ? (
                <Button size="sm" variant="secondary" onClick={() => toggleReport(g.groupId)}>
                  {openReports.includes(g.groupId) ? 'Hide report' : 'View report'}
                </Button>
              ) : null}
              {ungrouped.length ? (
                <select
                  aria-label={`Add a student to ${g.name}`}
                  className={selectClass}
                  value=""
                  onChange={(e) => e.target.value && void moveTo(g.groupId, e.target.value)}
                >
                  <option value="">Add student…</option>
                  {ungrouped.map((id) => (
                    <option key={id} value={id}>
                      {nameOf(id)}
                    </option>
                  ))}
                </select>
              ) : null}
            </div>
            {g.submittedAt && !g.finalizedAt ? (
              <div className="mt-2 flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    if (
                      !confirm(`Reopen "${g.name}"? Its students can edit and resubmit; you lose access until they do.`)
                    )
                      return
                    void run('Not reopened', () => callAction('group-reopen', { groupId: g.groupId }))
                  }}
                  data-testid="group-reopen"
                >
                  Reopen (unsubmit)
                </Button>
                <Button
                  size="sm"
                  variant="destructive"
                  onClick={() => {
                    const typed = prompt(
                      `DANGER — cannot be undone.\n\nFinalising "${g.name}" saves its report for good, then DELETES its keystroke history: the replay and any recalculation become impossible, the document becomes read-only for everyone, and the group can no longer be reopened or changed.\n\nType ${FINALIZE_PHRASE} to confirm.`,
                    )
                    if (typed === null) return
                    void run('Not finalised', () =>
                      callAction('group-finalize', { groupId: g.groupId, confirm: typed }),
                    )
                  }}
                  data-testid="group-finalize"
                >
                  Finalise grades & delete keystrokes
                </Button>
              </div>
            ) : null}
            {openReports.includes(g.groupId) ? (
              <div className="mt-3 border-t border-border pt-3">
                <GroupReport groupId={g.groupId} documentId={g.documentId} />
              </div>
            ) : null}
          </li>
        ))}
      </ul>

      <form className="space-y-3 rounded-md border border-dashed border-border p-3" onSubmit={create}>
        <Label htmlFor={`group-name-${view.assignmentId}`}>New group name</Label>
        <Input
          id={`group-name-${view.assignmentId}`}
          placeholder="Group 1"
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
        />
        <fieldset className="space-y-1">
          <legend className="text-sm font-medium">Students without a group</legend>
          {ungrouped.length === 0 ? <p className="text-sm text-muted-foreground">Everyone is in a group.</p> : null}
          {ungrouped.map((id) => (
            <label key={id} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={picked.includes(id)}
                onChange={(e) => setPicked(e.target.checked ? [...picked, id] : picked.filter((p) => p !== id))}
              />
              {nameOf(id)}
            </label>
          ))}
        </fieldset>
        <Button type="submit" size="sm" loading={busy}>
          Create group
        </Button>
      </form>
    </div>
  )
}
