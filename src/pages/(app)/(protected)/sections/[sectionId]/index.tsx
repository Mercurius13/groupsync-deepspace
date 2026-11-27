/**
 * One section. Members see its details; teachers and admins also see the
 * join code (with rotation) and the roster. Non-members are refused by the
 * section-get action and see a plain message.
 */

import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router-dom'
import { PeopleList, PersonName } from '@/components/PersonName'
import { Button, Input, Label, Textarea, useToast } from '@/components/ui'
import { callAction } from '@/lib/call-action'
import type { SectionSummary } from '@/actions/org'
import type { AssignmentSummary } from '@/actions/groups'

type Member = { userId: string; role: 'teacher' | 'student'; joinedAt: number }

export default function SectionPage() {
  const { sectionId = '' } = useParams()
  const [section, setSection] = useState<SectionSummary | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(() => {
    callAction<SectionSummary>('section-get', { sectionId })
      .then((s) => {
        setSection(s)
        setError(null)
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Could not load section'))
  }, [sectionId])

  useEffect(load, [load])

  return (
    <div className="min-h-full text-foreground">
      <div className="mx-auto max-w-2xl space-y-6 px-4 py-10 sm:px-6">
        <Link to="/sections" className="text-sm text-muted-foreground hover:underline">
          ← My sections
        </Link>
        {error ? (
          <p data-testid="section-error" role="alert" className="text-sm text-muted-foreground">
            {error === 'Not a member of this section' ? "You're not a member of this section." : error}
          </p>
        ) : null}
        {!section && !error ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
        {section ? <SectionDetails section={section} onChange={load} /> : null}
      </div>
    </div>
  )
}

function SectionDetails({ section, onChange }: { section: SectionSummary; onChange: () => void }) {
  const isStaff = section.role !== 'student'
  return (
    <>
      <header>
        <p className="text-sm text-muted-foreground">
          {section.department ? `${section.department.name} · ` : ''}
          {section.course?.code}
        </p>
        <h1 className="text-2xl font-semibold tracking-tight" data-testid="section-title">
          {section.course?.title ?? 'Course'} — {section.term} {section.name}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Your role:{' '}
          <span data-testid="section-role" className="capitalize">
            {section.role}
          </span>
        </p>
        <p className="mt-1 text-sm text-muted-foreground">
          Teachers: <PeopleList userIds={section.teacherIds} />
        </p>
      </header>
      <Assignments sectionId={section.sectionId} isStaff={isStaff} />
      {isStaff ? <JoinCodePanel section={section} onChange={onChange} /> : null}
      {isStaff ? <Roster sectionId={section.sectionId} /> : null}
    </>
  )
}

function JoinCodePanel({ section, onChange }: { section: SectionSummary; onChange: () => void }) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const regenerate = async () => {
    if (!confirm('Replace the join code? The current code stops working.')) return
    setBusy(true)
    try {
      await callAction('section-regenerate-join-code', { sectionId: section.sectionId })
      onChange()
    } catch (err) {
      toast.error('Code not replaced', err instanceof Error ? err.message : undefined)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="rounded-lg border border-border bg-card p-5">
      <h2 className="text-sm font-semibold">Join code</h2>
      <p className="mt-2 font-mono text-2xl tracking-widest" data-testid="section-join-code">
        {section.joinCode}
      </p>
      <p className="mt-1 text-sm text-muted-foreground">
        Students enter it at <span className="font-mono">/join</span>.
      </p>
      <Button variant="secondary" size="sm" className="mt-3" onClick={() => void regenerate()} loading={busy}>
        Replace code
      </Button>
      <EmailInvites sectionId={section.sectionId} />
    </section>
  )
}

/** P10: email the join code to a pasted list. Addresses go in Bcc and are never stored. */
function EmailInvites({ sectionId }: { sectionId: string }) {
  const toast = useToast()
  const [emails, setEmails] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<string | null>(null)
  const [invites, setInvites] = useState<{ email: string; invitedAt: number; joined: boolean }[] | null>(null)
  const loadInvites = useCallback(() => {
    callAction<{ invites: { email: string; invitedAt: number; joined: boolean }[] }>('section-invites', { sectionId })
      .then((d) => setInvites(d.invites))
      .catch(() => setInvites(null))
  }, [sectionId])
  useEffect(loadInvites, [loadInvites])
  const send = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setResult(null)
    try {
      const r = await callAction<{ sent: number; invalid: string[]; remainingToday: number }>('section-email-invites', {
        sectionId,
        emails,
        origin: window.location.origin,
      })
      setEmails('')
      setResult(
        `Sent to ${r.sent} ${r.sent === 1 ? 'address' : 'addresses'}` +
          (r.invalid.length ? `; skipped ${r.invalid.length} that didn't look like email addresses` : '') +
          `. ${r.remainingToday} more can be sent today.`,
      )
      loadInvites()
    } catch (err) {
      toast.error('Invites not sent', err instanceof Error ? err.message : undefined)
    } finally {
      setBusy(false)
    }
  }
  return (
    <form
      onSubmit={(e) => void send(e)}
      className="mt-5 space-y-2 border-t border-border pt-4"
      data-testid="email-invites"
    >
      <Label htmlFor="invite-emails">Email the join code</Label>
      <Textarea
        id="invite-emails"
        rows={3}
        placeholder="Paste student email addresses, separated by commas or new lines"
        value={emails}
        onChange={(e) => setEmails(e.target.value)}
      />
      <p className="text-xs text-muted-foreground">
        One email with the code and a join link, sent by GroupSync with you in To and the students in Bcc, so they don’t
        see each other’s addresses. Replies come to you. Addresses are kept so you can see who has joined; only this
        section’s teachers and the admin see the list. Up to 50 per send.
      </p>
      <Button type="submit" size="sm" loading={busy} disabled={!emails.trim()}>
        Send invites
      </Button>
      {result ? (
        <p className="text-sm text-muted-foreground" data-testid="invite-result">
          {result}
        </p>
      ) : null}
      {invites?.length ? (
        <div className="pt-2" data-testid="invite-list">
          <p className="text-xs font-medium">
            Invited: {invites.filter((i) => i.joined).length} of {invites.length} joined
          </p>
          <ul className="mt-1 space-y-0.5 text-xs text-muted-foreground">
            {invites.map((i) => (
              <li key={i.email} data-testid="invite-row" data-joined={i.joined}>
                {i.email} · invited {new Date(i.invitedAt).toLocaleDateString()} ·{' '}
                {i.joined ? <span className="text-foreground">joined</span> : 'not joined yet'}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </form>
  )
}

function Assignments({ sectionId, isStaff }: { sectionId: string; isStaff: boolean }) {
  const toast = useToast()
  const [items, setItems] = useState<AssignmentSummary[] | null>(null)
  const [form, setForm] = useState({ title: '', prompt: '', dueAt: '' })
  const [busy, setBusy] = useState(false)

  const load = useCallback(() => {
    callAction<{ assignments: AssignmentSummary[] }>('assignment-list', { sectionId })
      .then((d) => setItems(d.assignments))
      .catch(() => setItems([]))
  }, [sectionId])
  useEffect(load, [load])

  const create = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      await callAction('assignment-create', { sectionId, ...form, dueAt: new Date(form.dueAt).getTime() })
      setForm({ title: '', prompt: '', dueAt: '' })
      load()
    } catch (err) {
      toast.error('Assignment not created', err instanceof Error ? err.message : undefined)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="rounded-lg border border-border bg-card p-5">
      <h2 className="text-sm font-semibold">Assignments</h2>
      {items?.length === 0 ? <p className="mt-2 text-sm text-muted-foreground">No assignments yet.</p> : null}
      <ul className="mt-2 space-y-2">
        {items?.map((a) => (
          <li key={a.assignmentId}>
            <Link
              to={`/sections/${sectionId}/assignments/${a.assignmentId}`}
              className="block rounded-md border border-border p-3 hover:bg-accent"
              data-testid="assignment-link"
            >
              <span className="font-medium">{a.title}</span>
              <span className="ml-2 text-sm text-muted-foreground">due {new Date(a.dueAt).toLocaleString()}</span>
            </Link>
          </li>
        ))}
      </ul>
      {isStaff ? (
        <form className="mt-4 grid gap-2" onSubmit={create}>
          <Label htmlFor="assignment-title">Assignment title</Label>
          <Input
            id="assignment-title"
            value={form.title}
            onChange={(e) => setForm({ ...form, title: e.target.value })}
            required
          />
          <Label htmlFor="assignment-prompt">Prompt</Label>
          <Textarea
            id="assignment-prompt"
            value={form.prompt}
            onChange={(e) => setForm({ ...form, prompt: e.target.value })}
          />
          <Label htmlFor="assignment-due">Due</Label>
          <Input
            id="assignment-due"
            type="datetime-local"
            value={form.dueAt}
            onChange={(e) => setForm({ ...form, dueAt: e.target.value })}
            required
          />
          <Button type="submit" size="sm" className="justify-self-start" loading={busy}>
            Create assignment
          </Button>
        </form>
      ) : null}
    </section>
  )
}

function AddStudent({ sectionId, onAdded }: { sectionId: string; onAdded: () => void }) {
  const toast = useToast()
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const add = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      await callAction('section-add-student', { sectionId, email })
      toast.success('Student added', email)
      setEmail('')
      onAdded()
    } catch (err) {
      toast.error('Student not added', err instanceof Error ? err.message : undefined)
    } finally {
      setBusy(false)
    }
  }
  return (
    <form className="mt-4 flex flex-col gap-2 sm:flex-row" onSubmit={add}>
      <Label htmlFor="add-student-email" className="sr-only">
        Student email
      </Label>
      <Input
        id="add-student-email"
        type="email"
        placeholder="student@school.edu"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        required
      />
      <Button type="submit" variant="secondary" loading={busy}>
        Add student
      </Button>
    </form>
  )
}

function Roster({ sectionId }: { sectionId: string }) {
  const [members, setMembers] = useState<Member[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [version, setVersion] = useState(0)
  const toast = useToast()
  const removeStudent = async (userId: string) => {
    if (!confirm('Remove this student from the section and from its groups? Submitted reports keep their snapshot.'))
      return
    try {
      await callAction('section-remove-student', { sectionId, userId })
      setVersion((v) => v + 1)
    } catch (err) {
      toast.error('Not removed', err instanceof Error ? err.message : undefined)
    }
  }

  useEffect(() => {
    let live = true
    callAction<{ members: Member[] }>('section-members', { sectionId })
      .then((data) => live && setMembers(data.members))
      .catch((err: unknown) => live && setError(err instanceof Error ? err.message : 'Could not load roster'))
    return () => {
      live = false
    }
  }, [sectionId, version])

  return (
    <section className="rounded-lg border border-border bg-card p-5">
      <h2 className="text-sm font-semibold">Members</h2>
      {error ? <p className="mt-2 text-sm text-destructive">{error}</p> : null}
      {members?.length === 0 ? <p className="mt-2 text-sm text-muted-foreground">No members yet.</p> : null}
      <ul className="mt-2 divide-y divide-border text-sm" data-testid="section-roster">
        {members?.map((m) => (
          <li key={m.userId} className="flex items-center justify-between gap-2 py-2" data-testid="roster-row">
            <PersonName userId={m.userId} />
            <span className="ml-auto capitalize text-muted-foreground">{m.role}</span>
            {m.role === 'student' ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void removeStudent(m.userId)}
                data-testid="roster-remove"
              >
                Remove
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      <AddStudent sectionId={sectionId} onAdded={() => setVersion((v) => v + 1)} />
    </section>
  )
}
