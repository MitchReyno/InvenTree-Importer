import { useSystemClock } from '#test/support/clocks.ts'
// The counts the synthetic lead states around a removed photo and its Undo.
import { assert, expect, test, describe } from 'vitest'
import {
  fetches,
  labelled,
  leadOn,
  photo,
  proposesFacts,
  readsBatch,
} from '#test/support/synthetic-lead-batch.ts'
import { saved, withCwd } from '#test/support/synthetic-lead-world.ts'

useSystemClock()

describe('synthetic-lead.estimates', () => {
  test('a count stopped by a removed fallback note is sent with its identity after Undo', async () => {
    await withCwd(async (cwd) => {
      const sealed = photo(2, 'Resistor 10k')
      const { batch, turn } = leadOn([labelled(1, 'Crystal 16 MHz'), sealed], cwd)
      await turn()

      batch.deliver(labelled(3, 'Crystal 16 MHz ×4'))
      batch.reviewBefore(proposesFacts, () => batch.removeEvidence(sealed.evidenceId))
      await turn()
      assert.deepEqual(batch.estimates(), [])
      assert.strictEqual((await saved(cwd)).pending.length, 1)
      const before = batch.published().length

      batch.restoreEvidence(sealed.evidenceId)
      await turn()

      const after = batch.published().slice(before)
      assert.deepEqual(
        after.filter((write) => write.includes('L1')),
        ['identity L1', 'estimate L1 4'],
      )
    })
  })

  test('a count made stale by removing its photo is sent again after Undo', async () => {
    await withCwd(async (cwd) => {
      const counted = photo(1, 'LED 0603 red ×5')
      const { batch, turn } = leadOn([counted, photo(2, 'LED 0603 red')], cwd)
      await turn()
      assert.deepEqual(batch.estimates(), ['5'])

      batch.removeEvidence(counted.evidenceId)
      await turn()
      assert.strictEqual((await saved(cwd)).pending.length, 1)
      const before = batch.published().length

      batch.restoreEvidence(counted.evidenceId)
      await turn()

      assert.deepEqual(batch.published().slice(before), ['identity L1', 'estimate L1 5'])
      assert.deepEqual((await saved(cwd)).pending, [])
    })
  })

  test('a count that fails after Undo restores its identity is retried alone', async () => {
    await withCwd(async (cwd) => {
      const counted = photo(1, 'LED 0603 red ×5')
      const { batch, turn } = leadOn([counted], cwd)
      await turn()
      batch.removeEvidence(counted.evidenceId)
      await turn()
      batch.restoreEvidence(counted.evidenceId)
      batch.failWhile(proposesFacts)
      await expect(turn()).rejects.toThrow(/synthetic_estimate_refused/)
      batch.failWhile(undefined)
      const before = batch.published().length

      await turn()

      assert.deepEqual(batch.published().slice(before), ['estimate L1 5'])
      assert.deepEqual((await saved(cwd)).pending, [])
    })
  })

  test('a count refused for a removal states the identity again, though Undo came first', async () => {
    await withCwd(async (cwd) => {
      const counted = photo(1, 'LED 0603 red ×5')
      const { batch, turn } = leadOn([counted], cwd)
      // Undo lands before the lead reads again, so the read shows the photo back.
      batch.reviewBefore(proposesFacts, () => {
        batch.removeEvidence(counted.evidenceId)
        batch.reviewBefore(readsBatch, () => batch.restoreEvidence(counted.evidenceId))
      })

      await turn()

      assert.deepEqual(batch.published(), ['identity L1', 'identity L1', 'estimate L1 5'])
      assert.deepEqual((await saved(cwd)).pending, [])
    })
  })

  test('a stand-in count that fails while the counted photo is removed is retried alone', async () => {
    await withCwd(async (cwd) => {
      const more = photo(5, 'LED 0603 red ×10')
      const { batch, turn } = leadOn([photo(4, 'LED 0603 red ×5'), more], cwd)
      await turn()
      assert.deepEqual(batch.estimates(), ['10'])

      batch.removeEvidence(more.evidenceId)
      batch.failWhile(proposesFacts)
      await expect(turn()).rejects.toThrow(/synthetic_estimate_refused/)
      batch.failWhile(undefined)
      const before = batch.published().length

      await turn()

      assert.deepEqual(batch.published().slice(before), ['estimate L1 5'])
    })
  })

  test('a lot whose counted reading Undo restores corrected sends no stand-in count on extension', async () => {
    await withCwd(async (cwd) => {
      const more = photo(5, 'LED 0603 red ×10')
      const { batch, turn } = leadOn([photo(4, 'LED 0603 red ×5'), more], cwd)
      await turn()
      batch.removeEvidence(more.evidenceId)
      await turn()
      assert.deepEqual(batch.estimates(), ['10', '5'])

      // Undo brings the counted photo back, but Review has corrected its reading.
      batch.restoreEvidence(more.evidenceId)
      batch.correct(more)
      await turn()
      const before = batch.published().length

      batch.deliver(labelled(9, 'LED 0603 red'))
      await turn()

      assert.ok(batch.published().length > before)
      assert.deepEqual(batch.estimates(), ['10', '5'])
    })
  })

  test('a count whose only reading is found removed does not fail on its fallback note', async () => {
    await withCwd(async (cwd) => {
      const sealed = photo(1, 'Resistor 10k')
      const counted = labelled(2, 'Crystal 16 MHz ×4')
      const { batch, turn } = leadOn([sealed, counted], cwd)
      batch.reviewBefore(proposesFacts, () => {
        batch.removeEvidence(counted.evidenceId)
        batch.failWhile(fetches(sealed))
      })

      await turn()

      assert.deepEqual(batch.published(), ['identity L1', 'identity L2'])
      assert.strictEqual((await saved(cwd)).pending.length, 1)
    })
  })

  test('a fallback note on a photo a reading check found removed is not fetched again', async () => {
    await withCwd(async (cwd) => {
      const sealed = photo(2, 'Crystal 16 MHz')
      const { batch, turn } = leadOn([labelled(1, 'Crystal 16 MHz'), sealed], cwd)
      await turn()
      const stated = batch.published()

      batch.removeEvidence(sealed.evidenceId)
      let fetched = 0
      batch.failWhile((name, args) => {
        fetched += fetches(sealed)(name, args) ? 1 : 0
        return false
      })
      await turn()

      assert.strictEqual(fetched, 1)
      assert.deepEqual(batch.published(), stated)
      assert.strictEqual((await saved(cwd)).pending.length, 1)
    })
  })

  test('a count whose note Review changed after Undo is not sent again', async () => {
    await withCwd(async (cwd) => {
      const more = photo(5, 'LED 0603 red ×10')
      const { batch, turn } = leadOn([photo(4, 'LED 0603 red ×5'), more], cwd)
      await turn()
      batch.removeEvidence(more.evidenceId)
      await turn()
      assert.deepEqual(batch.estimates(), ['10', '5'])

      // Undo brings the counted photo back, and Review edits its note before the lead runs.
      batch.restoreEvidence(more.evidenceId)
      batch.editNote(more, 'LED 0603 red')
      await turn()

      batch.deliver(labelled(9, 'LED 0603 red'))
      await turn()

      assert.deepEqual(batch.estimates(), ['10', '5', '5'])
    })
  })

  test('a count refused for a removal is not sent again over a later operator edit', async () => {
    await withCwd(async (cwd) => {
      const counted = photo(1, 'LED 0603 red ×5')
      const later = labelled(3, 'LED 0603 red ×10')
      const { batch, turn } = leadOn([counted, photo(2, 'LED 0603 red')], cwd)
      await turn()
      assert.deepEqual(batch.estimates(), ['5'])

      // Review removes the counted photo just before the new count, and corrects the later
      // reading before the lead reads again.
      batch.deliver(later)
      batch.reviewBefore(proposesFacts, () => {
        batch.removeEvidence(counted.evidenceId)
        batch.reviewBefore(readsBatch, () => batch.correct(later))
      })
      await turn()
      assert.deepEqual(batch.estimates(), ['5'])
      assert.strictEqual((await saved(cwd)).pending.length, 1)

      batch.restoreEvidence(counted.evidenceId)
      await turn()

      // The operator edited the newest count, so the lot's count is theirs.
      assert.deepEqual(batch.estimates(), ['5'])
      assert.deepEqual((await saved(cwd)).pending, [])
    })
  })
})
