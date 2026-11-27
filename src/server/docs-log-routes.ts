/**
 * Read access to a document's attribution log (AppYjsRoom's yjs_update_log).
 *
 * Who may read it: see mayReadLog. The DO request is built here from validated values,
 * so no caller path, header, or query reaches the room.
 */

import type { Hono } from 'hono'
import type { AppContext } from '../../worker.js'
import { resolveAuth } from './http-routes.js'
import { getDocumentForAccess } from './realtime-routes.js'
import { groupDocAccess, type DocumentRecordForAccess } from './group-access.js'
import type { Env } from '../../worker.js'

async function mayReadLog(env: Env, doc: DocumentRecordForAccess, userId: string): Promise<boolean> {
  if (!doc.groupId) return false
  const access = await groupDocAccess(env, doc, userId)
  return access.kind === 'staff' && access.submitted
}

const UINT = /^\d+$/

export function registerDocsLogRoutes(app: Hono<AppContext>): void {
  app.get('/api/docs/:docId/log', async (c) => {
    const auth = await resolveAuth(c.req.raw, c.env)
    if (!auth) return c.json({ error: 'Unauthorized' }, 401)

    const docId = c.req.param('docId')
    const doc = await getDocumentForAccess(c.env, docId)
    // A missing document answers the same as someone else's: no existence oracle.
    if (!doc || !(await mayReadLog(c.env, doc, auth.userId))) return c.json({ error: 'Forbidden' }, 403)

    const after = c.req.query('after') ?? '0'
    const limit = c.req.query('limit') ?? ''
    if (!UINT.test(after) || (limit !== '' && !UINT.test(limit))) {
      return c.json({ error: 'after and limit must be non-negative integers' }, 400)
    }

    const roomUrl = new URL('https://yjs-room/log')
    roomUrl.searchParams.set('after', after)
    if (limit) roomUrl.searchParams.set('limit', limit)
    const stub = c.env.YJS_ROOMS.get(c.env.YJS_ROOMS.idFromName(docId))
    return stub.fetch(new Request(roomUrl, { method: 'GET' }))
  })
}
