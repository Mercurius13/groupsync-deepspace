/**
 * section-email-invites (P10): a section's teacher (or the admin) emails the
 * join code to a pasted list of addresses.
 *
 * - Sent with the DeepSpace email/send integration (tools.integration),
 *   billed to the app owner: no mail provider, keys or SMTP in the app.
 * - One request per batch: To = the sending teacher, every student in Bcc,
 *   so no recipient sees another's address. Reply-To = the teacher.
 * - Addresses are kept in section_invites (staff-only) to show who hasn't
 *   joined; invite_sends keeps counts for the per-section daily limit.
 *   Students can't call either action (TEACHERS_ONLY).
 */

import type { ActionHandler } from 'deepspace/worker'
import type { Env } from '../../worker'
import { inviteEmail, MAX_PER_SEND, parseEmailList, remainingToday, safeAppOrigin } from '../lib/invites'
import { INVITE_LIMIT, NO_VALID_EMAILS } from './org-errors'
import { fail, findMember, sectionAccess } from './org-shared'
import { findUserIdByEmail } from './user-lookup'
import { sectionLabel } from './people'
import { STAFF } from './groups'

export const sectionEmailInvites: ActionHandler<Env> = async ({ userId, params, tools, env }) => {
  const access = await sectionAccess(env, tools, userId, params.sectionId, STAFF)
  if (!access.ok) return fail(access.error)
  const origin = safeAppOrigin(params.origin)
  if (!origin) return fail('origin must be this app’s address')

  const { valid, invalid } = parseEmailList(params.emails)
  if (valid.length === 0) return fail(NO_VALID_EMAILS)
  if (valid.length > MAX_PER_SEND) return fail(`At most ${MAX_PER_SEND} addresses per send`)

  const now = Date.now()
  const sends = await tools.query<{ count: number; sentAt: number }>('invite_sends', {
    where: { sectionId: access.sectionId },
    limit: 500,
  })
  const left = remainingToday(sends.success ? sends.data.records.map((r) => r.data) : [], now)
  if (valid.length > left) return fail(`${INVITE_LIMIT} (${left} left today)`)

  const me = await tools.get<{ email?: string; name?: string }>('users', userId)
  const myEmail = me.success ? me.data.record.data.email : undefined
  if (!myEmail) return fail('Your account has no email address to send from')
  const profile = await tools.query<{ firstName?: string; lastName?: string }>('profiles', {
    where: { userId },
    limit: 1,
  })
  const p = profile.success ? profile.data.records[0]?.data : undefined
  const teacherName =
    [p?.firstName, p?.lastName].filter(Boolean).join(' ') || me.data?.record.data.name || 'Your teacher'

  const message = inviteEmail({
    sectionLabel: await sectionLabel(tools, access.section),
    teacherName,
    joinCode: access.section.joinCode,
    origin,
  })
  const sent = await tools.integration('email/send', {
    to: myEmail,
    bcc: valid,
    reply_to: myEmail,
    subject: message.subject,
    text: message.text,
    html: message.html,
  })
  if (!sent.success) return fail(`Email not sent: ${sent.error}`)

  await tools.create('invite_sends', { sectionId: access.sectionId, count: valid.length, sentBy: userId, sentAt: now })
  // Keep each address (staff-only) so the section page can show who hasn't joined yet.
  for (const email of valid) {
    const existing = await tools.query('section_invites', { where: { sectionId: access.sectionId, email }, limit: 1 })
    const row = existing.success ? existing.data.records[0] : undefined
    if (row) await tools.update('section_invites', row.recordId, { invitedBy: userId, invitedAt: now })
    else
      await tools.create('section_invites', { sectionId: access.sectionId, email, invitedBy: userId, invitedAt: now })
  }
  return { success: true, data: { sent: valid.length, invalid, remainingToday: left - valid.length } }
}

export interface InviteStatus {
  email: string
  invitedAt: number
  /** Joined this section (as anyone with that address). */
  joined: boolean
}

/** section-invites (staff): every invited address and whether it has joined. */
export const sectionInvites: ActionHandler<Env> = async ({ userId, params, tools, env }) => {
  const access = await sectionAccess(env, tools, userId, params.sectionId, STAFF)
  if (!access.ok) return fail(access.error)
  const res = await tools.query<{ email: string; invitedAt: number }>('section_invites', {
    where: { sectionId: access.sectionId },
    limit: 1000,
  })
  if (!res.success) return fail('Invite lookup failed')
  const invites: InviteStatus[] = []
  for (const r of res.data.records) {
    const user = await findUserIdByEmail(tools, r.data.email)
    let joined = false
    if (user.success && user.data.found) {
      const member = await findMember(tools, access.sectionId, user.data.userId)
      joined = member.success && !!member.data
    }
    invites.push({ email: r.data.email, invitedAt: r.data.invitedAt, joined })
  }
  invites.sort((a, b) => Number(a.joined) - Number(b.joined) || a.email.localeCompare(b.email))
  return { success: true, data: { invites } }
}

export const inviteActions: Record<string, ActionHandler<Env>> = {
  'section-email-invites': sectionEmailInvites,
  'section-invites': sectionInvites,
}
