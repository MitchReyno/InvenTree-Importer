import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fixtureShape, sameGroupOrder, sessionFixtureFile } from './support/session-fixtures.ts'

type Lot = { job_id: string; lot_id: string }
type Held = {
  ids: { attempt: string; held: string }
  processing: { jobs: { id: string; subject_id: string }[] }
  history: { session: { attempts: { id: string; lots: Lot[] }[] } }
}

const stored = async () =>
  JSON.parse(await readFile(sessionFixtureFile('group-crash-limited-held'), 'utf8')) as Held

const historyLots = (captured: Held) =>
  captured.history.session.attempts.find((attempt) => attempt.id === captured.ids.attempt)!.lots

test('the drift check fails a fixture whose history lists the group in another order', async () => {
  const fixture = await stored()
  assert.doesNotThrow(() => sameGroupOrder(fixture, 'stored'))
  historyLots(fixture).reverse()
  assert.throws(() => sameGroupOrder(fixture, 'reversed'), /another order/)
  assert.notDeepEqual(fixtureShape(fixture), fixtureShape(await stored()))
})

test('the drift check fails a fixture whose held lot names an unrelated lot', async () => {
  const fixture = await stored()
  const heldLot = fixture.processing.jobs.find((job) => job.id === fixture.ids.held)!.subject_id
  const lot = historyLots(fixture).find((item) => item.lot_id === heldLot)!
  lot.lot_id = randomUUID()
  assert.notDeepEqual(fixtureShape(fixture), fixtureShape(await stored()))
})
