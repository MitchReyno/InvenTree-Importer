import type { CaptureEditDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { BATCH } from '#test/support/fake-manual-run.ts'
import { OTHER_PHOTO, PHOTO, region } from '#test/support/fake-photo-batch.ts'
import { moveObservationsByOperator, requireEachPlaced } from './evidence-observations.service.ts'
import { FIRST, SECOND, readings, fakeLead } from '#test/support/fake-lead.ts'
import { chosenOn } from '#test/support/shown-regions.ts'

useSystemClock()

describe('evidence-observations.service', () => {
  describe('the operator', () => {
    test('correcting a reading marks its lot to look at again', async () => {
      const { edit, find, kept, lot, observe } = fakeLead()
      const id = observe(1, FIRST)

      await edit({
        kind: 'observation',
        observation_id: id,
        evidence_version_id: PHOTO,
        region: region(1),
        readings: { markings: ['1N4148'] },
      })

      assert.isTrue(find(id)!.operator_edited)
      assert.deepEqual(kept.corrections, [[id, '2', readings('M1'), { markings: ['1N4148'] }]])
      assert.deepInclude(lot(FIRST), { operator_edited: true, reexamine: true })
      assert.deepEqual(kept.reexamined, [[FIRST, 'observation_edited', id]])
    })

    test('may draw a region of their own into a lot', async () => {
      const { edit, find, lotOf, tables } = fakeLead()

      await edit({
        kind: 'observation',
        evidence_version_id: PHOTO,
        region: region(2),
        lot_id: FIRST,
      })

      const id = tables.capture_evidence_observation!.at(-1)!.id as string
      assert.deepInclude(find(id), { origin: 'operator', operator_edited: true })
      assert.strictEqual(lotOf(id), FIRST)
    })

    test('moves an observation between lots, or out of any', async () => {
      const { edit, lot, lotOf, observe } = fakeLead()
      const id = observe(1, FIRST)

      await edit({ kind: 'observation_move', observation_id: id, lot_id: SECOND })
      assert.strictEqual(lotOf(id), SECOND)
      assert.isTrue(lot(FIRST).operator_edited && lot(SECOND).operator_edited)

      await edit({ kind: 'observation_move', observation_id: id, lot_id: null })
      assert.isUndefined(lotOf(id))
      await expect(
        edit({ kind: 'observation_move', observation_id: testId('0', 9), lot_id: SECOND }),
      ).rejects.toMatchObject({ code: 'observation_not_found' })
      await expect(
        edit({ kind: 'observation_move', observation_id: id, lot_id: testId('c', 9) }),
      ).rejects.toMatchObject({ code: 'subject_not_found' })
    })

    test('takes a move to the lot an observation is in, or an end to no mark', async () => {
      const { edit, find, lotOf, observe } = fakeLead()
      const id = observe(1, FIRST)

      await edit({ kind: 'observation_same_item', observation_id: id, same_as: null })
      await edit({ kind: 'observation_move', observation_id: id, lot_id: FIRST })
      assert.strictEqual(lotOf(id), FIRST)
      assert.isNull(find(id)!.same_item_as)
    })

    test('accepts or dismisses a suggested move', async () => {
      const { edit, lot, lotOf, move, observe, suggestedFor } = fakeLead()
      const [taken, left] = [observe(1, FIRST), observe(2, FIRST)]
      lot(SECOND).operator_edited = true
      await move([
        [taken, SECOND],
        [left, SECOND],
      ])
      const decide = (observation_id: string, decision: 'accept' | 'dismiss') =>
        edit({ kind: 'observation_suggestion', observation_id, lot_id: SECOND, decision })

      await decide(taken, 'accept')
      await decide(left, 'dismiss')

      assert.deepEqual([lotOf(taken), lotOf(left)], [SECOND, FIRST])
      assert.lengthOf(suggestedFor(SECOND), 0)
      await expect(decide(left, 'accept')).rejects.toMatchObject({ code: 'suggestion_not_found' })
    })

    test('accepts or dismisses a suggested revision', async () => {
      for (const decision of ['accept', 'dismiss'] as const) {
        const { edit, find, kept, lot, lotOf, observe, record } = fakeLead()
        const id = observe(1, FIRST, { operator_edited: true })
        const suggestion = await record({ observation_id: id, visible_count: 3 })
        assert(suggestion.ok)

        await edit({ kind: 'observation_suggestion', observation_id: suggestion.id, decision })

        assert.isUndefined(find(suggestion.id))
        assert.deepInclude(
          find(id),
          decision === 'accept'
            ? { readings: readings('NEW'), region: region(5), visible_count: 3 }
            : { readings: readings('M1'), region: region(1), visible_count: 1 },
        )
        assert.strictEqual(lotOf(id), FIRST)
        assert.strictEqual(lot(FIRST).operator_edited, decision === 'accept')
        assert.lengthOf(kept.corrections, decision === 'accept' ? 1 : 0, decision)
      }
    })
  })

  describe('one item seen twice', () => {
    const mark = (observation_id: string, same_as: string | null) =>
      ({ kind: 'observation_same_item', observation_id, same_as }) as const

    test('is counted once, and a quantity taken from the counts follows', async () => {
      const { edit, lot, observe, tables } = fakeLead()
      const [bag, again] = [observe(1, FIRST), observe(2, FIRST)]
      Object.assign(lot(FIRST), { estimated_quantity: '2', quantity_basis: 'Counted.' })
      await edit({ kind: 'lot', id: FIRST, quantity: { mode: 'set', value: '2' } })

      const after = (await edit(mark(again, bag))) as { lots: { id: string; quantity: unknown }[] }

      assert.deepEqual(after.lots.find((found) => found.id === FIRST)!.quantity, {
        mode: 'set',
        value: '1',
      })
      assert.strictEqual(lot(FIRST).estimated_quantity, '1')
      assert.isTrue(lot(FIRST).reexamine)
      assert.lengthOf(tables.capture_revision!, 2)
    })

    test('stays one group under its first observation until it is cleared or moved', async () => {
      const { edit, find, observe } = fakeLead()
      const [one, two, three] = [observe(1, FIRST), observe(2, FIRST), observe(3, FIRST)]
      const marks = () => [one, two, three].map((id) => find(id)!.same_item_as)

      await edit(mark(three, two))
      await edit(mark(two, one))
      assert.deepEqual(marks(), [null, one, one])

      await edit(mark(three, null))
      assert.deepEqual(marks(), [null, one, null])

      await edit({ kind: 'observation_move', observation_id: two, lot_id: SECOND })
      assert.deepEqual(marks(), [null, null, null])
    })

    test('marked as it already is changes nothing', async () => {
      const { edit, find, kept, observe } = fakeLead()
      const [bag, again] = [observe(1, FIRST), observe(2, FIRST)]
      await edit(mark(bag, null))
      await edit(mark(again, bag))
      const [marked] = kept.reexamined

      await edit(mark(again, bag))
      await edit(mark(bag, again))

      assert.deepEqual(kept.reexamined, [marked])
      assert.deepEqual([find(bag)!.same_item_as, find(again)!.same_item_as], [null, bag])
    })

    test('gives no count to a lot the operator gave none', async () => {
      const { edit, observe, tables } = fakeLead()
      const [bag, again] = [observe(1, FIRST), observe(2, FIRST)]
      for (const lot of tables.capture_lot!) {
        Object.assign(lot, { origin: 'operator', agent_session_id: null })
      }
      await edit({ kind: 'lot', id: FIRST, quantity: { mode: 'inherit' } })

      const after = (await edit(mark(again, bag))) as { lots: { id: string; quantity: unknown }[] }

      const { quantity } = after.lots.find((found) => found.id === FIRST)!
      assert.deepEqual(quantity, { mode: 'inherit' })
    })

    test('leaves a quantity the operator chose for themselves', async () => {
      const { edit, observe } = fakeLead()
      const [bag, again] = [observe(1, FIRST), observe(2, FIRST)]

      const after = (await edit(mark(again, bag))) as { lots: { id: string; quantity: unknown }[] }

      const { quantity } = after.lots.find((found) => found.id === FIRST)!
      assert.deepEqual(quantity, { mode: 'set', value: '10' })
    })

    test('must be another observation of the same lot', async () => {
      const { edit, observe } = fakeLead()
      const [here, there] = [observe(1, FIRST), observe(2, SECOND)]

      for (const [same_as, code] of [
        [here, 'same_item_self'],
        [there, 'same_item_different_lots'],
        [testId('0', 9), 'observation_not_found'],
      ] as const) {
        await expect(edit(mark(here, same_as)), code).rejects.toMatchObject({ code })
      }
    })
  })

  describe('one item on a photo since deleted', () => {
    const mark = (observation_id: string, same_as: string | null) =>
      ({ kind: 'observation_same_item', observation_id, same_as }) as const
    const moveTo = (observation_id: string, lot_id: string | null) =>
      ({ kind: 'observation_move', observation_id, lot_id }) as const
    const shows = { evidence_version_id: OTHER_PHOTO }

    /** Regions marked as one item, the first of `hidden` or `shown` being the group's first. */
    async function group(first: 'hidden' | 'shown') {
      const lead = fakeLead()
      const [one, two, three] = [
        lead.observe(1, FIRST, first === 'shown' ? shows : {}),
        lead.observe(2, FIRST, first === 'shown' ? {} : shows),
        lead.observe(3, FIRST, shows),
      ]
      await lead.edit(mark(two, one))
      await lead.edit(mark(three, one))
      lead.removed.photo = true
      const placed = () =>
        [one, two, three].map((id) => [lead.lotOf(id) ?? null, lead.find(id)!.same_item_as])
      return { ...lead, one, two, three, placed }
    }

    test('goes with the region it is marked the same as, and keeps its mark', async () => {
      const { edit, one, placed } = await group('shown')

      await edit(moveTo(one, SECOND))
      assert.deepEqual(placed(), [
        [SECOND, null],
        [SECOND, one],
        [FIRST, null],
      ])

      await edit(moveTo(one, null))
      assert.deepEqual(placed(), [
        [null, null],
        [null, one],
        [FIRST, null],
      ])
    })

    test('stays when another region of the item moves', async () => {
      const { edit, one, placed, three } = await group('shown')

      await edit(moveTo(three, SECOND))
      assert.deepEqual(placed(), [
        [FIRST, null],
        [FIRST, one],
        [SECOND, null],
      ])
    })

    test('that was marked first goes with the oldest region that shows', async () => {
      const { edit, one, placed, two } = await group('hidden')

      await edit(moveTo(two, SECOND))
      assert.deepEqual(placed(), [
        [SECOND, null],
        [SECOND, one],
        [FIRST, null],
      ])
    })

    test('joins the item its group is marked the same as', async () => {
      const { edit, observe, placed, two } = await group('hidden')
      const other = observe(4, FIRST, shows)

      await edit(mark(two, other))
      assert.deepEqual(placed(), [
        [FIRST, other],
        [FIRST, other],
        [FIRST, other],
      ])
    })

    test('stays when another region of the item is marked the same as something else', async () => {
      const { edit, observe, one, placed, three } = await group('shown')
      const other = observe(4, FIRST, shows)

      await edit(mark(three, other))
      assert.deepEqual(placed(), [
        [FIRST, null],
        [FIRST, one],
        [FIRST, other],
      ])
    })

    test('goes to another lot of a split with the region it is marked the same as', async () => {
      const { client, one, placed } = await group('shown')

      await moveObservationsByOperator(client, BATCH, [one], FIRST, SECOND, '9')
      assert.deepEqual(placed(), [
        [SECOND, null],
        [SECOND, one],
        [FIRST, null],
      ])
    })

    test('counts towards how many regions a lot may hold', async () => {
      const { edit, observe, one } = await group('shown')
      for (let n = 10; n < 109; n += 1) {
        observe(n, SECOND, shows)
      }

      await expect(edit(moveTo(one, SECOND))).rejects.toMatchObject({ code: 'capture_capacity' })
    })
  })

  describe('a photo restored after the operator chose', () => {
    const shows = { evidence_version_id: OTHER_PHOTO }

    /** Two regions marked as one item and a third, chosen from while the second was hidden. */
    async function chosen(change: (ids: string[]) => Record<string, unknown>) {
      const lead = fakeLead()
      const ids = [
        lead.observe(1, FIRST, shows),
        lead.observe(2, FIRST),
        lead.observe(3, FIRST, shows),
      ]
      await lead.edit({ kind: 'observation_same_item', observation_id: ids[1], same_as: ids[0] })
      lead.removed.photo = true
      const sent = chosenOn(await lead.shown(), change(ids)) as CaptureEditDto['change']
      return { ...lead, ids, save: () => lead.send(sent) }
    }

    const CHOICES: [string, (ids: string[]) => Record<string, unknown>][] = [
      ['a move', ([one]) => ({ kind: 'observation_move', observation_id: one, lot_id: SECOND })],
      [
        'a mark on the region',
        ([one, , three]) => ({
          kind: 'observation_same_item',
          observation_id: one,
          same_as: three,
        }),
      ],
      [
        'a mark on the other region',
        ([one, , three]) => ({
          kind: 'observation_same_item',
          observation_id: three,
          same_as: one,
        }),
      ],
    ]

    for (const [what, change] of CHOICES) {
      test(`refuses ${what}, and changes nothing`, async () => {
        const { find, ids, lotOf, removed, save } = await chosen(change)
        removed.photo = false

        await expect(save()).rejects.toMatchObject({ code: 'region_changed', statusCode: 409 })
        assert.deepEqual(
          ids.map((id) => [lotOf(id), find(id)!.same_item_as]),
          [
            [FIRST, null],
            [FIRST, ids[0]],
            [FIRST, null],
          ],
        )
      })
    }

    test('takes a move of a region whose own item is as it was', async () => {
      const { ids, lotOf, removed, save } = await chosen(([, , three]) => ({
        kind: 'observation_move',
        observation_id: three,
        lot_id: SECOND,
      }))
      removed.photo = false

      await save()
      assert.strictEqual(lotOf(ids[2]!), SECOND)
    })

    test('refuses a split that gives the restored region no lot', async () => {
      const { client, ids, removed } = await chosen(([one]) => ({
        kind: 'observation_move',
        observation_id: one,
        lot_id: SECOND,
      }))
      const named = [ids[0]!, ids[2]!]
      await requireEachPlaced(client, BATCH, FIRST, named)
      // Named, and deleted since.
      await expect(requireEachPlaced(client, BATCH, FIRST, ids)).rejects.toMatchObject({
        code: 'region_changed',
      })
      removed.photo = false

      await expect(requireEachPlaced(client, BATCH, FIRST, named)).rejects.toMatchObject({
        code: 'region_changed',
      })
      await requireEachPlaced(client, BATCH, FIRST, ids)
      await requireEachPlaced(client, BATCH, FIRST, [])
    })
  })

  test('nothing moves into a lot that was split or merged', async () => {
    const { edit, observe, tables } = fakeLead()
    const id = observe(1, FIRST)
    tables.capture_lot_lineage!.push({
      batch_id: BATCH,
      predecessor_lot_id: SECOND,
      successor_lot_id: FIRST,
      action: 'merge',
      revision: '1',
    })
    tables.capture_lot_retirement!.push({ batch_id: BATCH, lot_id: SECOND, revision: '1' })

    await expect(
      edit({ kind: 'observation_move', observation_id: id, lot_id: SECOND }),
    ).rejects.toMatchObject({ code: 'lot_retired' })
  })

  test('a split carries only observations of the lot it splits', async () => {
    const { client, lotOf, observe } = fakeLead()
    const [here, there] = [observe(1, FIRST), observe(2, SECOND)]

    await moveObservationsByOperator(client, BATCH, [here], FIRST, SECOND, '2')
    assert.strictEqual(lotOf(here), SECOND)
    await expect(
      moveObservationsByOperator(client, BATCH, [there], FIRST, SECOND, '3'),
    ).rejects.toMatchObject({ code: 'observation_not_in_lot' })
  })
})
