/**
 * Documents — every document you can reach, grouped by section
 * ("COURSE Title — Term Section"). A student sees their own group's doc per
 * assignment; a teacher (or the department admin) sees every group doc in
 * their sections, labelled with the group names they chose. Staff can open a
 * group doc only after the group submits. Documents are created with groups,
 * never here.
 */

import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Button } from '@/components/ui'
import { GroupReport } from '@/components/GroupReport'
import { callAction } from '@/lib/call-action'
import type { LibrarySection } from '@/actions/people'

export default function DocumentsPage() {
  const [sections, setSections] = useState<LibrarySection[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [openReport, setOpenReport] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    callAction<{ sections: LibrarySection[] }>('my-documents')
      .then((d) => live && setSections(d.sections))
      .catch((err: unknown) => live && setError(err instanceof Error ? err.message : 'Could not load documents'))
    return () => {
      live = false
    }
  }, [])

  return (
    <div className="min-h-full text-foreground">
      <div className="mx-auto max-w-5xl space-y-6 px-4 py-10 sm:px-6">
        <h1 className="text-2xl font-semibold tracking-tight">My documents</h1>
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        {sections === null && !error ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
        {sections?.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No documents yet. Your teacher creates a document for each group.
          </p>
        ) : null}
        {sections?.map((section) => (
          <section key={section.sectionId} className="space-y-2" data-testid="library-section">
            <h2 className="text-sm font-semibold">
              <Link to={`/sections/${section.sectionId}`} className="hover:underline">
                {section.label}
              </Link>
              <span className="ml-2 font-normal capitalize text-muted-foreground">{section.role}</span>
            </h2>
            {section.docs.length === 0 ? (
              <p className="text-sm text-muted-foreground">No group documents yet.</p>
            ) : (
              <ul className="divide-y divide-border rounded-lg border border-border">
                {section.docs.map((doc) => (
                  <li key={doc.documentId} data-testid="library-doc">
                    {section.role !== 'student' && doc.submitted ? (
                      // Teachers and the admin: everything about a submitted group in one row.
                      <div className="px-4 py-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="flex flex-wrap items-baseline justify-between gap-2">
                            <DocLabel doc={doc} />
                          </span>
                          <span className="flex flex-wrap gap-2">
                            <Link to={`/documents/${doc.documentId}`}>
                              <Button size="sm" variant="secondary">
                                View document
                              </Button>
                            </Link>
                            <Link to={`/documents/${doc.documentId}/replay`}>
                              <Button size="sm" variant="secondary">
                                Replay
                              </Button>
                            </Link>
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() => setOpenReport((g) => (g === doc.groupId ? null : doc.groupId))}
                            >
                              {openReport === doc.groupId ? 'Hide report' : 'View report'}
                            </Button>
                          </span>
                        </div>
                        {openReport === doc.groupId ? (
                          <div className="mt-3 border-t border-border pt-3">
                            <GroupReport groupId={doc.groupId} documentId={doc.documentId} />
                          </div>
                        ) : null}
                      </div>
                    ) : doc.canOpen ? (
                      <Link
                        to={`/documents/${doc.documentId}`}
                        className="flex flex-wrap items-baseline justify-between gap-2 px-4 py-3 hover:bg-accent"
                      >
                        <DocLabel doc={doc} />
                      </Link>
                    ) : (
                      <div className="flex flex-wrap items-baseline justify-between gap-2 px-4 py-3 text-muted-foreground">
                        <DocLabel doc={doc} />
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        ))}
      </div>
    </div>
  )
}

function DocLabel({ doc }: { doc: LibrarySection['docs'][number] }) {
  return (
    <>
      <span>
        <span className="font-medium">{doc.groupName}</span>
        <span className="ml-2 text-sm text-muted-foreground">{doc.assignmentTitle}</span>
      </span>
      <span className="text-sm text-muted-foreground">
        {doc.submitted ? 'Submitted' : doc.canOpen ? 'In progress' : 'Not submitted yet'}
      </span>
    </>
  )
}
