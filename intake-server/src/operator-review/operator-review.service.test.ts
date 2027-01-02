import type { OperatorOutcomeDto, OperatorReviewDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { RUN } from '#test/support/fake-executor.ts'
import { chosen, fakeManualBatch, LOTS } from '#test/support/fake-manual-batch.ts'
import { BATCH, PART } from '#test/support/fake-manual-run.ts'
import type { Tables } from '#test/support/fake-tables.ts'
import { previewedCommands } from '#test/support/previewed-commands.ts'
import { operatorReviewService } from './operator-review.service.ts'

useSystemClock()

const [FIRST, SECOND] = LOTS as [string, string]
const THIRD_PART = testId('8', 9)
/** What one retained answer may hold (`idempotency_record.response_bytes`). */
const RETAINED_LIMIT = 256 * 1024

function operator() {
  const batch = fakeManualBatch()
  const service = operatorReviewService(batch.pool, batch.config)
  const commands = previewedCommands(batch.pool, batch.config)
  const revision = () => String(batch.tables.capture_batch![0]!.revision)
  const read = () => service.read(BATCH)
  const active = async () => (await read()).lots
  return { ...batch, active, commands, read, revision, service }
}
type World = ReturnType<typeof operator>
type Restructure = Parameters<World['commands']['restructure']>[2]
const SPLIT: Restructure['change'] = {
  kind: 'split_lot',
  lot_id: FIRST,
  children: [
    { label: 'Loose', quantity: '4' },
    { label: 'Taped', quantity: '6' },
  ],
}
const merge = (change: object = {}): Restructure['change'] => ({
  kind: 'merge_lots',
  lot_ids: [FIRST, SECOND],
  label: 'Both',
  quantity: '20',
  part_subject_id: PART,
  confirm_same_physical_contribution: true,
  ...change,
})
const move = (destination: object, lot_ids = [FIRST]): Restructure['change'] =>
  ({ kind: 'move_lots', lot_ids, destination }) as Restructure['change']

const restructure = (
  { commands }: World,
  change: Restructure['change'],
  { key = 'key', revision = '1' } = {},
): Promise<OperatorOutcomeDto> =>
  commands.restructure(BATCH, key, { expected_revision: revision, change })

const twelve = (lot_ids = [FIRST]) => ({
  expected_revision: '1',
  lot_ids,
  change: { quantity: { mode: 'set' as const, value: '12' } },
})

describe('operator-review.service', () => {
  describe('a bulk edit', () => {
    test('changes only the lots and fields it names, and says what that undoes', async () => {
      const world = operator()
      const { preparation } = await world.prepared()

      const result = await world.commands.bulkEdit(BATCH, 'key', twelve())

      assert.deepInclude(result, { status: 'applied', revision: '2' })
      assert.deepInclude(result.impact, {
        affected_lot_ids: [FIRST],
        affected_part_ids: [],
        invalidated_review_subject_ids: [FIRST],
        stale_preparation_ids: [preparation.id],
        retired_lot_ids: [],
        created_lots: [],
        created_part: null,
      })
      assert.deepEqual(
        (await world.active()).map((lot) => lot.review_state),
        ['changed_after_review', 'reviewed'],
      )
    })

    test('previewed gives the same impact and leaves everything as it was', async () => {
      const world = operator()
      await world.prepared()
      const before = await world.read()

      const preview = await world.service.bulkEdit(BATCH, 'key', { ...twelve(), preview: true })

      assert.deepInclude(preview, { status: 'previewed', revision: '1' })
      assert.deepEqual(await world.read(), before)
      assert.lengthOf(world.tables.capture_revision!, 0)
      const previewed = preview.impact
      const applied = await world.service.bulkEdit(BATCH, 'key', {
        ...twelve(),
        preview: false,
        previewed,
      })
      assert.deepEqual(previewed, applied.impact)
    })

    test('reads the batch once for each measure, however many lots and preparations it has', async () => {
      const world = operator()
      await world.review()
      for (const lot of LOTS) {
        const scope = { expected_batch_revision: '1', selected_lot_ids: [lot] }
        const result = await world.prepare(undefined, lot, scope)
        assert.strictEqual(result.status, 'prepared')
      }
      const read = world.queries.length

      await world.service.bulkEdit(BATCH, 'key', { ...twelve(), preview: true })

      // Every shared read asks once whether the batch has a job.
      const batchReads = world.queries
        .slice(read)
        .filter(({ text }) => text.startsWith('select "id" from "processing_job"'))
      // The lots and the preparations, before and after the change.
      assert.lengthOf(batchReads, 4)
    })

    test('is applied once under its key', async () => {
      const { review, revision, service } = operator()
      const { impact } = await service.bulkEdit(BATCH, 'key', { ...twelve(), preview: true })
      const apply = () =>
        service.bulkEdit(BATCH, 'key', { ...twelve(), preview: false, previewed: impact })
      const applied = await apply()
      // By now it would undo this review, which an exact retry doesn't.
      await review('after', { expected_batch_revision: '2', selected_lot_ids: LOTS })

      assert.deepEqual(await apply(), applied)
      assert.strictEqual(revision(), '2')
    })

    test('is refused once it would undo a review its preview didn’t name', async () => {
      const world = operator()
      const { impact } = await world.service.bulkEdit(BATCH, 'key', { ...twelve(), preview: true })
      assert.deepEqual(impact.invalidated_review_subject_ids, [])
      await world.review()

      await expect(
        world.service.bulkEdit(BATCH, 'key', { ...twelve(), preview: false, previewed: impact }),
      ).rejects.toMatchObject({ code: 'impact_changed', statusCode: 409 })
    })

    test('is refused on another revision, an archived batch or a lot not in it', async () => {
      const world = operator()
      const edit = (change: object = {}) =>
        world.commands.bulkEdit(BATCH, 'key', { ...twelve(), ...change })

      await expect(edit({ expected_revision: '2' })).rejects.toMatchObject({
        code: 'revision_conflict',
      })
      await expect(edit({ lot_ids: [testId('c', 9)] })).rejects.toMatchObject({
        code: 'subject_not_found',
      })
      world.tables.capture_batch![0]!.archived = true
      await expect(edit()).rejects.toMatchObject({ code: 'batch_archived' })
    })
  })

  describe('a split', () => {
    test('retires the lot for its children, which keep its Part and place', async () => {
      const world = operator()

      const result = await restructure(world, SPLIT)

      const children = result.impact.created_lots.map((lot) => lot.lot_id!)
      assert.deepEqual(result.impact.retired_lot_ids, [FIRST])
      assert.deepEqual(
        result.impact.created_lots.map((lot) => lot.label),
        ['Loose', 'Taped'],
      )
      const review = await world.read()
      assert.sameMembers(
        review.lots.map((lot) => lot.lot_id),
        [SECOND, ...children],
      )
      for (const id of children) {
        const lot = review.lots.find((found) => found.lot_id === id)!
        assert.deepInclude(lot, { part_subject_id: PART, predecessor_lot_ids: [FIRST] })
        // The note on the lot it came from still supports it.
        assert.deepEqual(lot.issues, [])
      }
      assert.deepEqual(review.retired_lots, [
        {
          lot_id: FIRST,
          label: 'Lot 1',
          action: 'split',
          retired_revision: '2',
          successor_lot_ids: [...children].sort(),
        },
      ])
      const keys = world.tables.capture_lot!.map((row) => row.contribution_key)
      assert.lengthOf(new Set(keys), 4, 'each child is a contribution of its own')
    })

    test('previewed names what it would make, without identities', async () => {
      const world = operator()

      const split = { expected_revision: '1', preview: true as const, change: SPLIT }
      const { impact } = await world.service.restructure(BATCH, 'key', split)

      assert.deepEqual(impact.created_lots, [
        { lot_id: null, label: 'Loose' },
        { lot_id: null, label: 'Taped' },
      ])
      assert.lengthOf(world.tables.capture_lot!, 2)
    })

    test('is refused for a lot already split', async () => {
      const world = operator()
      await restructure(world, SPLIT)

      await expect(
        restructure(world, SPLIT, { key: 'again', revision: '2' }),
      ).rejects.toMatchObject({ code: 'lot_retired' })
    })
  })

  describe('a merge', () => {
    test('is one lot at the place its lots shared', async () => {
      const world = operator()

      const result = await restructure(world, merge())

      const [merged] = await world.active()
      assert.deepInclude(merged, {
        lot_id: result.impact.created_lots[0]!.lot_id!,
        label: 'Both',
        part_subject_id: PART,
        predecessor_lot_ids: [FIRST, SECOND],
        issues: [],
      })
      assert.sameMembers(result.impact.retired_lot_ids, [FIRST, SECOND])
    })

    test('of lots in two places has none until the operator chooses', async () => {
      const world = operator()
      await world.commands.bulkEdit(BATCH, 'clear', {
        expected_revision: '1',
        lot_ids: [SECOND],
        change: { location: { mode: 'unset' } },
      })

      await restructure(world, merge(), { revision: '2' })

      const [merged] = await world.active()
      assert.include(
        merged!.issues.map((found) => found.code),
        'location_required',
      )
    })

    test('is refused into a Part the batch has not', async () => {
      await expect(
        restructure(operator(), merge({ part_subject_id: THIRD_PART })),
      ).rejects.toMatchObject({ code: 'subject_not_found' })
    })
  })

  describe('a move', () => {
    test('to a new Part makes it, leaving the other lot with the old one', async () => {
      const world = operator()

      const { impact } = await restructure(world, move({ kind: 'new', label: 'Capacitor' }))

      const partId = impact.created_part!.part_id
      assert.strictEqual(impact.created_part!.label, 'Capacitor')
      assert.deepEqual(
        (await world.active()).map((lot) => [lot.lot_id, lot.part_subject_id, lot.shared_lot_ids]),
        [
          [FIRST, partId, []],
          [SECOND, PART, []],
        ],
      )
    })

    test('to no Part, and back to one the batch has', async () => {
      const world = operator()
      await restructure(world, move({ kind: 'none' }))
      assert.isNull((await world.active())[0]!.part_subject_id)

      await restructure(world, move({ kind: 'existing', part_subject_id: PART }), {
        key: 'back',
        revision: '2',
      })
      assert.deepEqual((await world.active())[0]!.shared_lot_ids, [SECOND])

      await expect(
        restructure(world, move({ kind: 'existing', part_subject_id: THIRD_PART }), {
          key: 'other',
          revision: '3',
        }),
      ).rejects.toMatchObject({ code: 'subject_not_found' })
    })
  })

  test('a lot in an approved run keeps its identity, whatever the change', async () => {
    const world = operator()
    const { approve } = await world.prepared()
    await approve()

    for (const change of [SPLIT, merge(), move({ kind: 'none' })]) {
      await expect(restructure(world, change), change.kind).rejects.toMatchObject({
        code: 'lot_already_approved',
      })
    }
  })

  describe('a dismissal', () => {
    /** The second lot has nothing that supports it. */
    async function warned() {
      const world = operator()
      world.tables.capture_note!.pop()
      const warning = async () =>
        (await world.active())
          .find((lot) => lot.lot_id === SECOND)!
          .issues.find((found) => found.code === 'no_supporting_evidence')!
      const dismiss = async (change: object = {}, key = 'dismiss') => {
        const { dependency_digest } = await warning()
        return world.service.dismiss(BATCH, key, {
          expected_batch_revision: '1',
          subject_id: SECOND,
          code: 'no_supporting_evidence',
          dependency_digest: dependency_digest!,
          reason: 'Seen on the bench.',
          ...change,
        })
      }
      return { ...world, dismiss, warning }
    }

    test('lets the lot be reviewed, and keeps who gave the reason', async () => {
      const { dismiss, review, scope, warning } = await warned()
      await expect(review()).rejects.toMatchObject({ code: 'warning_unresolved' })

      const result = await dismiss()

      assert.strictEqual(result.revision, '2')
      assert.deepInclude((await warning()).disposition, {
        reason: 'Seen on the bench.',
        actor_id: RUN.actorId,
      })
      await review('after', { ...scope, expected_batch_revision: '2' })
    })

    test('no longer holds once the lot has changed', async () => {
      const { commands, dismiss, warning } = await warned()
      await dismiss()

      await commands.bulkEdit(BATCH, 'edit', { ...twelve([SECOND]), expected_revision: '2' })

      assert.isNull((await warning()).disposition)
    })

    test('is refused for another warning, lot or state than the one shown', async () => {
      const { dismiss, tables } = await warned()

      for (const [change, code] of [
        [{ code: 'location_required' }, 'issue_not_dismissible'],
        [{ code: 'possible_duplicate_part' }, 'issue_not_found'],
        [{ subject_id: FIRST }, 'issue_not_found'],
        [{ dependency_digest: '0'.repeat(64) }, 'stale_issue'],
      ] as const) {
        await expect(dismiss(change), JSON.stringify(change)).rejects.toMatchObject({ code })
      }
      assert.lengthOf(tables.capture_issue_disposition!, 0)
    })
  })

  test('an instruction for the batch replaces the one before it', async () => {
    const { service, tables } = operator()
    const instruct = (key: string, revision: string, change: object) =>
      service.instruct(BATCH, key, {
        expected_revision: revision,
        group_id: null,
        text: 'Count the reels.',
        base: '',
        ...change,
      })

    await instruct('one', '1', {})
    const result: OperatorReviewDto = await instruct('two', '2', {
      text: 'Count the bags.',
      base: 'Count the reels.',
    })

    assert.lengthOf(result.instructions, 1)
    assert.deepInclude(result.instructions[0], {
      group_id: null,
      version: '3',
      text: 'Count the bags.',
      actor_id: RUN.actorId,
    })
    await expect(instruct('three', '3', { group_id: testId('8', 9) })).rejects.toMatchObject({
      code: 'group_not_found',
    })
    assert.lengthOf(tables.capture_instruction!, 2)
  })

  test('a batch of 99 lots of one Part opens, and is dismissed and instructed once under a key', async () => {
    const world = operator()
    const { capture_lot: lots, capture_subject: subjects } = world.tables as Required<Tables>
    const [lot, subject] = [lots![0]!, subjects!.find(({ id }) => id === FIRST)!]
    // With their Part, as many Parts and lots as a batch takes.
    for (let n = lots!.length; n < 99; n += 1) {
      const id = testId('9', n)
      lots!.push({ ...lot, id, contribution_key: id })
      subjects!.push({ ...subject, id, label: `Lot ${n + 1}` })
    }
    const instruction = {
      expected_revision: '1',
      group_id: null,
      text: 'Count the reels.',
      base: '',
    }

    const opened = await world.read()

    assert.lengthOf(opened.lots, 99)
    assert.isAbove(Buffer.byteLength(JSON.stringify(opened)), RETAINED_LIMIT)
    const instructed = await world.service.instruct(BATCH, 'instruct', instruction)
    const warning = instructed.lots
      .flatMap(({ issues }) => issues)
      .find(({ code }) => code === 'no_supporting_evidence')!
    const dismissal = {
      expected_batch_revision: '2',
      subject_id: warning.subject_id!,
      code: warning.code,
      dependency_digest: warning.dependency_digest!,
      reason: 'Seen on the bench.',
    }
    const dismissed = await world.service.dismiss(BATCH, 'dismiss', dismissal)
    assert.strictEqual(dismissed.revision, '3')
    // The fake has no size check of its own, so what each command retained is compared whole.
    assert.deepEqual(
      world.tables.idempotency_record!.map((row) => JSON.parse(String(row.response_bytes))),
      [{ revision: '2' }, { revision: '3' }],
    )
    // A replay changes nothing, and is answered with the review as it is by then.
    assert.deepEqual(await world.service.instruct(BATCH, 'instruct', instruction), dismissed)
    assert.deepEqual(await world.service.dismiss(BATCH, 'dismiss', dismissal), dismissed)
    assert.lengthOf(world.tables.capture_instruction!, 1)
    assert.lengthOf(world.tables.capture_issue_disposition!, 1)
    await expect(
      world.service.instruct(BATCH, 'instruct', { ...instruction, text: 'Count the bags.' }),
    ).rejects.toMatchObject({ code: 'payload_conflict' })
  })

  test('another place chosen for a lot is used only once it was read', async () => {
    const { active, commands, tables } = operator()
    const read = testId('8', 99)
    const edit = (key: string) =>
      commands.bulkEdit(BATCH, key, {
        expected_revision: '1',
        lot_ids: [FIRST],
        change: { location: chosen(read, 'location', '44') },
      })

    await expect(edit('unread')).rejects.toMatchObject({
      code: 'invalid_reference',
    })

    const shelf = tables.capture_observation!.find((row) => row.model === 'location')!
    tables.capture_observation!.push({ ...shelf, id: read, pk: '44', label: 'Drawer' })
    assert.deepEqual((await edit('read')).impact.affected_lot_ids, [FIRST])
    assert.deepEqual((await active())[0]!.issues, [])
  })
})
