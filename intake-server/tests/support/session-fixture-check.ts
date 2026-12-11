import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import {
  fixtureShape,
  sameGroupOrder,
  sessionFixtureFile,
  stableFixture,
} from './session-fixtures.ts'

// Kept apart from the pure normaliser in `session-fixtures.ts`, so unit tests can import that one.

/** Writes the captured fixture, or checks the stored one still matches what the server produces. */
export async function checkSessionFixture(name: string, captured: unknown) {
  const stable = stableFixture(captured)
  sameGroupOrder(stable, name)
  if (process.env.UPDATE_SESSION_FIXTURES === '1') {
    await writeFile(sessionFixtureFile(name), `${JSON.stringify(stable, null, 2)}\n`)
    return
  }
  const stored: unknown = JSON.parse(await readFile(sessionFixtureFile(name), 'utf8'))
  sameGroupOrder(stored, name)
  assert.deepEqual(
    fixtureShape(stored),
    fixtureShape(stable),
    `${name}.json has drifted from what the server produces; regenerate it with UPDATE_SESSION_FIXTURES=1`,
  )
}
