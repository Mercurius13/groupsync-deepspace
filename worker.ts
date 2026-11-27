/**
 * App Worker — explicit assembly for DeepSpace app routes and Durable Objects.
 *
 * Route implementations live under src/server. Keep their registration order
 * here: specific API and WebSocket handlers must precede the SPA fallback.
 */

import { Hono } from 'hono'
import { cors } from 'hono/cors'
import {
  armCronRoom,
  CanvasRoom,
  CronRoom,
  JobRoom,
  PresenceRoom,
  RecordRoom,
  resolveAppRole,
  workerErrorHandler,
  YjsRoom,
} from 'deepspace/worker'
import type { DOBindings, DOManifest, Job, JobContext, UserAttachment } from 'deepspace/worker'
import * as Y from 'yjs'
import { tasks as cronTasks, runTask as runCronTask } from './src/cron.js'
import { runJob } from './src/jobs.js'
import { schemas } from './src/schemas.js'
import { registerActionRoutes } from './src/server/action-routes.js'
import {
  registerAuthAndIntegrationRoutes,
  registerPlatformProxyRoutes,
  registerStaticRoutes,
  resolveAuth,
} from './src/server/http-routes.js'
import { registerRealtimeRoutes } from './src/server/realtime-routes.js'
import { registerDocsLogRoutes } from './src/server/docs-log-routes.js'
import { summarizeUpdate } from './src/analysis/update-summary.js'

// Dynamic deploy reads this manifest to create the app's DO bindings.
export const __DO_MANIFEST__ = [
  { binding: 'RECORD_ROOMS', className: 'AppRecordRoom', sqlite: true },
  { binding: 'YJS_ROOMS', className: 'AppYjsRoom', sqlite: true },
  { binding: 'CANVAS_ROOMS', className: 'AppCanvasRoom', sqlite: true },
  { binding: 'PRESENCE_ROOMS', className: 'AppPresenceRoom', sqlite: true },
  { binding: 'CRON_ROOMS', className: 'AppCronRoom', sqlite: true },
  { binding: 'JOB_ROOMS', className: 'AppJobRoom', sqlite: true },
] as const satisfies DOManifest

export class AppRecordRoom extends RecordRoom<Env> {
  constructor(state: DurableObjectState, env: Env) {
    super(state, env, schemas, { ownerUserId: env.OWNER_USER_ID })
  }
}

/** Docs whose update listener is attached; a rebuilt room gets a new Y.Doc. */
const loggedDocs = new WeakSet<Y.Doc>()

const LOG_PAGE_DEFAULT = 500
const LOG_PAGE_MAX = 1000

/**
 * The room's Y.Doc. YjsRoom declares `doc` and `getDoc()` private, so this
 * cast is coupled to the pinned SDK (deepspace@0.44.2, see CLAUDE.md §0):
 * getDoc() lazily loads the doc from SQLite and memoizes it on the instance.
 * Re-check it on every SDK upgrade. Keep this the only place that reaches in.
 */
function roomDoc(room: YjsRoom<Env>): Y.Doc {
  return (room as unknown as { getDoc(): Y.Doc }).getDoc()
}

/**
 * Yjs room that logs every client-applied update to `yjs_update_log` with the
 * verified user who sent it. The raw update is the source of truth; the
 * counts beside it are a cache (CLAUDE.md §3).
 *
 * YjsRoom applies a writer's update synchronously inside onBinaryMessage, so
 * the doc's 'update' event fires while `currentUserId` names the sender.
 * Viewer updates are dropped by the base class before apply, so they log
 * nothing. `user` is the attachment serialized at upgrade from the worker's
 * verified JWT, and it survives hibernation.
 */
export class AppYjsRoom extends YjsRoom<Env> {
  private currentUserId: string | null = null
  /** The message being applied is sync step 2: a (re)connecting client's catch-up, i.e. edits made offline. */
  private currentIsCatchUp = false
  private logTableReady = false

  protected override onBinaryMessage(ws: WebSocket, user: UserAttachment, data: ArrayBuffer): void {
    // Attach here, not in onConnect: after hibernation the room is rebuilt and
    // onConnect does not re-run for sockets that are already open.
    this.attachUpdateLog()
    this.currentUserId = user.userId
    const bytes = new Uint8Array(data)
    // y-protocols framing: [MSG_SYNC=0, MSG_SYNC_STEP2=1, …] is the catch-up a client sends when it
    // (re)connects, carrying everything it typed while offline; live edits are [0, MSG_SYNC_UPDATE=2, …].
    this.currentIsCatchUp = bytes[0] === 0 && bytes[1] === 1
    try {
      super.onBinaryMessage(ws, user, data)
    } finally {
      this.currentUserId = null
      this.currentIsCatchUp = false
    }
  }

