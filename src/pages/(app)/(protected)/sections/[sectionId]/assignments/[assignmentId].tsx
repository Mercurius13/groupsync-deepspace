/**
 * One assignment. Staff (teachers, admin) manage its groups; a student sees
 * only their own group, opens its document, and can submit it (one-way).
 */

import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { Button, useToast } from '@/components/ui'
import { callAction } from '@/lib/call-action'
import type { GroupSummary } from '@/actions/groups'
import { PeopleList } from '@/components/PersonName'
import { StaffGroups, type AssignmentView } from '@/components/StaffGroups'
import { ReportSettings } from '@/components/ReportSettings'

export default function AssignmentPage() {
  const { sectionId = '', assignmentId = '' } = useParams()
  const [view, setView] = useState<AssignmentView | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(() => {
    callAction<AssignmentView>('assignment-get', { assignmentId })
      .then((v) => {
        setView(v)
        setError(null)
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Could not load assignment'))
  }, [assignmentId])
  useEffect(load, [load])

  return (
    <div className="min-h-full text-foreground">
      <div className="mx-auto max-w-2xl space-y-6 px-4 py-10 sm:px-6">
        <Link to={`/sections/${sectionId}`} className="text-sm text-muted-foreground hover:underline">
          ← Section
        </Link>
        {error ? (
          <p role="alert" data-testid="assignment-error" className="text-sm text-muted-foreground">
            {error}
          </p>
        ) : null}
        {!view && !error ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
        {view ? (
          <>
            <header>
              <h1 className="text-2xl font-semibold tracking-tight" data-testid="assignment-title">
                {view.title}
              </h1>
              <p className="mt-1 text-sm text-muted-foreground">Due {new Date(view.dueAt).toLocaleString()}</p>
              {view.prompt ? <p className="mt-3 whitespace-pre-wrap text-sm">{view.prompt}</p> : null}
            </header>
            {view.role === 'student' ? (
              <StudentGroup group={view.groups[0] ?? null} onChange={load} />
            ) : (
              <>
                <section className="rounded-lg border border-border bg-card p-5">
                  <h2 className="mb-3 text-sm font-semibold">Groups</h2>
                  <StaffGroups view={view} onChange={load} />
                </section>
                <ReportSettings assignmentId={view.assignmentId} />
                <DeleteAssignment view={view} />
              </>
            )}
          </>
        ) : null}
      </div>
    </div>
  )
}

function DeleteAssignment({ view }: { view: AssignmentView }) {
  const toast = useToast()
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const remove = async () => {
    if (!confirm(`Delete "${view.title}", its groups and their documents? This can't be undone.`)) return
    setBusy(true)
    try {
      await callAction('assignment-delete', { assignmentId: view.assignmentId })
      navigate(`/sections/${view.sectionId}`)
    } catch (err) {
      toast.error('Not deleted', err instanceof Error ? err.message : undefined)
      setBusy(false)
    }
  }
  return (
    <Button variant="destructive" size="sm" onClick={() => void remove()} loading={busy}>
      Delete assignment
    </Button>
  )
}

function StudentGroup({ group, onChange }: { group: GroupSummary | null; onChange: () => void }) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  if (!group) {
    return <p className="text-sm text-muted-foreground">You haven't been put in a group for this assignment yet.</p>
  }
  const submit = async () => {
    if (!confirm('Submit your group’s work? Your teacher will be able to view it. You can keep editing.')) return
    setBusy(true)
    try {
      await callAction('group-submit', { groupId: group.groupId })
      onChange()
    } catch (err) {
      toast.error('Not submitted', err instanceof Error ? err.message : undefined)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="rounded-lg border border-border bg-card p-5" data-testid="student-group">
      <h2 className="font-semibold">{group.name}</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Members: <PeopleList userIds={group.memberIds} />
      </p>
      <p className="mt-1 text-sm" data-testid="group-status">
        {group.submittedAt ? `Submitted ${new Date(group.submittedAt).toLocaleString()}` : 'Not submitted'}
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        {group.documentId ? (
          <Link to={`/documents/${group.documentId}`}>
            <Button variant="secondary">Open document</Button>
          </Link>
        ) : null}
        {!group.submittedAt ? (
          <Button onClick={() => void submit()} loading={busy}>
            Submit
          </Button>
        ) : null}
      </div>
    </section>
  )
}
