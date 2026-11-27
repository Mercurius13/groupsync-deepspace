/**
 * Access to group documents (P2), shared by the Yjs socket route and the
 * attribution-log route. CLAUDE.md §2 "Access rules":
 *
 * - group members: write, always (also after submission);
 * - the section's teachers and the department admin (the app owner only): nothing before the group is
 *   submitted, view-only after; never write, even if they own the doc record
 *   or own the app;
 * - everyone else: nothing.
 *
 * Every lookup failure resolves to "no access".
 */

import { isDepartmentAdmin } from './department-admin.js'
import type { Env } from '../../worker.js'
import { parseIdList } from '../lib/id-list.js'

export interface DocumentRecordForAccess {
  ownerId?: string
  collaborators?: string
  editors?: string
  groupId?: string
}

interface GroupRow {
  sectionId?: string
  memberIds?: string
  submittedAt?: number | null
  finalizedAt?: number | null
}

interface SectionRow {
  teacherIds?: string
}

/** Reads one record as the app (RBAC off). Null when it can't be read for any reason. */
export async function getRecordAsApp<T>(env: Env, collection: string, recordId: string): Promise<T | null> {
  const stub = env.RECORD_ROOMS.get(env.RECORD_ROOMS.idFromName(`app:${env.DEEPSPACE_APP_ID}`))
  try {
    const res = await stub.fetch(
      new Request('https://internal/api/tools/execute', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-User-Id': env.OWNER_USER_ID,
          'X-App-Action': 'true',
        },
        body: JSON.stringify({ tool: 'records.get', params: { collection, recordId } }),
      }),
    )
    const json = (await res.json()) as { success?: boolean; data?: { record?: { data?: T } } }
    return json.success ? (json.data?.record?.data ?? null) : null
  } catch {
    return null
  }
}

export type GroupDocAccess =
  /** finalized: grades finalised, so even members are read-only. */
  { kind: 'member'; finalized: boolean } | { kind: 'staff'; submitted: boolean } | { kind: 'none' }

/** The caller's relation to a group document (doc.groupId must be set). */
export async function groupDocAccess(env: Env, doc: DocumentRecordForAccess, userId: string): Promise<GroupDocAccess> {
  if (!doc.groupId) return { kind: 'none' }
  const group = await getRecordAsApp<GroupRow>(env, 'groups', doc.groupId)
  if (!group?.sectionId) return { kind: 'none' }
  const finalized = typeof group.finalizedAt === 'number' && group.finalizedAt > 0
  if (parseIdList(group.memberIds).includes(userId)) return { kind: 'member', finalized }

  const submitted = typeof group.submittedAt === 'number' && group.submittedAt > 0
  const section = await getRecordAsApp<SectionRow>(env, 'sections', group.sectionId)
  if (section && parseIdList(section.teacherIds).includes(userId)) return { kind: 'staff', submitted }
  if (isDepartmentAdmin(env, userId)) return { kind: 'staff', submitted }
  return { kind: 'none' }
}