  protected override async onRequest(request: Request): Promise<Response> {
    const url = new URL(request.url)
    // Internal only: the worker's group-finalize action calls this with POST. Public traffic reaches
    // this room solely as GET /ws/yjs/:docId (realtime-routes), so it can never get here.
    if (url.pathname === '/log/purge' && request.method === 'POST') {
      this.ensureLogTable()
      const before = this.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM yjs_update_log`).one().n
      this.sql.exec(`DELETE FROM yjs_update_log`)
      return Response.json({ deleted: before })
    }
    if (url.pathname !== '/log') return new Response('Not found', { status: 404 })
    if (request.method !== 'GET') return new Response('Method not allowed', { status: 405 })

    this.ensureLogTable()
    const after = nonNegativeInt(url.searchParams.get('after')) ?? 0
    const limit = Math.min(nonNegativeInt(url.searchParams.get('limit')) || LOG_PAGE_DEFAULT, LOG_PAGE_MAX)
    const rows = this.sql
      .exec<{
        id: number
        user_id: string
        update: ArrayBuffer
        inserted_chars: number
        deleted_items: number
        pasted: number
        imported: number
        offline: number
        bytes: number
        created_at: number
      }>(
        `SELECT id, user_id, "update", inserted_chars, deleted_items, pasted, imported, offline, bytes, created_at
         FROM yjs_update_log WHERE id > ? ORDER BY id LIMIT ?`,
        after,
        limit,
      )
      .toArray()
      .map((row) => ({ ...row, update: base64(new Uint8Array(row.update)) }))
    return Response.json({ rows, nextAfter: rows.at(-1)?.id ?? after })
  }

  private attachUpdateLog(): void {
    const doc = roomDoc(this)
    if (loggedDocs.has(doc)) return
    this.ensureLogTable()
    loggedDocs.add(doc)
    doc.on('update', (update: Uint8Array) => {
      const userId = this.currentUserId
      if (!userId) return
      const summary = summarizeUpdate(update)
      const { insertedChars, deletedItems, imported } = summary
      // An offline burst is one big update too, but it was typed, not pasted.
      const offline = this.currentIsCatchUp
      const pasted = summary.pasted && !offline
      this.sql.exec(
        `INSERT INTO yjs_update_log
           (user_id, "update", inserted_chars, deleted_items, pasted, imported, offline, bytes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        userId,
        update,
        insertedChars,
        deletedItems,
        pasted ? 1 : 0,
        imported ? 1 : 0,
        offline ? 1 : 0,
        update.byteLength,
        Date.now(),
      )
      // deepspace dev/test set ALLOW_DEBUG_ROUTES=true; deploys do not.
      if (this.env.ALLOW_DEBUG_ROUTES === 'true') {
        console.log('[attr]', {
          user_id: userId,
          inserted_chars: insertedChars,
          deleted_items: deletedItems,
          pasted: pasted ? 1 : 0,
          imported: imported ? 1 : 0,
          offline: offline ? 1 : 0,
        })
      }
    })
  }

  private ensureLogTable(): void {
    if (this.logTableReady) return
    // The first P0 build had no raw `update` column. Those rows cannot be
    // replayed, so a table without it is dropped and rebuilt (dev data only).
    const columns = this.sql.exec<{ name: string }>(`PRAGMA table_info(yjs_update_log)`).toArray()
    if (columns.length > 0 && !columns.some((c) => c.name === 'update')) {
      this.sql.exec(`DROP TABLE yjs_update_log`)
    }
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS yjs_update_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        "update" BLOB NOT NULL,
        inserted_chars INTEGER NOT NULL,
        deleted_items INTEGER NOT NULL,
        pasted INTEGER NOT NULL DEFAULT 0,
        imported INTEGER NOT NULL DEFAULT 0,
        offline INTEGER NOT NULL DEFAULT 0,
        bytes INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      )
    `)
    // P11 added `imported`; tables from before keep their rows and gain the column (0 = not an import).
    const after = this.sql.exec<{ name: string }>(`PRAGMA table_info(yjs_update_log)`).toArray()
    if (!after.some((c) => c.name === 'imported')) {
      this.sql.exec(`ALTER TABLE yjs_update_log ADD COLUMN imported INTEGER NOT NULL DEFAULT 0`)
    }
    // Offline-burst flag (2026-11-27); older rows default to 0.
    if (!after.some((c) => c.name === 'offline')) {
      this.sql.exec(`ALTER TABLE yjs_update_log ADD COLUMN offline INTEGER NOT NULL DEFAULT 0`)
    }
    this.sql.exec(`CREATE INDEX IF NOT EXISTS yjs_update_log_created_at ON yjs_update_log (created_at)`)
    this.logTableReady = true
  }
}

function nonNegativeInt(raw: string | null): number | null {
  if (raw === null || !/^\d+$/.test(raw)) return null
  return Number(raw)
}

function base64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(binary)
}
export class AppCanvasRoom extends CanvasRoom<Env> {}
export class AppPresenceRoom extends PresenceRoom<Env> {}

/** Runs the scheduled tasks defined in src/cron.ts. */
export class AppCronRoom extends CronRoom<Env> {
  constructor(state: DurableObjectState, env: Env) {
    super(state, env, { tasks: cronTasks })
  }

  protected async onTask(taskName: string): Promise<void> {
    await runCronTask(taskName, this.env)
  }
}

/** Runs durable background work defined in src/jobs.ts. */
export class AppJobRoom extends JobRoom<Env> {
  constructor(state: DurableObjectState, env: Env) {
    super(state, env, {
      authorizeWrite: async (user) => {
        if (user.userId.startsWith('anon-')) return false
        const role = await resolveAppRole(env, user.userId)
        return role === 'member' || role === 'admin'
      },
    })
  }

  protected async onJob(job: Job, context: JobContext): Promise<unknown> {
    return await runJob(job, context, this.env)
  }
}

export interface Env extends DOBindings<typeof __DO_MANIFEST__> {
  ASSETS: Fetcher
  /**
   * Platform service binding in production; deepspace dev supplies the URL
   * fallback. Standard app files use the platform's shared, app-scoped R2
   * bucket rather than a local binding.
   */
  PLATFORM_WORKER?: Fetcher
  PLATFORM_WORKER_URL?: string
  /**
   * HMAC app credential minted on first deploy. Proxy routes omit identity
   * headers when it is absent so upstream services fail closed.
   */
  APP_IDENTITY_TOKEN?: string
  /** API service binding in production with a deepspace-dev URL fallback. */
  API_WORKER?: Fetcher
  API_WORKER_URL?: string
  AUTH_JWT_PUBLIC_KEY: string
  AUTH_JWT_ISSUER: string
  AUTH_WORKER_URL: string
  /** Comma-separated exact Expo/native callback URIs (for example, myapp://auth/callback). */
  NATIVE_AUTH_REDIRECT_URIS?: string
  APP_NAME: string
  /** Immutable record-scope and platform identity. */
  DEEPSPACE_APP_ID: string
  OWNER_USER_ID: string
  /**
   * Long-lived owner JWT used for developer-billed server calls. User-billed
   * calls always forward the signed-in caller's JWT instead.
   */
  APP_OWNER_JWT: string
  /**
   * Enables /api/debug/* only when exactly "true". The route still requires
   * an authenticated app owner/admin. deepspace dev/test set it locally.
   */
  ALLOW_DEBUG_ROUTES?: string
}

export type AppContext = { Bindings: Env }

const app = new Hono<AppContext>()
app.use('/api/*', cors())
// A Durable Object exists only once something fetches it, and the CronRoom
// arms its alarm in that first fetch — so wake it from the request path, or a
// deployed schedule waits for a visitor. Once per isolate; no-op without tasks.
app.use('*', async (c, next) => {
  armCronRoom(c.executionCtx, c.env.CRON_ROOMS, `app:${c.env.DEEPSPACE_APP_ID}`, cronTasks)
  await next()
})

// Registration order is part of the worker contract. The wildcard auth route
// follows its special cases, AI precedes platform proxies, and static is last.
registerAuthAndIntegrationRoutes(app)
registerRealtimeRoutes(app)
registerDocsLogRoutes(app)
registerActionRoutes(app, resolveAuth)
// No AI agent routes: GroupSync uses no DeepSpace AI (Jason, 2026-11-27).
registerPlatformProxyRoutes(app)
registerStaticRoutes(app)

// Hono registers ONE error handler (last onError wins), and its default is
// `console.error(err)` — whose message Workers Logs drops, keeping only the
// stack frames. workerErrorHandler logs the string form instead (message
// first, frames and bounded cause chain, method + path for context), keeps a
// response-bearing error's (HTTPException — auth 401s, upload 413s) own
// answer, and returns a generic 500 for the rest.
app.onError(workerErrorHandler('error'))

export default app
