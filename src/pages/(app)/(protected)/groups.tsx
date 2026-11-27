/**
 * Groups tab — for teachers (and the department admin): every section they
 * run, each assignment's groups by the names they chose, and the students in
 * them, reorganisable in place. Students get a short note instead; actions
 * enforce access either way.
 */

import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { callAction } from '@/lib/call-action'
import { useIsStaff } from '@/lib/use-is-staff'
import type { LibrarySection } from '@/actions/people'
import type { AssignmentSummary } from '@/actions/groups'
import { StaffGroups, type AssignmentView } from '@/components/StaffGroups'

export default function GroupsPage() {
  const isStaff = useIsStaff()
  const [sections, setSections] = useState<LibrarySection[] | null>(null)

  useEffect(() => {
    callAction<{ sections: LibrarySection[] }>('my-documents')
      .then((d) => setSections(d.sections.filter((s) => s.role !== 'student')))
      .catch(() => setSections([]))
  }, [])

  return (
    <div className="min-h-full text-foreground">
      <div className="mx-auto max-w-3xl space-y-8 px-4 py-10 sm:px-6">
        <h1 className="text-2xl font-semibold tracking-tight">Groups</h1>
        {!isStaff && sections?.length === 0 ? (
          <p className="text-sm text-muted-foreground">Only teachers organise groups.</p>
        ) : null}
        {sections === null ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
        {isStaff && sections?.length === 0 ? (
          <p className="text-sm text-muted-foreground">You don't teach any sections yet.</p>
        ) : null}
        {sections?.map((s) => <SectionGroups key={s.sectionId} section={s} />)}
      </div>
    </div>
  )
}

function SectionGroups({ section }: { section: LibrarySection }) {
  const [assignments, setAssignments] = useState<AssignmentSummary[] | null>(null)
  useEffect(() => {
    callAction<{ assignments: AssignmentSummary[] }>('assignment-list', { sectionId: section.sectionId })
      .then((d) => setAssignments(d.assignments))
      .catch(() => setAssignments([]))
  }, [section.sectionId])

  return (
    <section className="space-y-3" data-testid="groups-section">
      <h2 className="text-lg font-semibold">
        <Link to={`/sections/${section.sectionId}`} className="hover:underline">
          {section.label}
        </Link>
      </h2>
      {assignments?.length === 0 ? (
        <p className="text-sm text-muted-foreground">No assignments yet — create one on the section page.</p>
      ) : null}
      {assignments?.map((a) => <AssignmentGroups key={a.assignmentId} assignmentId={a.assignmentId} />)}
    </section>
  )
}

function AssignmentGroups({ assignmentId }: { assignmentId: string }) {
  const [view, setView] = useState<AssignmentView | null>(null)
  const load = useCallback(() => {
    callAction<AssignmentView>('assignment-get', { assignmentId })
      .then(setView)
      .catch(() => setView(null))
  }, [assignmentId])
  useEffect(load, [load])
  if (!view) return null
  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <h3 className="mb-3 font-medium">
        <Link to={`/sections/${view.sectionId}/assignments/${view.assignmentId}`} className="hover:underline">
          {view.title}
        </Link>
        <span className="ml-2 text-sm font-normal text-muted-foreground">
          due {new Date(view.dueAt).toLocaleDateString()}
        </span>
      </h3>
      <StaffGroups view={view} onChange={load} />
    </div>
  )
}
