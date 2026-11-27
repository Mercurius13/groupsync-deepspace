/**
 * Org model (P1): departments → courses → sections, and section membership.
 *
 * App role `admin` is the department admin. `teacher` / `student` are
 * section-level roles held in `section_members`, never app roles.
 *
 * What RBAC expresses directly:
 * - departments, courses: every signed-in user reads; writes only through
 *   the owner-only department-create / course-create actions.
 * - sections: a section's teachers read it via `collaboratorsField:
 *   teacherIds` (so the join code reaches teachers, never students); admins
 *   read all. Nobody but an admin writes through RBAC — create, teacher
 *   assignment, and join-code rotation go through actions.
 * - section_members: each user reads only their own rows (`ownerField:
 *   userId`). Writes are actions-only for every role.
 *
 * What it can't: "a section's members read the section" and "a section's
 * teachers read its roster" both depend on rows in another collection, which
 * no permission level reaches, so those reads go through actions.
 */

import type { CollectionSchema } from 'deepspace/schema'

const closed = { create: false, update: false, delete: false } as const
// Org writes go through owner-only actions; the platform `admin` role reads only,
// so a stale or promoted platform admin can't change the org.
const adminAll = { read: true, create: false, update: false, delete: false } as const

export const departmentsSchema: CollectionSchema = {
  name: 'departments',
  columns: [
    { name: 'name', storage: 'text', interpretation: 'plain', required: true },
    { name: 'code', storage: 'text', interpretation: 'plain', required: true },
  ],
  uniqueOn: ['code'],
  permissions: {
    viewer: { read: true, ...closed },
    member: { read: true, ...closed },
    admin: adminAll,
  },
}

export const coursesSchema: CollectionSchema = {
  name: 'courses',
  columns: [
    { name: 'departmentId', storage: 'text', interpretation: 'plain', required: true },
    { name: 'code', storage: 'text', interpretation: 'plain', required: true },
    { name: 'title', storage: 'text', interpretation: 'plain', required: true },
  ],
  uniqueOn: ['departmentId', 'code'],
  permissions: {
    viewer: { read: true, ...closed },
    member: { read: true, ...closed },
    admin: adminAll,
  },
}

export const sectionsSchema: CollectionSchema = {
  name: 'sections',
  columns: [
    { name: 'courseId', storage: 'text', interpretation: 'plain', required: true },
    { name: 'term', storage: 'text', interpretation: 'plain', required: true },
    { name: 'name', storage: 'text', interpretation: 'plain', required: true },
    /** JSON array of user ids, same text format as documents.collaborators. */
    { name: 'teacherIds', storage: 'text', interpretation: 'plain' },
    { name: 'joinCode', storage: 'text', interpretation: 'plain', required: true },
  ],
  uniqueOn: ['joinCode'],
  collaboratorsField: 'teacherIds',
  permissions: {
    viewer: { read: 'collaborator', ...closed },
    member: { read: 'collaborator', ...closed },
    // All writes go through owner-only actions (join codes are minted server-side).
    admin: { read: true, create: false, update: false, delete: false },
  },
}

export const SECTION_ROLES = ['teacher', 'student'] as const
export type SectionRole = (typeof SECTION_ROLES)[number]

export const sectionMembersSchema: CollectionSchema = {
  name: 'section_members',
  columns: [
    { name: 'sectionId', storage: 'text', interpretation: 'plain', required: true },
    // Written only by actions, which set it to the member (not the writer),
    // so it is deliberately not userBound (see schema-lint rule 2).
    { name: 'userId', storage: 'text', interpretation: 'plain', required: true, immutable: true },
    {
      name: 'role',
      storage: 'text',
      interpretation: { kind: 'select', options: [...SECTION_ROLES] },
      required: true,
    },
    /** Epoch milliseconds. */
    { name: 'joinedAt', storage: 'number', interpretation: 'plain', required: true },
  ],
  uniqueOn: ['sectionId', 'userId'],
  ownerField: 'userId',
  permissions: {
    viewer: { read: 'own', ...closed },
    member: { read: 'own', ...closed },
    admin: { read: true, ...closed },
  },
}

/** Admins read through RBAC; everyone else through actions (role depends on other collections). */
const actionsOnly = {
  admin: { read: true, ...closed },
} as const

export const assignmentsSchema: CollectionSchema = {
  name: 'assignments',
  columns: [
    { name: 'sectionId', storage: 'text', interpretation: 'plain', required: true, immutable: true },
    { name: 'title', storage: 'text', interpretation: 'plain', required: true },
    { name: 'prompt', storage: 'text', interpretation: 'plain' },
    /** Epoch milliseconds. */
    { name: 'dueAt', storage: 'number', interpretation: 'plain', required: true },
    /** JSON (CLAUDE.md §4.3). */
    { name: 'weights', storage: 'text', interpretation: 'plain' },
    /** JSON (CLAUDE.md §4.4). */
    { name: 'flagConfig', storage: 'text', interpretation: 'plain' },
  ],
  permissions: actionsOnly,
}

