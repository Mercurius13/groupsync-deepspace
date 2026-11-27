/**
 * Helpers for specs that drive the documents feature and read the
 * attribution log. Identity always comes from the signed-in browser session
 * (POST /api/auth/token, the call the SDK's getAuthToken makes); nothing here
 * mints or fakes a token.
 */
import type { APIResponse, Page } from '@playwright/test'
import { expect } from 'deepspace/testing'
import * as Y from 'yjs'

/** Yjs wire constants (deepspace MSG_SYNC / MSG_SYNC_UPDATE). */
const MSG_SYNC = 0
const MSG_SYNC_UPDATE = 2

export interface LogRowJson {
  id: number
  user_id: string
  /** base64 Yjs v1 update */
  update: string
  inserted_chars: number
  deleted_items: number
  pasted: number
  bytes: number
  created_at: number
}

/** Visit the app once so the account exists in the app-local users collection. */
export async function openApp(page: Page): Promise<void> {
  await page.goto('/home')
  await expect(page.getByTestId('app-navigation')).toBeVisible({ timeout: 15_000 })
}

export async function authToken(page: Page): Promise<string> {
  const token = await page.evaluate(async () => {
    const res = await fetch('/api/auth/token', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
    })
    if (!res.ok) return null
    const body = (await res.json()) as { token?: string }
    return body.token ?? null
  })
  expect(token, 'signed-in session should yield a JWT').toBeTruthy()
  return token!
}

/** The JWT subject, which the worker uses as the verified userId. */
export function userIdFromToken(token: string): string {
  const payload = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString()) as {
    sub?: string
  }
  expect(payload.sub).toBeTruthy()
  return payload.sub!
}

export function editorSurface(page: Page) {
  return page.locator('[data-testid="editor-content"] .ProseMirror')
}

/** Poll contenteditable passively (see guides/testing: canWrite-gated UI). */
export async function expectWritable(page: Page, writable: boolean) {
  await expect
    .poll(() => editorSurface(page).getAttribute('contenteditable'), {
      timeout: 30_000,
      intervals: [500],
    })
    .toBe(writable ? 'true' : 'false')
}

export async function typeAtEnd(page: Page, text: string) {
  await editorSurface(page).click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.type(text, { delay: 25 })
}

export function fetchLog(page: Page, docId: string, token?: string): Promise<APIResponse> {
  return page.request.get(`/api/docs/${docId}/log?limit=1000`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  })
}

export async function logRows(page: Page, docId: string, token: string): Promise<LogRowJson[]> {
  const res = await fetchLog(page, docId, token)
  expect(res.status()).toBe(200)
  return ((await res.json()) as { rows: LogRowJson[] }).rows
}

/** The string content a row's raw update inserted, in struct order. */
export function insertedText(row: LogRowJson): string {
  const update = new Uint8Array(Buffer.from(row.update, 'base64'))
  let text = ''
  for (const struct of Y.decodeUpdate(update).structs) {
    if (struct instanceof Y.Item && struct.content instanceof Y.ContentString) {
      text += struct.content.str
    }
  }
  return text
}


/** A sync-update frame that inserts a paragraph, as a raw client would send it. */
function syncUpdateFrame(text: string, catchUp = false): number[] {
  const doc = new Y.Doc()
  const p = new Y.XmlElement('paragraph')
  const t = new Y.XmlText()
  t.insert(0, text)
  p.insert(0, [t])
  doc.getXmlFragment('default').insert(0, [p])
  const update = Y.encodeStateAsUpdate(doc)
  // catchUp: send it the way a reconnecting client sends offline edits (sync step 2).
  return [MSG_SYNC, catchUp ? 1 : MSG_SYNC_UPDATE, ...varUint(update.length), ...update]
}

function varUint(n: number): number[] {
  const out: number[] = []
  while (n > 0x7f) {
    out.push((n & 0x7f) | 0x80)
    n >>>= 7
  }
  out.push(n)
  return out
}

/**
 * Open /ws/yjs/:docId with the user's token and, once the server's auth frame
 * arrives, push a raw Yjs update — bypassing any UI read-only gating.
 * Returns the server's canWrite, or 'rejected' if the socket never opened.
 */
export async function pushRawUpdate(
  page: Page,
  docId: string,
  token: string,
  text: string,
  opts: { catchUp?: boolean } = {},
): Promise<boolean | 'rejected'> {
  const frame = syncUpdateFrame(text, opts.catchUp)
  return page.evaluate(
    ({ docId, token, frame }) =>
      new Promise<boolean | 'rejected'>((resolve) => {
        const url = `${location.origin.replace(/^http/, 'ws')}/ws/yjs/${encodeURIComponent(docId)}?token=${encodeURIComponent(token)}`
        const ws = new WebSocket(url)
        ws.binaryType = 'arraybuffer'
        let opened = false
        const timer = setTimeout(() => {
          ws.close()
          resolve('rejected')
        }, 15_000)
        ws.onopen = () => {
          opened = true
        }
        ws.onmessage = (event) => {
          if (typeof event.data !== 'string') return
          const msg = JSON.parse(event.data) as { type?: string; canWrite?: boolean }
          if (msg.type !== 'auth') return
          ws.send(new Uint8Array(frame))
          // Give the room time to (not) apply it before closing.
          setTimeout(() => {
            clearTimeout(timer)
            ws.close()
            resolve(Boolean(msg.canWrite))
          }, 1_500)
        }
        ws.onclose = () => {
          if (!opened) {
            clearTimeout(timer)
            resolve('rejected')
          }
        }
      }),
    { docId, token, frame },
  )
}
