/**
 * Admin setup — the department admin (the app owner) only.
 *
 * 1. Teachers: choose which signed-in users are teachers.
 * 2–4. Department → course → section.
 * 5. Assign designated teachers to sections.
 *
 * Every write is an owner-only action; the page reads departments, courses
 * and sections live through RBAC.
 */

import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { useQuery } from 'deepspace'
import { PeopleList } from '@/components/PersonName'
import { Button, Input, Label, useToast } from '@/components/ui'
import { callAction } from '@/lib/call-action'
import { parseIdList } from '@/lib/id-list'
import { useMe } from '@/lib/use-me'
import type { TeacherCandidate } from '@/actions/org'

type Department = { name: string; code: string }
type Course = { departmentId: string; code: string; title: string }
type Section = { courseId: string; term: string; name: string; teacherIds?: string; joinCode: string }

const selectClass =
  'flex h-10 w-full rounded-md border border-input bg-transparent px-3 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50'

export default function AdminPage() {
  const me = useMe()
  if (!me.loaded)
    return (
      <Shell>
        <p className="text-sm text-muted-foreground">Loading…</p>
      </Shell>
    )
  if (!me.isDepartmentAdmin) {
    return (
      <Shell>
        <p data-testid="admin-forbidden" className="text-sm text-muted-foreground">
          Only the department admin can use this page.
        </p>
      </Shell>
    )
  }
  return (
    <Shell>
      <AdminSetup />
    </Shell>
  )
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-full text-foreground">
      <div className="mx-auto max-w-3xl space-y-8 px-4 py-10 sm:px-6">
        <h1 className="text-2xl font-semibold tracking-tight">Admin setup</h1>
        {children}
      </div>
    </div>
  )
}

