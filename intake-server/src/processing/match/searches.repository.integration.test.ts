import { assert, describe, test, type TestContext } from 'vitest'
import type { MatchIdentityDto } from '@invimport/contracts'
import { testCleanup } from '@invimport/test-kit'
import { testId } from '@invimport/contracts/testing'
import { sha256 } from '#/db/authority.ts'
import { transaction } from '#/db/database.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { processingFixture } from '#test/support/processing.ts'
import { upsertMatchSearching } from './match.repository.ts'
import {
  baseReplacedSince,
  insertSearch,
  selectPendingRequests,
  selectSearchedAmendments,
  searchedForExamine,
  updateRequestDeferred,
  updateSearchSettled,
} from './searches.repository.ts'

useSystemClock()

const [FIRST, SECOND, THIRD] = [1, 2, 3].map((n) => testId('7', n)) as [string, string, string]
const examine: MatchIdentityDto = { kind: 'examine', proposal_id: testId('b', 1) }

describe('searches.repository', () => {
  /** A batch with two lots, and a way to request each one's searches. */
  async function seeded(t: TestContext) {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const { batch, packetA, packetB } = await fixture.seedCapture()
    /** Commits a request as `requestSearch` does, for proposals this batch doesn't hold. */
    const search = (lotId: string, identity: MatchIdentityDto) =>
      transaction(fixture.api.pool, async (client) => {
        const rows = await upsertMatchSearching(
          client,
          lotId,
          batch.id,
          Buffer.from(JSON.stringify(identity)),
          '1',
          Buffer.alloc(32),
          1,
          'searching',
          ['research', 'images'],
        )
        const { generation } = rows.rows[0]
        const requestBytes = Buffer.from(JSON.stringify({ identity }))
        await insertSearch(client, {
          lotId,
          generation: BigInt(generation),
          batchId: batch.id,
          requestBytes,
          requestDigest: sha256(requestBytes),
          keysDigest: Buffer.alloc(32),
        })
        return { generation }
      })
    return { fixture, search, lot: packetA.id, other: packetB.id }
  }

  test('a lot searched once under Examine’s identity stays so, whatever it is searched under since', async (t) => {
    const { fixture, search, lot, other } = await seeded(t)
    const examined = (lotId: string) =>
      transaction(fixture.api.pool, (client) => searchedForExamine(client, lotId))
    await search(other, examine)
    await search(lot, { kind: 'operator', revision: '1' })
    assert.isFalse(await examined(lot))
    await search(lot, examine)
    await search(lot, { kind: 'operator', revision: '1' })
    assert.isTrue(await examined(lot))
  })

  test('a lot’s amendments are those searched on its current base, in the order merged', async (t) => {
    const { fixture, search, lot, other } = await seeded(t)
    const amendments = async () => {
      const found = await transaction(fixture.api.pool, (client) =>
        selectSearchedAmendments(client, [lot]),
      )
      return found.rows
    }
    await search(lot, { ...examine, amendments: [SECOND] })
    await search(lot, { ...examine, amendments: [SECOND, FIRST] })
    await search(lot, examine)
    await search(other, { ...examine, amendments: [THIRD] })
    assert.deepEqual(await amendments(), [
      { lot_id: lot, id: SECOND },
      { lot_id: lot, id: FIRST },
    ])

    await search(lot, { kind: 'operator', revision: '1' })
    assert.deepEqual(await amendments(), [])
    await search(lot, { kind: 'operator', revision: '1', amendments: [THIRD] })
    assert.deepEqual(await amendments(), [{ lot_id: lot, id: THIRD }])

    // A correction that lapsed and one made since can have the same revision.
    await search(lot, examine)
    assert.deepEqual(await amendments(), [])
    await search(lot, { kind: 'operator', revision: '1' })
    assert.deepEqual(await amendments(), [])
  })

  test('an identity has changed base since a search even when its revision is the same again', async (t) => {
    const { fixture, search, lot, other } = await seeded(t)
    const replaced = (generation: string) =>
      transaction(fixture.api.pool, (client) => baseReplacedSince(client, lot, generation))
    const correction: MatchIdentityDto = { kind: 'operator', revision: '1' }
    const { generation } = await search(lot, { ...correction, amendments: [FIRST] })
    await search(lot, { ...correction, notes: [SECOND] })
    await search(other, examine)
    assert.strictEqual(await replaced(generation), false)

    await search(lot, examine)
    assert.strictEqual(await replaced(generation), true)
    const again = await search(lot, correction)
    assert.strictEqual(await replaced(generation), true)
    assert.strictEqual(await replaced(again.generation), false)
  })

  test('a request is pending until it settles, unless it was put off', async (t) => {
    const { fixture, search, lot, other } = await seeded(t)
    const { pool } = fixture.api
    const pending = async () => {
      const { actorId, targetId, targetContextId } = fixture.config
      const found = await selectPendingRequests(pool, actorId, targetId, targetContextId, 10)
      return found.rows.map((row) => row.lot_id)
    }
    const { generation } = await search(lot, examine)
    const put = await search(other, examine)
    assert.deepEqual(await pending(), [lot, other])

    await updateRequestDeferred(pool, other, put.generation, 600, 2)
    assert.deepEqual(await pending(), [lot])
    await transaction(pool, (client) =>
      updateSearchSettled(client, 'discarded', null, null, lot, BigInt(generation), new Date()),
    )
    assert.deepEqual(await pending(), [])
  })
})
