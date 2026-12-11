import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'

/**
 * Frontend fixtures captured from this server's real reads. A PG test builds each state through the
 * runner and the real routes, then checks every captured read against the stored file; set
 * `UPDATE_SESSION_FIXTURES=1` to write the files instead (see the change's notes).
 */
const FIXTURES = new URL('../../../frontend/src/test/fixtures/sessions/', import.meta.url)

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g
const TIME = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g
const DIGEST = /\b[0-9a-f]{64}\b/g

/**
 * A captured read with its random parts made stable, keeping how they relate: each ID and digest
 * becomes the next stable one in order of appearance, and each time keeps its order.
 */
export function stableFixture(value: unknown): unknown {
  const text = JSON.stringify(value)
  const ids = new Map<string, string>()
  const digests = new Map<string, string>()
  const times = [...new Set(text.match(TIME) ?? [])].sort()
  const base = Date.parse('2026-12-01T09:00:00.000Z')
  return JSON.parse(
    text
      .replace(DIGEST, (digest) => {
        if (!digests.has(digest)) {
          digests.set(digest, (digests.size + 1).toString(16).padStart(64, '0'))
        }
        return digests.get(digest)!
      })
      .replace(UUID, (id) => {
        if (!ids.has(id)) {
          ids.set(id, `00000000-0000-4000-8000-${(ids.size + 1).toString(16).padStart(12, '0')}`)
        }
        return ids.get(id)!
      })
      .replace(TIME, (time) => new Date(base + times.indexOf(time) * 1000).toISOString()),
  )
}

/**
 * What a drift check compares: the read with every ID, digest and time replaced by a token and
 * every array sorted, since the order of IDs a run generates isn't stable.
 */
function shapeOf(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value
      .map(shapeOf)
      .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)))
  }
  if (typeof value === 'string') {
    return value.replace(DIGEST, 'DIGEST').replace(UUID, 'ID').replace(TIME, 'TIME')
  }
  if (value === null || typeof value !== 'object') {
    return value
  }
  return Object.fromEntries(
    Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, shapeOf(item)]),
  )
}

/** Writes the captured fixture, or checks the stored one still matches what the server produces. */
export async function checkSessionFixture(name: string, captured: unknown) {
  const file = new URL(`${name}.json`, FIXTURES)
  const stable = stableFixture(captured)
  if (process.env.UPDATE_SESSION_FIXTURES === '1') {
    await writeFile(file, `${JSON.stringify(stable, null, 2)}\n`)
    return
  }
  const stored: unknown = JSON.parse(await readFile(file, 'utf8'))
  assert.deepEqual(
    shapeOf(stored),
    shapeOf(stable),
    `${name}.json has drifted from what the server produces; regenerate it with UPDATE_SESSION_FIXTURES=1`,
  )
}
