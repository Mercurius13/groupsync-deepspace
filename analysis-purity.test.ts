/** CLAUDE.md §3: src/analysis stays pure — no DeepSpace (or any other) runtime imports. */
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

it('analysis modules import only yjs and each other', () => {
  const dir = fileURLToPath(new URL('./src/analysis/', import.meta.url))
  const modules = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
  expect(modules.length).toBeGreaterThan(0)
  for (const file of modules) {
    const imports = [...readFileSync(dir + file, 'utf8').matchAll(/from '([^']+)'/g)].map((m) => m[1]!)
    for (const spec of imports) expect(spec === 'yjs' || spec.startsWith('./'), `${file} imports ${spec}`).toBe(true)
  }
})