export const groupsSchema: CollectionSchema = {
  name: 'groups',
  columns: [
    { name: 'assignmentId', storage: 'text', interpretation: 'plain', required: true, immutable: true },
    { name: 'sectionId', storage: 'text', interpretation: 'plain', required: true, immutable: true },
    { name: 'name', storage: 'text', interpretation: 'plain', required: true },
    /** JSON array of student user ids. */
    { name: 'memberIds', storage: 'text', interpretation: 'plain' },
    { name: 'documentId', storage: 'text', interpretation: 'plain' },
    /** Epoch milliseconds; unset until a member submits. One-way. */
    { name: 'submittedAt', storage: 'number', interpretation: 'plain' },
    { name: 'submittedBy', storage: 'text', interpretation: 'plain' },
    /** JSON id list: the members at the moment of submission. Reports, decisions and feedback use it. */
    { name: 'submittedMemberIds', storage: 'text', interpretation: 'plain' },
    /** JSON [{submittedAt, submittedBy, reopenedAt, reopenedBy}]: every earlier submission a teacher reopened. */
    { name: 'reopenHistory', storage: 'text', interpretation: 'plain' },
    /** Grades finalised: keystroke log deleted, document read-only for everyone, report frozen. Irreversible. */
    { name: 'finalizedAt', storage: 'number', interpretation: 'plain' },
    { name: 'finalizedBy', storage: 'text', interpretation: 'plain' },
  ],
  permissions: actionsOnly,
}

/**
 * Users the department admin has designated as teachers. Only they can be
 * assigned to a section as its teacher. Everyone signed in may read it (who
 * is a teacher isn't secret); writes go through the owner-only teacher-set
 * action — never RBAC, so a stale platform `admin` role can't write it.
 */
export const teachersSchema: CollectionSchema = {
  name: 'teachers',
  columns: [
    { name: 'userId', storage: 'text', interpretation: 'plain', required: true, immutable: true },
    /** Epoch milliseconds. */
    { name: 'designatedAt', storage: 'number', interpretation: 'plain', required: true },
  ],
  uniqueOn: ['userId'],
  permissions: {
    viewer: { read: true, ...closed },
    member: { read: true, ...closed },
    admin: { read: true, ...closed },
  },
}

/**
 * Cached contribution report per group (CLAUDE.md §4), one row per group with
 * recordId = groupId. Closed to every role: only the group-report action
 * (section teachers + department admin, submitted groups) reads it, and
 * students never do.
 */
export const contributionReportsSchema: CollectionSchema = {
  name: 'contribution_reports',
  columns: [
    { name: 'groupId', storage: 'text', interpretation: 'plain', required: true, immutable: true },
    { name: 'documentId', storage: 'text', interpretation: 'plain', required: true },
    /** Epoch milliseconds. */
    { name: 'generatedAt', storage: 'number', interpretation: 'plain', required: true },
    /** Last yjs_update_log id included. */
    { name: 'logCursor', storage: 'number', interpretation: 'plain', required: true },
    /** Everything else the report depends on (report-cache.ts). */
    { name: 'inputsKey', storage: 'text', interpretation: 'plain', required: true },
    /** JSON. */
    { name: 'perStudent', storage: 'text', interpretation: 'plain' },
    { name: 'flags', storage: 'text', interpretation: 'plain' },
    /** Each rule's measured value per student (for teacher feedback and calibration). */
    { name: 'measures', storage: 'text', interpretation: 'plain' },
    { name: 'integrity', storage: 'text', interpretation: 'plain' },
    { name: 'instructorEdits', storage: 'text', interpretation: 'plain' },
  ],
  permissions: {
    viewer: { read: false, ...closed },
    member: { read: false, ...closed },
    admin: { read: false, ...closed },
  },
}

/**
 * A teacher's decision on one student in one submitted group (CLAUDE.md §6).
 * Closed to every role: only the decision actions read or write it, and they
 * allow the section's teachers and the department admin only. Students never.
 */
export const teacherDecisionsSchema: CollectionSchema = {
  name: 'teacher_decisions',
  columns: [
    { name: 'groupId', storage: 'text', interpretation: 'plain', required: true, immutable: true },
    { name: 'studentId', storage: 'text', interpretation: 'plain', required: true, immutable: true },
    /** JSON array of the report's flag ids for this student when decided. */
    { name: 'flagIds', storage: 'text', interpretation: 'plain' },
    /** low_contribution_confirmed | not_a_concern | needs_discussion, or '' when cleared */
    { name: 'decision', storage: 'text', interpretation: 'plain' },
    /** JSON DecisionVersion[]: every earlier version, oldest first. */
    { name: 'history', storage: 'text', interpretation: 'plain' },
    { name: 'note', storage: 'text', interpretation: 'plain' },
    { name: 'decidedBy', storage: 'text', interpretation: 'plain', required: true },
    /** Epoch milliseconds. */
    { name: 'decidedAt', storage: 'number', interpretation: 'plain', required: true },
  ],
  permissions: {
    viewer: { read: false, ...closed },
    member: { read: false, ...closed },
    admin: { read: false, ...closed },
  },
}

