import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fixtureShape, sameGroupOrder, sessionFixtureFile } from '#test/support/session-fixtures.ts'
import { describe } from 'node:test'

describe('session-fixtures', () => {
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

  test('the drift check fails a fixture whose views swap the two peers after the anchor', async () => {
    const fixture = await stored()
    const swapped = JSON.parse(JSON.stringify(fixture)) as unknown
    let views = 0
    // Every group lot list in the capture: the list's rows and the history's attempts.
    const visit = (value: unknown) => {
      if (Array.isArray(value)) {
        const lots = value as Lot[]
        if (
          lots.length === 3 &&
          lots.every(
            (lot) =>
              typeof lot === 'object' && lot !== null && 'job_id' in lot && 'membership' in lot,
          )
        ) {
          ;[lots[1], lots[2]] = [lots[2], lots[1]]
          views += 1
        }
        value.forEach(visit)
      } else if (value !== null && typeof value === 'object') {
        Object.values(value).forEach(visit)
      }
    }
    visit(swapped)
    assert.ok(views >= 2, `swapped ${views} views`)
    assert.doesNotThrow(() => sameGroupOrder(fixture, 'stored'))
    assert.throws(() => sameGroupOrder(swapped, 'swapped'), /another order/)
  })

  test('the drift check fails a fixture whose views and recorded group both swap the peers', async () => {
    const fixture = (await stored()) as unknown as {
      groups: { members: unknown[] }[]
    }
    const swapped = JSON.parse(JSON.stringify(fixture)) as typeof fixture
    const visit = (value: unknown) => {
      if (Array.isArray(value)) {
        const lots = value as Lot[]
        if (
          lots.length === 3 &&
          lots.every(
            (lot) =>
              typeof lot === 'object' && lot !== null && 'job_id' in lot && 'membership' in lot,
          )
        ) {
          ;[lots[1], lots[2]] = [lots[2], lots[1]]
        }
        value.forEach(visit)
      } else if (value !== null && typeof value === 'object') {
        Object.values(value).forEach(visit)
      }
    }
    visit(swapped)
    // The recorded group lists its members in the swapped order too.
    for (const group of swapped.groups) {
      if (group.members.length === 3) {
        ;[group.members[1], group.members[2]] = [group.members[2], group.members[1]]
      }
    }
    assert.throws(() => sameGroupOrder(swapped, 'swapped'), /another order/)
  })

  test('the drift check fails a fixture whose peers are swapped and given join times to match', async () => {
    const original = await stored()
    const fixture = JSON.parse(JSON.stringify(original)) as unknown as {
      groups: { anchor: string; members: { job_id: string; joined_at: string }[] }[]
    }
    // Swap the two peers after the anchor in every view of the group.
    let first = ''
    const visit = (value: unknown) => {
      if (Array.isArray(value)) {
        const lots = value as Lot[]
        if (
          lots.length === 3 &&
          lots.every(
            (lot) =>
              typeof lot === 'object' && lot !== null && 'job_id' in lot && 'membership' in lot,
          ) &&
          lots.some(
            (lot) => lot.job_id === fixture.groups.find((g) => g.members.length === 3)?.anchor,
          )
        ) {
          ;[lots[1], lots[2]] = [lots[2], lots[1]]
          first = lots[1].job_id
        }
        value.forEach(visit)
      } else if (value !== null && typeof value === 'object') {
        Object.values(value).forEach(visit)
      }
    }
    visit(fixture)
    assert.ok(first, 'swapped a group')
    // Give the now-first peer an earlier join time, so the order rule alone accepts the swap.
    const group = fixture.groups.find((entry) =>
      entry.members.some((member) => member.job_id === first),
    )!
    const anchorTime = group.members.find((member) => member.job_id === group.anchor)!.joined_at
    group.members.find((member) => member.job_id === first)!.joined_at = new Date(
      Date.parse(anchorTime) - 1,
    ).toISOString()
    assert.doesNotThrow(() => sameGroupOrder(fixture, 'retimed'))
    // The peers joined in one claim, at one time: the comparison sees the tie broken and fails.
    assert.notDeepEqual(fixtureShape(fixture), fixtureShape(original))
  })
})
