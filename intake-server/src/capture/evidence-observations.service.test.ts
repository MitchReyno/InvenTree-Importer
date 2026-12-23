import type { CaptureEditDto, ProposeLotArgsDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { LOTS } from '#test/support/fake-manual-batch.ts'
import { BATCH, PART } from '#test/support/fake-manual-run.ts'
import { fakePhotoBatch, LEAD, PHOTO, region } from '#test/support/fake-photo-batch.ts'
import { captureService } from './capture.service.ts'
import {
  leadBatchView,
  moveObservationsByOperator,
  proposeLot,
  recordLotEstimate,
  recordLotLabel,
  recordObservation,
  regroup,
  requireEvidenceRegion,
} from './evidence-observations.service.ts'

useSystemClock()

const [FIRST, SECOND] = LOTS as [string, string]
const readings = (marking: string) => ({ markings: [marking], confidence: 'high' as const })

/** A batch the lead session formed, with what it and the operator then do. */
function lead() {
  const photo = fakePhotoBatch()
  photo.byAgent()
  const { client, config, pool, tables, writer } = photo
  const revision = () => String(tables.capture_batch![0]!.revision)
  const service = captureService(pool, config)
  const edit = (change: CaptureEditDto['change']) =>
    service.edit(BATCH, `edit ${revision()}`, { expected_revision: revision(), change })
  const propose = (args: Partial<ProposeLotArgsDto> & { observation_ids: string[] }) =>
    proposeLot(client, writer, { base_revision: revision(), ...args })
  const move = (moves: [observation: string, lot: string][], base_revision = revision()) =>
    regroup(client, writer, {
      base_revision,
      moves: moves.map(([observation_id, to_lot_id]) => ({ observation_id, to_lot_id })),
    })
  const record = (change: object = {}) =>
    recordObservation(client, writer, {
      base_revision: revision(),
      evidence_version_id: PHOTO,
      region: region(5),
      readings: readings('NEW'),
      ...change,
    })
  return { ...photo, edit, move, propose, record, revision }
}

describe('evidence-observations.service', () => {
  describe('a region', () => {
    const check = (
      change: object = {},
      { version = PHOTO, page = 1 } = {},
      world = fakePhotoBatch(),
    ) =>
      requireEvidenceRegion(world.client, BATCH, version, page, {
        ...region(1),
        ...change,
      } as never)

    test('lies inside its page of a photo the batch has', async () => {
      await check()
      await check({ x: 90, y: 70 })
      for (const change of [{ x: 91 }, { y: 71 }, { source_width: 101 }, { source_height: 81 }]) {
        await expect(check(change), JSON.stringify(change)).rejects.toMatchObject({
          code: 'region_outside_source',
        })
      }
      await expect(check({}, { version: testId('d', 9) })).rejects.toMatchObject({
        code: 'evidence_version_not_found',
      })
      await expect(check({}, { page: 2 })).rejects.toMatchObject({
        code: 'evidence_page_not_ready',
      })
    })

    test('of lines names them in order', async () => {
      const { client } = fakePhotoBatch()
      const lines = (from_line: number, to_line: number) =>
        requireEvidenceRegion(client, BATCH, PHOTO, 1, { kind: 'lines', from_line, to_line })

      await lines(3, 3)
      await expect(lines(4, 3)).rejects.toMatchObject({ code: 'region_lines_out_of_order' })
    })

    test('is refused on a removed photo', async () => {
      const world = fakePhotoBatch()
      world.removed.photo = true

      await expect(check({}, {}, world)).rejects.toMatchObject({ code: 'media_evidence_removed' })
    })
  })

  describe('recording an observation', () => {
    test('adds one of the session’s own, in no lot', async () => {
      const { find, record, revision } = lead()

      const result = await record({ visible_count: 3 })

      assert(result.ok)
      assert.deepInclude(result, { revision: '2', suggested: false })
      assert.deepInclude(find(result.id), {
        origin: 'agent',
        agent_session_id: LEAD,
        visible_count: 3,
        status: 'active',
        revision: 2n,
      })
      assert.strictEqual(revision(), '2')
    })

    test('revises its own in place and keeps the earlier reading', async () => {
      const { find, kept, observe, record } = lead()
      const id = observe(1, FIRST)

      const result = await record({ observation_id: id })

      assert.deepInclude(result, { ok: true, id, suggested: false })
      assert.deepEqual(find(id)!.region, JSON.stringify(region(5)) as never)
      assert.deepEqual(kept.corrections, [[id, '2', readings('M1'), readings('NEW')]])
    })

    test('only suggests a revision of one the operator edited', async () => {
      const { find, observe, record } = lead()
      const id = observe(1, FIRST, { operator_edited: true })

      const result = await record({ observation_id: id })

      assert(result.ok && result.suggested)
      assert.notStrictEqual(result.id, id)
      assert.deepInclude(find(result.id), { status: 'suggested', supersedes_observation_id: id })
      assert.deepEqual(find(id)!.readings, readings('M1'))
    })

    test('is refused as stale, saying what changed, and writes nothing', async () => {
      const { observe, record, removed, revision, tables } = lead()
      const changed = observe(1, FIRST, { revision: '3', operator_edited: true })

      assert.deepEqual(await record({ observation_id: changed }), {
        ok: false,
        error: 'stale',
        revision: '1',
        conflicts: [
          {
            kind: 'observation',
            id: changed,
            reason: 'operator_edited',
            revision: '3',
            lot_id: FIRST,
            operator_edited: true,
          },
        ],
      })
      const missing = testId('0', 9)
      assert.deepInclude(await record({ observation_id: missing }), {
        conflicts: [{ kind: 'observation', id: missing, reason: 'missing', revision: null }],
      })
      assert.strictEqual(revision(), '1')
      assert.lengthOf(tables.capture_revision!, 0)
      assert.isFalse(removed.photo)
    })

    test('revises one only on the photo it was seen in', async () => {
      const { edit, observe, record } = lead()
      const id = observe(1, FIRST, { evidence_version_id: testId('d', 3) })
      const mismatch = { code: 'observation_version_mismatch' }

      await expect(record({ observation_id: id })).rejects.toMatchObject(mismatch)
      await expect(
        edit({
          kind: 'observation',
          observation_id: id,
          evidence_version_id: PHOTO,
          region: region(1),
        }),
      ).rejects.toMatchObject(mismatch)
    })

    test('stops at a thousand', async () => {
      const { observe, record } = lead()
      for (let n = 1; n <= 1000; n += 1) {
        observe(n)
      }

      await expect(record()).rejects.toMatchObject({ code: 'capture_capacity' })
    })
  })

  describe('proposing a lot', () => {
    test('forms one of its own, taking the observations it names', async () => {
      const { lot, lotOf, observe, propose, tables } = lead()
      const [loose, held] = [observe(1), observe(2, FIRST)]

      const result = await propose({
        label: 'Diodes',
        observation_ids: [loose, held],
        part: { label: 'Diode' },
        estimated_quantity: '2',
        quantity_basis: 'Counted.',
      })

      assert(result.ok)
      assert.deepInclude(result, { suggested: false, lotOutcome: 'formed' })
      assert.deepInclude(lot(result.id), {
        origin: 'agent',
        agent_session_id: LEAD,
        part_subject_id: result.partSubjectId,
        estimated_quantity: '2',
      })
      assert.deepEqual([lotOf(loose), lotOf(held)], [result.id, result.id])
      assert.strictEqual(String(lot(FIRST).observation_set_version), '1', 'it lost one')
      assert.isTrue(tables.capture_part!.some((row) => row.id === result.partSubjectId))
    })

    test('for a lot of its own extends it, or says nothing changed', async () => {
      const { lot, lotOf, observe, propose, tables } = lead()
      const [held, loose] = [observe(1, FIRST), observe(2)]
      lot(FIRST).reexamine = true

      assert.deepInclude(await propose({ lot_id: FIRST, observation_ids: [held] }), {
        lotOutcome: 'unchanged',
      })
      assert.isFalse(lot(FIRST).reexamine, 'it was looked at again')
      const extended = await propose({
        lot_id: FIRST,
        observation_ids: [held, loose],
        label: 'Reel',
        part: { part_subject_id: PART },
      })
      assert.deepInclude(extended, { lotOutcome: 'extended', suggested: false })
      assert.strictEqual(lotOf(loose), FIRST)
      assert.strictEqual(tables.capture_subject!.find((row) => row.id === FIRST)!.label, 'Reel')
    })

    test('for a lot the operator edited only suggests, once', async () => {
      const { lot, lotOf, observe, propose, suggestedFor } = lead()
      const [held, loose] = [observe(1, FIRST), observe(2)]
      lot(FIRST).operator_edited = true
      const again = () => propose({ lot_id: FIRST, label: 'Reel', observation_ids: [held, loose] })

      assert.deepInclude(await again(), { suggested: true, lotOutcome: 'suggested' })
      assert.deepEqual(suggestedFor(FIRST), [loose])
      assert.isUndefined(lotOf(loose))
      assert.deepInclude(await again(), { suggested: true, lotOutcome: 'unchanged' })
      assert.lengthOf(suggestedFor(FIRST), 1)
    })

    test('never takes what the operator placed', async () => {
      const { lot, lotOf, observe, propose, suggestedFor } = lead()
      const [edited, theirs] = [observe(1, FIRST, { operator_edited: true }), observe(2, SECOND)]
      lot(SECOND).operator_edited = true

      const result = await propose({ label: 'Both', observation_ids: [edited, theirs] })

      assert(result.ok && result.suggested)
      assert.deepEqual([lotOf(edited), lotOf(theirs)], [FIRST, SECOND])
      assert.sameMembers(suggestedFor(result.id), [edited, theirs])
    })

    test('needs a label, a basis for an estimate, and a Part of the batch', async () => {
      const { observe, propose } = lead()
      const observation_ids = [observe(1)]

      for (const [args, code] of [
        [{}, 'lot_label_required'],
        [{ label: 'Diodes', estimated_quantity: '2' }, 'quantity_basis_required'],
        [{ label: 'Diodes', quantity_basis: 'Counted.' }, 'quantity_basis_required'],
        [{ label: 'Diodes', part: { part_subject_id: FIRST } }, 'subject_not_found'],
      ] as const) {
        await expect(propose({ ...args, observation_ids }), code).rejects.toMatchObject({ code })
      }
    })

    test('stops at a hundred lots and Parts, counting a Part it would add', async () => {
      const { observe, propose, tables } = lead()
      const observation_ids = [observe(1)]
      const [first] = tables.capture_subject!
      const fill = (length: number) => {
        while (tables.capture_subject!.length < length) {
          const id = testId('e', tables.capture_subject!.length)
          tables.capture_subject!.push({ ...first!, id })
        }
      }
      const full = { code: 'capture_capacity' }

      fill(99)
      const part = { label: 'Diode' }
      await expect(propose({ label: 'A', part, observation_ids })).rejects.toMatchObject(full)
      fill(100)
      await expect(propose({ label: 'A', observation_ids })).rejects.toMatchObject(full)
      await expect(propose({ lot_id: FIRST, part, observation_ids })).rejects.toMatchObject(full)
    })

    test('is stale for a lot that is gone, retired or changed since its read', async () => {
      const { lot, observe, propose, removed, tables } = lead()
      const observation_ids = [observe(1)]
      const reasons = async (lot_id: string) => {
        const result = await propose({ lot_id, observation_ids })
        return result.ok ? [] : result.conflicts.map((found) => [found.kind, found.reason])
      }

      assert.deepEqual(await reasons(testId('c', 9)), [['lot', 'missing']])
      lot(FIRST).changed_revision = '4'
      assert.deepEqual(await reasons(FIRST), [['lot', 'changed']])
      lot(FIRST).operator_edited = true
      assert.deepEqual(await reasons(FIRST), [['lot', 'operator_edited']])
      tables.capture_lot_retirement!.push({ batch_id: BATCH, lot_id: FIRST, revision: '4' })
      assert.deepEqual(await reasons(FIRST), [['lot', 'retired']])
      removed.photo = true
      assert.deepEqual(await reasons(SECOND), [['observation', 'missing']])
    })

    test('stops at a hundred observations in a lot', async () => {
      const { observe, propose } = lead()
      for (let n = 1; n <= 100; n += 1) {
        observe(n, FIRST)
      }

      await expect(
        propose({ lot_id: FIRST, observation_ids: [observe(101)] }),
      ).rejects.toMatchObject({ code: 'capture_capacity' })
    })
  })

  describe('regrouping', () => {
    test('moves what is the session’s own and suggests the rest', async () => {
      const { lotOf, move, observe, suggestedFor } = lead()
      const own = observe(1, FIRST)
      const edited = observe(2, FIRST, { operator_edited: true })
      const there = observe(3, SECOND)

      const result = await move([
        [own, SECOND],
        [edited, SECOND],
        [there, SECOND],
      ])

      assert(result.ok && result.suggested)
      assert.deepEqual(
        result.moves!.map((found) => [found.from_lot_id, found.outcome]),
        [
          [FIRST, 'applied'],
          [FIRST, 'suggested'],
          [SECOND, 'unchanged'],
        ],
      )
      assert.deepEqual([lotOf(own), lotOf(edited)], [SECOND, FIRST])
      assert.deepEqual(suggestedFor(SECOND), [edited])
    })

    test('names each observation once, as it was read', async () => {
      const { move, observe } = lead()
      const id = observe(1, FIRST, { revision: '2' })

      await expect(
        move([
          [id, FIRST],
          [id, SECOND],
        ]),
      ).rejects.toMatchObject({ code: 'regroup_duplicate_observation' })
      assert.deepInclude(await move([[id, SECOND]], '1'), { ok: false, error: 'stale' })
    })
  })

  test('an estimate or label is written only to the session’s own lot, and only when it differs', async () => {
    const { client, lot, tables, writer } = lead()
    const estimate = () =>
      recordLotEstimate(client, writer, FIRST, { value: '7', basis: 'Counted.' })
    const label = () => recordLotLabel(client, writer, FIRST, 'Reel')

    assert.isTrue(await estimate())
    assert.isFalse(await estimate())
    assert.isTrue(await label())
    assert.isFalse(await label())
    assert.deepInclude(lot(FIRST), { estimated_quantity: '7', quantity_basis: 'Counted.' })
    assert.lengthOf(tables.capture_revision!, 2)

    lot(FIRST).operator_edited = true
    assert.isFalse(await recordLotEstimate(client, writer, FIRST, { value: '8', basis: 'Again.' }))
    assert.isFalse(await recordLotLabel(client, writer, FIRST, 'Bag'))
    assert.isFalse(await recordLotLabel(client, writer, testId('c', 9), 'Bag'))
  })

  describe('the operator', () => {
    test('correcting a reading marks its lot to look at again', async () => {
      const { edit, find, kept, lot, observe } = lead()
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
      const { edit, find, lotOf, tables } = lead()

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
      const { edit, lot, lotOf, observe } = lead()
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

    test('accepts or dismisses a suggested move', async () => {
      const { edit, lot, lotOf, move, observe, suggestedFor } = lead()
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
        const { edit, find, kept, lot, lotOf, observe, record } = lead()
        const id = observe(1, FIRST, { operator_edited: true })
        const suggestion = await record({ observation_id: id })
        assert(suggestion.ok)

        await edit({ kind: 'observation_suggestion', observation_id: suggestion.id, decision })

        assert.isUndefined(find(suggestion.id))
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
      const { edit, lot, observe, tables } = lead()
      const [bag, again] = [observe(1, FIRST), observe(2, FIRST)]
      lot(FIRST).estimated_quantity = '2'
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
      const { edit, find, observe } = lead()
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
      const { edit, find, kept, observe } = lead()
      const [bag, again] = [observe(1, FIRST), observe(2, FIRST)]
      await edit(mark(bag, null))
      await edit(mark(again, bag))
      const [marked] = kept.reexamined

      await edit(mark(again, bag))
      await edit(mark(bag, again))

      assert.deepEqual(kept.reexamined, [marked])
      assert.deepEqual([find(bag)!.same_item_as, find(again)!.same_item_as], [null, bag])
    })

    test('for a lot inheriting the batch’s quantity gives it its own count', async () => {
      const { edit, observe, tables } = lead()
      const [bag, again] = [observe(1, FIRST), observe(2, FIRST)]
      for (const lot of tables.capture_lot!) {
        Object.assign(lot, { origin: 'operator', agent_session_id: null })
      }
      await edit({ kind: 'lot', id: FIRST, quantity: { mode: 'inherit' } })
      await edit({ kind: 'defaults', quantity: { mode: 'set', value: '2' } })

      const after = (await edit(mark(again, bag))) as { lots: { id: string; quantity: unknown }[] }

      const { quantity } = after.lots.find((found) => found.id === FIRST)!
      assert.deepEqual(quantity, { mode: 'set', value: '1' })
    })

    test('leaves a quantity the operator chose for themselves', async () => {
      const { edit, observe } = lead()
      const [bag, again] = [observe(1, FIRST), observe(2, FIRST)]

      const after = (await edit(mark(again, bag))) as { lots: { id: string; quantity: unknown }[] }

      const { quantity } = after.lots.find((found) => found.id === FIRST)!
      assert.deepEqual(quantity, { mode: 'set', value: '10' })
    })

    test('must be another observation of the same lot', async () => {
      const { edit, observe } = lead()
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

  test('nothing moves into a lot that was split or merged', async () => {
    const { edit, observe, tables } = lead()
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
    const { client, lotOf, observe } = lead()
    const [here, there] = [observe(1, FIRST), observe(2, SECOND)]

    await moveObservationsByOperator(client, BATCH, [here], FIRST, SECOND, '2')
    assert.strictEqual(lotOf(here), SECOND)
    await expect(
      moveObservationsByOperator(client, BATCH, [there], FIRST, SECOND, '3'),
    ).rejects.toMatchObject({ code: 'observation_not_in_lot' })
  })

  test('the lead session sees its lots with what they hold, and nothing of a removed photo', async () => {
    const { client, edit, lot, move, observe, removed } = lead()
    const [bag, again, other] = [observe(1, FIRST), observe(2, FIRST), observe(3, SECOND)]
    await edit({ kind: 'observation_same_item', observation_id: again, same_as: bag })
    await move([[other, FIRST]])

    const view = await leadBatchView(client, BATCH)

    assert.deepInclude(view.lots[0], {
      id: FIRST,
      origin: 'agent',
      operator_edited: true,
      reexamine: true,
      retired: false,
      observation_ids: [bag, again],
      suggested_observation_ids: [other],
    })
    assert.deepInclude(view.lots[1], { id: SECOND, observation_ids: [other] })
    assert.deepEqual(view.parts, [{ id: PART, label: 'Resistor' }])
    assert.deepEqual(
      view.observations.map((found) => [found.id, found.lot_id, found.same_item_as]),
      [
        [bag, FIRST, undefined],
        [again, FIRST, bag],
        [other, SECOND, undefined],
      ],
    )
    assert.isTrue(lot(FIRST).operator_edited)

    removed.photo = true
    const without = await leadBatchView(client, BATCH)
    assert.lengthOf(without.observations, 0)
    assert.deepEqual(without.lots[0]!.observation_ids, [])
  })
})