/**
 * A teacher's feedback on the flags for one student in one submitted group:
 * which flags were useful or false alarms, and which rules should have fired
 * but didn't. Snapshots the student's measured values and the thresholds in
 * force, so calibration learns from what the teacher actually saw. Closed to
 * every role; only the feedback and calibration actions (staff) touch it.
 */
export const flagFeedbackSchema: CollectionSchema = {
  name: 'flag_feedback',
  columns: [
    { name: 'groupId', storage: 'text', interpretation: 'plain', required: true, immutable: true },
    { name: 'studentId', storage: 'text', interpretation: 'plain', required: true, immutable: true },
    { name: 'sectionId', storage: 'text', interpretation: 'plain', required: true },
    { name: 'assignmentId', storage: 'text', interpretation: 'plain', required: true },
    /** JSON {rule: 'useful' | 'false_alarm'} for flags that fired. */
    { name: 'verdicts', storage: 'text', interpretation: 'plain' },
    /** JSON array of rules that should have fired but didn't. */
    { name: 'missed', storage: 'text', interpretation: 'plain' },
    /** JSON {rule: measured} for this student at the time. */
    { name: 'measures', storage: 'text', interpretation: 'plain' },
    /** JSON FlagConfig in force at the time. */
    { name: 'flagConfig', storage: 'text', interpretation: 'plain' },
    { name: 'decidedBy', storage: 'text', interpretation: 'plain', required: true },
    /** Epoch milliseconds. */
    { name: 'decidedAt', storage: 'number', interpretation: 'plain', required: true },
  ],
  permissions: {
    viewer: { read: false, ...closed },
    member: { read: false, ...closed },
    admin: { read: false, ...closed },
  },
}

/**
 * One join-code email send (P10): how many addresses, by whom, when — for the
 * per-section daily limit. The addresses themselves are never stored, so they
 * can't leak to students or anyone else. Closed to every role.
 */
export const inviteSendsSchema: CollectionSchema = {
  name: 'invite_sends',
  columns: [
    { name: 'sectionId', storage: 'text', interpretation: 'plain', required: true, immutable: true },
    { name: 'count', storage: 'number', interpretation: 'plain', required: true, immutable: true },
    { name: 'sentBy', storage: 'text', interpretation: 'plain', required: true, immutable: true },
    /** Epoch milliseconds. */
    { name: 'sentAt', storage: 'number', interpretation: 'plain', required: true, immutable: true },
  ],
  permissions: {
    viewer: { read: false, ...closed },
    member: { read: false, ...closed },
    admin: { read: false, ...closed },
  },
}

/**
 * An address a teacher emailed the join code to (P10, Jason 2026-11-27: kept so
 * staff can see who hasn't joined yet). Closed to every role: only the staff-only
 * invite actions read it; students never see the list.
 */
export const sectionInvitesSchema: CollectionSchema = {
  name: 'section_invites',
  columns: [
    { name: 'sectionId', storage: 'text', interpretation: 'plain', required: true, immutable: true },
    { name: 'email', storage: 'text', interpretation: 'plain', required: true, immutable: true },
    { name: 'invitedBy', storage: 'text', interpretation: 'plain', required: true },
    /** Epoch milliseconds of the latest send to this address. */
    { name: 'invitedAt', storage: 'number', interpretation: 'plain', required: true },
  ],
  permissions: {
    viewer: { read: false, ...closed },
    member: { read: false, ...closed },
    admin: { read: false, ...closed },
  },
}

/** One wrong join code (well-formed, no such section), for the 5-per-10-minutes lockout. Closed. */
export const joinAttemptsSchema: CollectionSchema = {
  name: 'join_attempts',
  columns: [
    { name: 'userId', storage: 'text', interpretation: 'plain', required: true, immutable: true },
    /** Epoch milliseconds. */
    { name: 'at', storage: 'number', interpretation: 'plain', required: true, immutable: true },
  ],
  permissions: {
    viewer: { read: false, ...closed },
    member: { read: false, ...closed },
    admin: { read: false, ...closed },
  },
}

export const orgCollections: CollectionSchema[] = [
  departmentsSchema,
  coursesSchema,
  sectionsSchema,
  sectionMembersSchema,
  assignmentsSchema,
  groupsSchema,
  teachersSchema,
  contributionReportsSchema,
  teacherDecisionsSchema,
  flagFeedbackSchema,
  inviteSendsSchema,
  joinAttemptsSchema,
  sectionInvitesSchema,
]
