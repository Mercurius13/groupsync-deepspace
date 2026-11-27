/**
 * Profile — the default page. Set your first and last name (what everyone
 * else sees instead of an id), see your email, roles and sections.
 */

import { useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { signOut, useMutations, useQuery, useUser } from 'deepspace'
import { Button, Input, Label, useToast } from '@/components/ui'
import { callAction } from '@/lib/call-action'
import { useMe } from '@/lib/use-me'
import type { SectionSummary } from '@/actions/org'

type Profile = { userId: string; firstName?: string; lastName?: string }

export default function ProfilePage() {
  const { user } = useUser()
  const toast = useToast()
  const me = useMe()
  const { records, status } = useQuery<Profile>('profiles', { where: { userId: user?.id ?? '' } })
  const mine = records.find((r) => r.data.userId === user?.id)
  const profiles = useMutations<Profile>('profiles')
  const [first, setFirst] = useState('')
  const [last, setLast] = useState('')
  const [busy, setBusy] = useState(false)
  const [sections, setSections] = useState<SectionSummary[] | null>(null)

  useEffect(() => {
    setFirst(mine?.data.firstName ?? '')
    setLast(mine?.data.lastName ?? '')
  }, [mine?.data.firstName, mine?.data.lastName])

  useEffect(() => {
    callAction<{ sections: SectionSummary[] }>('my-sections')
      .then((d) => setSections(d.sections))
      .catch(() => setSections([]))
  }, [])

  const save = async (e: FormEvent) => {
    e.preventDefault()
    if (!user) return
    setBusy(true)
    try {
      const data = { firstName: first.trim(), lastName: last.trim() }
      if (mine) await profiles.putConfirmed(mine.recordId, data)
      else await profiles.createConfirmed({ userId: user.id, ...data })
      toast.success('Name saved')
    } catch (err) {
      toast.error('Name not saved', err instanceof Error ? err.message : undefined)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="min-h-full text-foreground">
      <div className="mx-auto max-w-2xl space-y-6 px-4 py-10 sm:px-6">
        <h1 className="text-2xl font-semibold tracking-tight">Profile</h1>

        <section className="rounded-lg border border-border bg-card p-5">
          <h2 className="text-sm font-semibold">Your name</h2>
          <p className="mt-1 text-sm text-muted-foreground">This is how teachers and classmates see you.</p>
          <form className="mt-4 grid gap-3 sm:grid-cols-2" onSubmit={save}>
            <div className="space-y-1.5">
              <Label htmlFor="first-name">First name</Label>
              <Input id="first-name" value={first} maxLength={60} onChange={(e) => setFirst(e.target.value)} required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="last-name">Last name</Label>
              <Input id="last-name" value={last} maxLength={60} onChange={(e) => setLast(e.target.value)} required />
            </div>
            <Button
              type="submit"
              className="justify-self-start"
              disabled={!profiles.ready || status !== 'ready'}
              loading={busy}
            >
              Save name
            </Button>
          </form>
        </section>

        <section className="rounded-lg border border-border bg-card p-5 text-sm">
          <dl className="space-y-3">
            <div>
              <dt className="text-muted-foreground">Email</dt>
              <dd data-testid="profile-email">{user?.email ?? '—'}</dd>
            </div>
            {me.isDepartmentAdmin || me.isTeacher ? (
              <div>
                <dt className="text-muted-foreground">Role</dt>
                <dd data-testid="profile-role">{me.isDepartmentAdmin ? 'Department admin' : 'Teacher'}</dd>
              </div>
            ) : null}
            <div>
              <dt className="text-muted-foreground">Sections</dt>
              <dd>
                {sections === null ? 'Loading…' : null}
                {sections?.length === 0 ? (
                  <>
                    None yet. <Link to="/join" className="underline">Join a section</Link>
                  </>
                ) : null}
                <ul className="space-y-1">
                  {sections?.map((s) => (
                    <li key={s.sectionId}>
                      <Link to={`/sections/${s.sectionId}`} className="underline-offset-2 hover:underline">
                        {s.course ? `${s.course.code} ${s.course.title}` : 'Course'} — {s.term} {s.name}
                      </Link>{' '}
                      <span className="capitalize text-muted-foreground">({s.role})</span>
                    </li>
                  ))}
                </ul>
              </dd>
            </div>
          </dl>
          <Button variant="secondary" className="mt-6" onClick={() => signOut()}>
            Sign out
          </Button>
        </section>
      </div>
    </div>
  )
}
