import { useSystemClock } from '#test/support/clocks.ts'
// The synthetic lead's counts, and what it states when the operator edits a reading or note.
import { assert, expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { syntheticLeadTurn } from './synthetic-lead.ts'
import {
  labelled,
  leadOn,
  photo,
  proposesFacts,
  proposesIdentity,
} from '#test/support/synthetic-lead-batch.ts'
import {
  EMPTY_BATCH,
  LOT_PAGE,
  deliveredNotice,
  leadInput,
  lotId,
  page,
  saved,
  scripted,
  viewing,
  withCwd,
} from '#test/support/synthetic-lead-world.ts'

useSystemClock()

describe('synthetic-lead.counts', () => {
  test('a count left unpublished is not published once the operator corrected its reading', async () => {
    await withCwd(async (cwd) => {
      const counted = photo(1, 'LED 0603 red ×5')
      const { batch, turn } = leadOn([counted], cwd)
      batch.failWhile(proposesFacts)
      await expect(turn()).rejects.toThrow(/synthetic_estimate_refused/)
      batch.failWhile(undefined)

      batch.correct(counted)
      await turn()

      assert.deepEqual(batch.published(), ['identity L1'])
      assert.deepEqual((await saved(cwd)).pending, [])
    })
  })

  test("a count read from an unannotated photo's label is published", async () => {
    await withCwd(async (cwd) => {
      const { batch, turn } = leadOn(
        [photo(1, 'LED 0603 red ×5'), labelled(2, 'Crystal 16 MHz ×3')],
        cwd,
      )

      await turn()

      assert.deepEqual(batch.published(), [
        'identity L1',
        'estimate L1 5',
        'identity L2',
        'estimate L2 3',
      ])
    })
  })

  test('a count is not published when its note is corrected after the identity', async () => {
    await withCwd(async (cwd) => {
      const counted = photo(1, 'LED 0603 red ×5')
      const { batch, turn } = leadOn([counted], cwd)
      batch.reviewBefore(proposesFacts, () => batch.editNote(counted, 'LED 0603 red ×9'))
      await expect(turn()).rejects.toThrow(/synthetic_estimate_refused/)

      await turn()

      assert.deepEqual(batch.published(), ['identity L1'])
      assert.deepEqual((await saved(cwd)).pending, [])
    })
  })

  test('a count is not published once the operator edits its reading after the identity', async () => {
    await withCwd(async (cwd) => {
      const counted = photo(1, 'LED 0603 red ×5')
      const { batch, turn } = leadOn([counted], cwd)
      batch.reviewBefore(proposesFacts, () => batch.correct(counted))
      await expect(turn()).rejects.toThrow(/synthetic_estimate_refused/)

      await turn()

      assert.deepEqual(batch.published(), ['identity L1'])
      assert.deepEqual((await saved(cwd)).pending, [])
    })
  })

  test('a lot whose older photos are removed one at a time still publishes its new count', async () => {
    await withCwd(async (cwd) => {
      const older = [1, 2, 3].map((n) => photo(n, 'LED 0603 red'))
      const { batch, turn } = leadOn([...older, photo(4, 'Resistor 10k')], cwd)
      await turn()
      const before = batch.published().length

      // Review removes another older photo just before each identity.
      const waiting = [...older]
      const removeNext = () => {
        batch.reviewBefore(proposesIdentity, () => {
          batch.removeEvidence(waiting.shift()!.evidenceId)
          if (waiting.length) {
            removeNext()
          }
        })
      }
      removeNext()
      batch.deliver(labelled(5, 'LED 0603 red ×5'))
      await turn()

      assert.deepEqual(waiting, [])
      assert.deepEqual(batch.published().slice(before), ['identity L1', 'estimate L1 5'])
    })
  })

  test('an identity extended by a newer count states that count, and keeps it after', async () => {
    await withCwd(async (cwd) => {
      const later = { evidenceId: randomUUID(), versionId: randomUUID() }
      const last = { evidenceId: randomUUID(), versionId: randomUUID() }
      const set = (version: string) =>
        page('5', [{ kind: 'lot', lot_id: lotId, observation_set_version: version }])
      const { call, proposals, facts } = scripted(
        [LOT_PAGE, LOT_PAGE, set('2'), set('2'), set('3')],
        [EMPTY_BATCH],
        [],
        {
          labels: {
            [later.versionId]: 'Photo 2: LED 0603 red ×7',
            [last.versionId]: 'Photo 3: LED 0603 red',
          },
        },
      )
      const counted = (index: number) => (facts[index].quantity as { value: string }).value
      await syntheticLeadTurn(call, leadInput(), cwd, [])
      assert.strictEqual(counted(0), '5')

      await syntheticLeadTurn(call, leadInput(), cwd, [deliveredNotice(later)])
      assert.strictEqual(counted(1), '7')

      // A photo with no count replaces the identity, and the facts keep the count last stated.
      await syntheticLeadTurn(call, leadInput(), cwd, [deliveredNotice(last)])

      assert.strictEqual(proposals.length, 3)
      assert.strictEqual(facts.length, 3)
      assert.strictEqual(counted(2), '7')
    })
  })

  test('a new reading counted zero keeps the count an identity last stated', async () => {
    await withCwd(async (cwd) => {
      const later = { evidenceId: randomUUID(), versionId: randomUUID() }
      const extended = page('5', [{ kind: 'lot', lot_id: lotId, observation_set_version: '2' }])
      const { call, proposals, facts } = scripted(
        [LOT_PAGE, LOT_PAGE, extended],
        [EMPTY_BATCH],
        [],
        { labels: { [later.versionId]: 'Photo 2: LED 0603 red ×0' } },
      )
      await syntheticLeadTurn(call, leadInput(), cwd, [])

      await syntheticLeadTurn(call, leadInput(), cwd, [deliveredNotice(later)])

      assert.strictEqual(proposals.length, 2)
      assert.strictEqual((facts[1].quantity as { value: string }).value, '5')
    })
  })

  test('an identity accepted by a turn that then stopped takes the newer count next', async () => {
    await withCwd(async (cwd) => {
      const later = { evidenceId: randomUUID(), versionId: randomUUID() }
      let version = '1'
      const {
        call: scripts,
        proposals,
        facts,
        server,
      } = scripted([], [EMPTY_BATCH], [], {
        labels: { [later.versionId]: 'Photo 2: LED 0603 red ×7' },
      })
      let stopped = false
      const call = viewing(
        async (tool, args) => {
          const reply = await scripts(tool, args)
          if (tool === 'propose' && !stopped) {
            stopped = true
            throw new Error('stopped')
          }
          return reply
        },
        server,
        () => page('5', [{ kind: 'lot', lot_id: lotId, observation_set_version: version }]),
      )
      // The turn stops once the identity is accepted, before its facts.
      await expect(syntheticLeadTurn(call, leadInput(), cwd, [])).rejects.toThrow(/stopped/)
      assert.strictEqual(proposals.length, 1)
      assert.strictEqual(facts.length, 0)

      version = '2'
      await syntheticLeadTurn(call, leadInput(), cwd, [deliveredNotice(later)])

      assert.strictEqual((facts.at(-1)!.quantity as { value: string }).value, '7')
    })
  })

  test('a count the contract refuses is not published', async () => {
    await withCwd(async (cwd) => {
      const { batch, turn } = leadOn([photo(1, 'Quartz 16 MHz ×0; Diode 1N4148 ×007')], cwd)

      await turn()

      assert.deepEqual(batch.published(), ['identity L1', 'identity L2'])
    })
  })

  test('a count left unpublished is not replaced by an older one once its reading is corrected', async () => {
    await withCwd(async (cwd) => {
      const later = labelled(9, 'LED 0603 red ×10')
      const { batch, turn } = leadOn([photo(4, 'LED 0603 red ×5')], cwd)
      await turn()
      assert.deepEqual(batch.estimates(), ['5'])

      batch.deliver(later)
      batch.failWhile(proposesFacts)
      await expect(turn()).rejects.toThrow(/synthetic_estimate_refused/)
      batch.failWhile(undefined)

      batch.correct(later)
      await turn()

      assert.deepEqual(batch.estimates(), ['5'])
    })
  })
})