function AdminSetup() {
  const toast = useToast()
  const { records: departments } = useQuery<Department>('departments', { orderBy: 'code' })
  const { records: courses } = useQuery<Course>('courses', { orderBy: 'code' })
  const { records: sections } = useQuery<Section>('sections')
  const [people, setPeople] = useState<TeacherCandidate[] | null>(null)

  const loadPeople = useCallback(() => {
    callAction<{ people: TeacherCandidate[] }>('teacher-list')
      .then((d) => setPeople(d.people))
      .catch(() => setPeople([]))
  }, [])
  useEffect(loadPeople, [loadPeople])
  const teachers = (people ?? []).filter((p) => p.isTeacher)

  const departmentById = useMemo(() => new Map(departments.map((d) => [d.recordId, d.data])), [departments])
  const courseLabel = (courseId: string) => {
    const course = courses.find((c) => c.recordId === courseId)?.data
    if (!course) return 'Unknown course'
    const dept = departmentById.get(course.departmentId)
    return `${dept ? `${dept.code} · ` : ''}${course.code} ${course.title}`
  }

  const [dept, setDept] = useState({ name: '', code: '' })
  const [course, setCourse] = useState({ departmentId: '', code: '', title: '' })
  const [section, setSection] = useState({ courseId: '', term: '', name: '' })
  const [busy, setBusy] = useState<string | null>(null)

  async function run(key: string, label: string, work: () => Promise<unknown>) {
    setBusy(key)
    try {
      await work()
      toast.success(label)
      return true
    } catch (err) {
      toast.error('Not saved', err instanceof Error ? err.message : undefined)
      return false
    } finally {
      setBusy(null)
    }
  }

  const addDepartment = async (e: FormEvent) => {
    e.preventDefault()
    if (await run('dept', 'Department created', () => callAction('department-create', dept))) {
      setDept({ name: '', code: '' })
    }
  }

  const addCourse = async (e: FormEvent) => {
    e.preventDefault()
    if (await run('course', 'Course created', () => callAction('course-create', course))) {
      setCourse({ departmentId: course.departmentId, code: '', title: '' })
    }
  }

  const addSection = async (e: FormEvent) => {
    e.preventDefault()
    if (await run('section', 'Section created', () => callAction('section-create', section))) {
      setSection({ courseId: section.courseId, term: section.term, name: '' })
    }
  }

  const deleteThing = async (kind: 'department' | 'course', id: string, label: string) => {
    if (
      prompt(`Delete ${kind} "${label}" and everything in it? This cannot be undone. Type DELETE to confirm.`) !==
      'DELETE'
    )
      return
    await run(`delete-${id}`, `${kind === 'department' ? 'Department' : 'Course'} deleted`, () =>
      callAction(`${kind}-delete`, kind === 'department' ? { departmentId: id } : { courseId: id }),
    )
  }

  const setTeacher = (p: TeacherCandidate, isTeacher: boolean) =>
    run(
      `teacher-${p.userId}`,
      isTeacher ? `${p.name} is now a teacher` : `${p.name} is no longer a teacher`,
      async () => {
        await callAction('teacher-set', { userId: p.userId, isTeacher })
        loadPeople()
      },
    )

  return (
    <>
      <Step title="1. Teachers">
        <p className="text-sm text-muted-foreground">
          Everyone who has signed in. Only people marked as teachers can be assigned to a section. Someone who still
          teaches a section can't be unmarked: replace them in step 5 first, because every section keeps a teacher.
        </p>
        {people === null ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
        {people?.length === 0 ? <p className="text-sm text-muted-foreground">Nobody else has signed in yet.</p> : null}
        <ul className="divide-y divide-border rounded-lg border border-border text-sm">
          {people?.map((p) => (
            <li
              key={p.userId}
              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
              data-testid="admin-person"
            >
              <span>
                <span className="font-medium">{p.name}</span>
                <span className="ml-2 text-muted-foreground">{p.email}</span>
              </span>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={p.isTeacher}
                  disabled={busy === `teacher-${p.userId}`}
                  onChange={(e) => void setTeacher(p, e.target.checked)}
                />
                Teacher
              </label>
            </li>
          ))}
        </ul>
      </Step>

      <Step title="2. Department">
        <form className="grid gap-3 sm:grid-cols-[1fr_8rem_auto]" onSubmit={addDepartment}>
          <Field id="dept-name" label="Department name">
            <Input
              id="dept-name"
              value={dept.name}
              onChange={(e) => setDept({ ...dept, name: e.target.value })}
              required
            />
          </Field>
          <Field id="dept-code" label="Department code">
            <Input
              id="dept-code"
              value={dept.code}
              onChange={(e) => setDept({ ...dept, code: e.target.value })}
              required
            />
          </Field>
          <Button type="submit" className="self-end" loading={busy === 'dept'}>
            Create department
          </Button>
        </form>
        <List empty="No departments yet." items={departments.map((d) => `${d.data.code} — ${d.data.name}`)} />
      </Step>

      <Step title="3. Course">
        <form className="grid gap-3 sm:grid-cols-2" onSubmit={addCourse}>
          <Field id="course-dept" label="Course department">
            <select
              id="course-dept"
              className={selectClass}
              value={course.departmentId}
              onChange={(e) => setCourse({ ...course, departmentId: e.target.value })}
              required
            >
              <option value="">Choose…</option>
              {departments.map((d) => (
                <option key={d.recordId} value={d.recordId}>
                  {d.data.code} — {d.data.name}
                </option>
              ))}
            </select>
          </Field>
          <Field id="course-code" label="Course code">
            <Input
              id="course-code"
              value={course.code}
              onChange={(e) => setCourse({ ...course, code: e.target.value })}
              required
            />
          </Field>
          <Field id="course-title" label="Course title">
            <Input
              id="course-title"
              value={course.title}
              onChange={(e) => setCourse({ ...course, title: e.target.value })}
              required
            />
          </Field>
          <Button type="submit" className="self-end" loading={busy === 'course'}>
            Create course
          </Button>
        </form>
        <List empty="No courses yet." items={courses.map((c) => courseLabel(c.recordId))} />
      </Step>

      <Step title="4. Section">
        <form className="grid gap-3 sm:grid-cols-2" onSubmit={addSection}>
          <Field id="section-course" label="Section course">
            <select
              id="section-course"
              className={selectClass}
              value={section.courseId}
              onChange={(e) => setSection({ ...section, courseId: e.target.value })}
              required
            >
              <option value="">Choose…</option>
              {courses.map((c) => (
                <option key={c.recordId} value={c.recordId}>
                  {courseLabel(c.recordId)}
                </option>
              ))}
            </select>
          </Field>
          <Field id="section-term" label="Term">
            <Input
              id="section-term"
              placeholder="Spring 2027"
              value={section.term}
              onChange={(e) => setSection({ ...section, term: e.target.value })}
              required
            />
          </Field>
          <Field id="section-name" label="Section name">
            <Input
              id="section-name"
              placeholder="Section 01"
              value={section.name}
              onChange={(e) => setSection({ ...section, name: e.target.value })}
              required
            />
          </Field>
          <Button type="submit" className="self-end" loading={busy === 'section'}>
            Create section
          </Button>
        </form>
      </Step>

      <Step title="5. Assign teachers">
        {teachers.length === 0 ? (
          <p className="text-sm text-muted-foreground">Mark someone as a teacher in step 1 first.</p>
        ) : null}
        {sections.length === 0 ? (
          <p className="text-sm text-muted-foreground">No sections yet.</p>
        ) : (
          <ul className="space-y-3">
            {sections.map((s) => (
              <SectionRow
                key={s.recordId}
                sectionId={s.recordId}
                section={s.data}
                courseLabel={courseLabel(s.data.courseId)}
                teachers={teachers}
              />
            ))}
          </ul>
        )}
      </Step>

      <Step title="6. Delete departments and courses">
        <p className="text-sm text-muted-foreground">
          Deleting removes everything underneath — courses, sections, assignments, groups, documents, keystroke
          histories, reports and decisions. It cannot be undone.
        </p>
        <ul className="space-y-1 text-sm">
          {departments.map((d) => (
            <li key={d.recordId} className="flex items-center gap-2">
              <span className="flex-1">
                {d.data.code} — {d.data.name}
              </span>
              <Button
                size="sm"
                variant="destructive"
                onClick={() => void deleteThing('department', d.recordId, `${d.data.code} — ${d.data.name}`)}
              >
                Delete department…
              </Button>
            </li>
          ))}
          {courses.map((c) => (
            <li key={c.recordId} className="flex items-center gap-2">
              <span className="flex-1">{courseLabel(c.recordId)}</span>
              <Button
                size="sm"
                variant="destructive"
                onClick={() => void deleteThing('course', c.recordId, courseLabel(c.recordId))}
              >
                Delete course…
              </Button>
            </li>
          ))}
        </ul>
      </Step>
    </>
  )
}

function SectionRow({
  sectionId,
  section,
  courseLabel,
  teachers,
}: {
  sectionId: string
  section: Section
  courseLabel: string
  teachers: TeacherCandidate[]
}) {
  const toast = useToast()
  const [choice, setChoice] = useState('')
  const [busy, setBusy] = useState(false)
  const teacherIds = parseIdList(section.teacherIds)
  const title = `${courseLabel} — ${section.term} ${section.name}`
  const available = teachers.filter((t) => !teacherIds.includes(t.userId))
  const [replaceOld, setReplaceOld] = useState('')
  const [replaceNew, setReplaceNew] = useState('')

  const replace = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      await callAction('section-replace-teacher', { sectionId, oldTeacherId: replaceOld, newTeacherId: replaceNew })
      toast.success('Teacher replaced')
      setReplaceOld('')
      setReplaceNew('')
    } catch (err) {
      toast.error('Teacher not replaced', err instanceof Error ? err.message : undefined)
    } finally {
      setBusy(false)
    }
  }

  const remove = async () => {
    if (
      prompt(
        `Delete "${title}"? Every assignment, group, document, keystroke history, report, decision and invite in it is deleted. This cannot be undone. Type DELETE to confirm.`,
      ) !== 'DELETE'
    )
      return
    setBusy(true)
    try {
      await callAction('section-delete', { sectionId })
      toast.success('Section deleted')
    } catch (err) {
      toast.error('Section not deleted', err instanceof Error ? err.message : undefined)
    } finally {
      setBusy(false)
    }
  }

  const assign = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      await callAction('section-assign-teacher', { sectionId, userId: choice })
      toast.success('Teacher assigned')
      setChoice('')
    } catch (err) {
      toast.error('Teacher not assigned', err instanceof Error ? err.message : undefined)
    } finally {
      setBusy(false)
    }
  }

  return (
    <li className="rounded-lg border border-border p-4" data-testid="admin-section">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="font-medium">{title}</span>
        <span className="font-mono text-sm" data-testid="admin-section-join-code">
          {section.joinCode}
        </span>
      </div>
      <p className="mt-1 text-sm text-muted-foreground">
        Teachers: <PeopleList userIds={teacherIds} />
      </p>
      {available.length ? (
        <form className="mt-3 flex flex-col gap-2 sm:flex-row" onSubmit={assign}>
          <Label htmlFor={`teacher-${sectionId}`} className="sr-only">
            Teacher for {title}
          </Label>
          <select
            id={`teacher-${sectionId}`}
            className={selectClass}
            value={choice}
            onChange={(e) => setChoice(e.target.value)}
            required
          >
            <option value="">Choose a teacher…</option>
            {available.map((t) => (
              <option key={t.userId} value={t.userId}>
                {t.name} ({t.email})
              </option>
            ))}
          </select>
          <Button type="submit" variant="secondary" loading={busy} disabled={!choice}>
            Assign teacher
          </Button>
        </form>
      ) : null}
      {teacherIds.length && available.length ? (
        <form className="mt-2 flex flex-col gap-2 sm:flex-row" onSubmit={replace} data-testid="replace-teacher">
          <select
            aria-label={`Teacher to replace in ${title}`}
            className={selectClass}
            value={replaceOld}
            onChange={(e) => setReplaceOld(e.target.value)}
            required
          >
            <option value="">Replace…</option>
            {teacherIds.map((id) => (
              <option key={id} value={id}>
                {teachers.find((t) => t.userId === id)?.name ?? 'Current teacher'}
              </option>
            ))}
          </select>
          <select
            aria-label={`New teacher for ${title}`}
            className={selectClass}
            value={replaceNew}
            onChange={(e) => setReplaceNew(e.target.value)}
            required
          >
            <option value="">…with</option>
            {available.map((t) => (
              <option key={t.userId} value={t.userId}>
                {t.name} ({t.email})
              </option>
            ))}
          </select>
          <Button type="submit" variant="secondary" loading={busy} disabled={!replaceOld || !replaceNew}>
            Replace teacher
          </Button>
        </form>
      ) : null}
      <Button size="sm" variant="destructive" className="mt-3" onClick={() => void remove()} disabled={busy}>
        Delete section…
      </Button>
    </li>
  )
}

function Step({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-4 rounded-lg border border-border bg-card p-5">
      <h2 className="text-lg font-semibold">{title}</h2>
      {children}
    </section>
  )
}

function Field({ id, label, children }: { id: string; label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
    </div>
  )
}

function List({ items, empty }: { items: string[]; empty: string }) {
  if (items.length === 0) return <p className="text-sm text-muted-foreground">{empty}</p>
  return (
    <ul className="list-inside list-disc text-sm text-muted-foreground">
      {items.map((item) => (
        <li key={item}>{item}</li>
      ))}
    </ul>
  )
}
