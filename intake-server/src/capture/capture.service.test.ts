import { captureIntentFromLegacy } from '@invimport/contracts'
import type { CaptureEditDto, CapturePartSpecDto, CaptureSnapshotDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { STOCK_PLAN } from '#test/support/fake-executor.ts'
import { chosen, fakeManualBatch, LOTS, observation } from '#test/support/fake-manual-batch.ts'
import { BATCH, PART, STREAM } from '#test/support/fake-manual-run.ts'
import {
  captureInTransaction,
  captureService,
  lockCaptureForAgentWrite,
  lockCaptureForEdit,
  lockCaptureForInputs,
  lockCaptureForInputSettlement,
  lockCaptureForOperatorCommand,
  observationsInTransaction,
  quantityText,
  type CaptureHooks,
} from './capture.service.ts'

useSystemClock()

const [FIRST, SECOND] = LOTS as [string, string]
const CATEGORY = testId('8', 20)
const PLACE = chosen(testId('8', 3), 'location', '43')
const SHELF = { ...PLACE, value: { ...PLACE.value, model: 'location' as const } }
const COMPANY = testId('8', 21)
const OTHER_PART = testId('8', 22)
const set = (value: string) => ({ mode: 'set' as const, value })

type Change = CaptureEditDto['change']

function reference<M extends 'category' | 'company'>(observation_id: string, model: M, pk: string) {
  return { observation_id, target_context_id: STOCK_PLAN.contextId, model, pk }
}
const SPEC: CapturePartSpecDto = {
  name: '10k resistor',
  category: reference(CATEGORY, 'category', '5'),
  parameters: [],
  manufacturer: { company: reference(COMPANY, 'company', '6'), mpn: 'R-10K' },
  supplier: null,
  tags: [],
}

function capture(hooks?: CaptureHooks) {
  const world = fakeManualBatch()
  world.tables.capture_observation!.push(
    observation(CATEGORY, 'category', '5', 'Resistors', { kind: 'category' }),
    observation(COMPANY, 'company', '6', 'Maker', {
      kind: 'company',
      manufacturer: true,
      supplier: true,
    }),
    observation(OTHER_PART, 'part', '30', 'Capacitor'),
  )
  const service = captureService(world.pool, world.config, hooks)
  const revision = () => String(world.tables.capture_batch![0]!.revision)
  const edit = (change: Change, key = `edit ${revision()}`, extra: object = {}) =>
    service.edit(BATCH, key, {
      expected_revision: revision(),
      change,
      ...extra,
    }) as Promise<CaptureSnapshotDto>
  const refusal = async (change: Change) => {
    try {
      await edit(change, `refused ${JSON.stringify(change)}`)
      return 'accepted'
    } catch (error) {
      return (error as { code?: string }).code
    }
  }
  return { ...world, edit, refusal, revision, service }
}
const lotOf = (snapshot: CaptureSnapshotDto, id: string) =>
  snapshot.lots.find((lot) => lot.id === id)!

describe('capture.service', () => {
  describe('an edit', () => {
    test('is one new revision, kept as sent and published once', async () => {
      const { edit, events, tables } = capture()
      const change: Change = { kind: 'lot', id: FIRST, label: 'Reel', quantity: set('12') }

      const after = await edit(change, 'key')

      assert.strictEqual(after.revision, '2')
      assert.deepInclude(lotOf(after, FIRST), { label: 'Reel', quantity: set('12'), revision: '2' })
      assert.deepEqual(lotOf(after, SECOND).quantity, set('10'))
      assert.lengthOf(tables.capture_revision!, 1)
      assert.deepEqual(JSON.parse(String(tables.capture_revision![0]!.command_bytes)), {
        expected_revision: '1',
        change,
      })
      assert.deepEqual(events(), [['capture_changed', { batch_id: BATCH, revision: '2' }]])
      assert.lengthOf(tables.capture_edit_publication!, 0)
    })

    test('sent again is the same answer, and its key takes no other', async () => {
      const { revision, service } = capture()
      const input = (text: string): CaptureEditDto => ({
        expected_revision: '1',
        change: { kind: 'note', subject_id: null, text },
      })
      const first = await service.edit(BATCH, 'key', input('One.'))

      assert.deepEqual(await service.edit(BATCH, 'key', input('One.')), first)
      await expect(service.edit(BATCH, 'key', input('Two.'))).rejects.toMatchObject({
        code: 'payload_conflict',
      })
      await expect(service.edit(BATCH, 'late', input('Two.'))).rejects.toMatchObject({
        code: 'revision_conflict',
      })
      assert.strictEqual(revision(), '2')
    })

    test('names only subjects of the batch, of the right kind', async () => {
      const { refusal, revision } = capture()
      const missing = testId('c', 9)

      for (const change of [
        { kind: 'lot', id: missing },
        { kind: 'lot', id: PART },
        { kind: 'lot', id: FIRST, part_subject_id: SECOND },
        { kind: 'part', id: FIRST },
        { kind: 'note', subject_id: missing, text: 'Lost.' },
        { kind: 'settings', note: 'Lost.', note_subject_id: missing },
        { kind: 'lot_exclusion', lot_id: missing, reason: 'Broken' },
        { kind: 'add_lot', label: 'New', note: '', part_subject_id: FIRST },
        { kind: 'start_part', label: 'New', spec: SPEC, lot_ids: [missing] },
      ] as Change[]) {
        assert.strictEqual(await refusal(change), 'subject_not_found', JSON.stringify(change))
      }
      assert.strictEqual(revision(), '1')
    })

    test('chooses only a record read for this batch, of the field’s kind', async () => {
      const { refusal } = capture()
      const location = (value: unknown) =>
        ({ kind: 'lot', id: FIRST, location: { mode: 'set', value } }) as Change

      for (const change of [
        location({ ...SHELF.value, observation_id: testId('8', 99) }),
        location({ ...SHELF.value, pk: '44' }),
        location({ ...SHELF.value, target_context_id: testId('b', 9) }),
        location(chosen(OTHER_PART, 'part', '30').value),
        { kind: 'part', id: PART, choice: SHELF } as Change,
      ]) {
        assert.strictEqual(await refusal(change), 'invalid_reference', JSON.stringify(change))
      }
      assert.strictEqual(await refusal(location(SHELF.value)), 'accepted')
    })

    test('of an archived batch only brings it back', async () => {
      const { edit, refusal } = capture()
      await edit({ kind: 'batch', archived: true })

      assert.strictEqual(
        await refusal({ kind: 'note', subject_id: null, text: 'Late.' }),
        'batch_archived',
      )
      assert.strictEqual(await refusal({ kind: 'batch', title: 'New name' }), 'batch_archived')
      const back = await edit({ kind: 'batch', archived: false, title: 'New name' })
      assert.deepInclude(back, { archived: false, title: 'New name' })
    })
  })

  describe('batch settings', () => {
    test('of the older form set the defaults, the title and a note', async () => {
      const { edit } = capture()

      const after = await edit({
        kind: 'settings',
        title: 'Drawer 4',
        quantity: set('5'),
        location: SHELF,
        note: 'From the shed.',
        note_subject_id: FIRST,
        context: {
          supplier: { mode: 'unset' },
          purchase_date: set('2026-01-02'),
          tags: { mode: 'unset' },
        },
      })

      assert.strictEqual(after.title, 'Drawer 4')
      assert.deepEqual(after.defaults, { quantity: set('5'), location: SHELF })
      assert.deepInclude(after.notes.at(-1), { subject_id: FIRST, text: 'From the shed.' })
      assert.deepEqual(after.context![0]!.value.purchase_date, set('2026-01-02'))
    })

    test('need text for a note, and cannot inherit a default', async () => {
      const { refusal } = capture()

      assert.strictEqual(
        await refusal({ kind: 'settings', note_subject_id: FIRST }),
        'note_text_required',
      )
      for (const kind of ['settings', 'defaults'] as const) {
        assert.strictEqual(
          await refusal({ kind, quantity: { mode: 'inherit' } }),
          'default_cannot_inherit',
        )
      }
    })
  })

  describe('batch settings with intent', () => {
    const settings = (change: object = {}): Change => ({
      kind: 'batch_settings',
      title: 'Drawer 4',
      default_location: SHELF,
      intent: captureIntentFromLegacy(undefined),
      notes: { batch: null, order: null },
      drafts: [],
      ...change,
    })

    test('replace the older form, which can no longer write what they hold', async () => {
      const { edit, refusal, tables } = capture()

      const after = await edit(settings())
      assert.deepEqual(after.defaults.location, SHELF)
      const kept = () => tables.capture_selection!.filter((row) => row.subject_id === null).length
      const before = kept()
      await edit(settings({ title: 'Drawer 5' }))
      assert.strictEqual(kept(), before, 'the same place is not kept again')

      const context = {
        supplier: { mode: 'unset' },
        purchase_date: { mode: 'unset' },
        tags: { mode: 'unset' },
      } as const
      for (const change of [
        { kind: 'settings', location: SHELF },
        { kind: 'defaults', location: SHELF },
        { kind: 'settings', context },
      ] as Change[]) {
        assert.strictEqual(await refusal(change), 'settings_intent_superseded')
      }
      assert.strictEqual(await refusal({ kind: 'settings', title: 'Drawer 6' }), 'accepted')
    })

    test('hold every stock default', async () => {
      const { edit } = capture()

      const after = await edit(
        settings({
          stock_defaults: {
            batch: set('B-1'),
            base: {
              batch: { mode: 'unset' },
              tags: { mode: 'unset' },
              packaging: { mode: 'unset' },
              currency: { mode: 'unset' },
            },
          },
        }),
      )

      assert.deepInclude(after.stock!.defaults, { batch: set('B-1') })
    })
  })

  describe('stock details', () => {
    const price = { mode: 'set', value: { amount: '1.5' } } as never

    test('of a lot and its context are kept with it', async () => {
      const { edit } = capture()
      const context = {
        supplier: { mode: 'inherit' },
        purchase_date: set('2026-01-02'),
        tags: { mode: 'inherit' },
      } as const

      const after = await edit({
        kind: 'lot',
        id: FIRST,
        context,
        stock: { batch: set('B-2'), base: { batch: { mode: 'inherit' } } },
      })

      assert.deepEqual(
        after.context!.map((found) => found.value),
        [context],
      )
      assert.deepInclude(after.stock!.lots[0], { lot_id: FIRST, batch: set('B-2') })
    })

    test('with a price need a currency, from the lot or the defaults', async () => {
      const { edit } = capture()
      const priced: Change = {
        kind: 'lot',
        id: FIRST,
        stock: { price, base: { price: { mode: 'inherit' } } },
      }
      assert.strictEqual(await capture().refusal(priced), 'price_currency_required')

      await edit({
        kind: 'defaults',
        stock: { currency: set('AUD'), base: { currency: { mode: 'unset' } } },
      })

      const after = await edit(priced)
      assert.deepEqual(after.stock!.lots.at(-1)!.price, price)
    })
  })

  describe('a new subject', () => {
    test('is a lot with its own contribution and note, or a Part', async () => {
      const { edit, tables } = capture()

      await edit({ kind: 'add_lot', label: 'Third', note: 'Found later.', part_subject_id: PART })
      const after = await edit({ kind: 'add_part', label: 'Diode' })

      const lot = after.lots.find((found) => found.label === 'Third')!
      assert.deepInclude(lot, { part_subject_id: PART, quantity: { mode: 'inherit' } })
      assert.deepInclude(after.notes.at(-1), { subject_id: lot.id, text: 'Found later.' })
      assert.deepInclude(
        after.parts.find((found) => found.label === 'Diode')!,
        {
          choice: { mode: 'unset' },
        },
      )
      const keys = tables.capture_lot!.map((row) => row.contribution_key)
      assert.lengthOf(new Set(keys), 3)
    })

    test('is refused once the batch holds a hundred', async () => {
      const { refusal, tables } = capture()
      const [first] = tables.capture_subject!
      while (tables.capture_subject!.length < 100) {
        const id = testId('e', tables.capture_subject!.length)
        tables.capture_subject!.push({ ...first!, id })
        tables.capture_part!.push({ batch_id: BATCH, id, kind: 'part' })
      }
      const lots = tables.capture_lot!.map((row) => row.id as string)

      for (const change of [
        { kind: 'add_part', label: 'One more' },
        { kind: 'add_lot', label: 'One more', note: '', part_subject_id: null },
        { kind: 'start_part', label: 'One more', spec: SPEC, lot_ids: lots },
      ] as Change[]) {
        assert.strictEqual(await refusal(change), 'capture_capacity', change.kind)
      }
    })
  })

  describe('a Part to create', () => {
    test('is started for lots with none, and links them', async () => {
      const { edit, refusal } = capture()
      const start: Change = { kind: 'start_part', label: '10k', spec: SPEC, lot_ids: [FIRST] }
      assert.strictEqual(await refusal(start), 'lot_has_part')
      await edit({ kind: 'lot', id: FIRST, part_subject_id: null })

      const after = await edit(start)

      const made = after.parts.find((part) => part.label === '10k')!
      assert.deepEqual(made.choice, { mode: 'create', spec: SPEC })
      assert.strictEqual(lotOf(after, FIRST).part_subject_id, made.id)
      assert.strictEqual(lotOf(after, SECOND).part_subject_id, PART)
    })

    test('uses only records read in their role', async () => {
      const { refusal } = capture()
      const choose = (spec: CapturePartSpecDto): Change => ({
        kind: 'part',
        id: PART,
        choice: { mode: 'create', spec },
      })

      assert.strictEqual(
        await refusal(choose({ ...SPEC, category: { ...SPEC.category, pk: '7' } as never })),
        'mapping_observation_invalid',
      )
      assert.strictEqual(await refusal(choose(SPEC)), 'accepted')
    })

    test('takes a record edit as its next version, and refuses one the spec cannot hold', async () => {
      const { edit, refusal } = capture()
      await edit({ kind: 'part', id: PART, choice: { mode: 'create', spec: SPEC } })
      const target = { kind: 'part' as const, part_subject_id: PART }

      const after = await edit({
        kind: 'record',
        target,
        operation: { op: 'set_name', value: '10 kΩ resistor' },
      })

      const [part] = after.parts
      assert(part!.choice.mode === 'create')
      assert.deepEqual(part!.choice.spec, { ...SPEC, name: '10 kΩ resistor' })
      assert.strictEqual(part!.revision, '3')
      assert.strictEqual(
        await refusal({
          kind: 'record',
          target: { kind: 'part', part_subject_id: testId('c', 9) },
          operation: { op: 'set_name', value: 'Lost' },
        }),
        'record_not_found',
      )
    })
  })

  test('a maker drafted with its record edit is used in the same revision', async () => {
    const { edit, revision } = capture()
    await edit({ kind: 'part', id: PART, choice: { mode: 'create', spec: SPEC } })
    const company = { draft_id: testId('9', 3), kind: 'manufacturer' as const }

    const after = await edit({
      kind: 'catalogue_draft',
      op: 'create',
      drafts: [{ ...company, value: { name: 'Vishay' } }],
      then: {
        kind: 'record',
        target: { kind: 'manufacturer_part', part_subject_id: PART },
        operation: { op: 'set_mpn', company, mpn: 'V-10K', base: SPEC.manufacturer },
      },
    })

    const [part] = after.parts
    assert(part!.choice.mode === 'create')
    assert.deepEqual(part!.choice.spec.manufacturer, { company, mpn: 'V-10K' })
    assert.strictEqual(after.catalogue_drafts![0]!.version, revision())
  })

  test('an operator command needs a live batch, at the revision it saw, with room', async () => {
    const { client, config, tables } = capture()
    const open = (revision: string) =>
      lockCaptureForOperatorCommand(client, config, BATCH, revision)

    await expect(open('2')).rejects.toMatchObject({ code: 'revision_conflict' })
    const scope = await open('1')
    while (scope.subjectCount < 100) {
      await scope.addPart('Diode')
    }
    await expect(scope.addPart('One more')).rejects.toMatchObject({ code: 'capture_capacity' })
    tables.capture_batch![0]!.archived = true
    await expect(open('1')).rejects.toMatchObject({ code: 'batch_archived' })
  })

  describe('a lot left out', () => {
    test('keeps its reason until it is put back', async () => {
      const { edit } = capture()

      const out = await edit({ kind: 'lot_exclusion', lot_id: FIRST, reason: 'Broken' })
      assert.strictEqual(lotOf(out, FIRST).excluded!.reason, 'Broken')

      const back = await edit({ kind: 'lot_exclusion', lot_id: FIRST, reason: null })
      assert.notProperty(lotOf(back, FIRST), 'excluded')
    })

    test('cannot be one a run was approved to make', async () => {
      const { prepared, refusal } = capture()
      const { approve } = await prepared()
      await approve()

      assert.strictEqual(
        await refusal({ kind: 'lot_exclusion', lot_id: FIRST, reason: 'Broken' }),
        'lot_already_approved',
      )
    })
  })

  test('a retired lot takes no edit of any kind', async () => {
    const { client, config, refusal, tables } = capture()
    const scope = await lockCaptureForOperatorCommand(client, config, BATCH, '1')
    const successor = await scope.addLot('Half', PART)
    tables.capture_lot_lineage!.push({
      batch_id: BATCH,
      predecessor_lot_id: FIRST,
      successor_lot_id: successor,
      action: 'split',
      revision: '2',
    })
    tables.capture_lot_retirement!.push({ batch_id: BATCH, lot_id: FIRST, revision: '2' })
    await scope.commit({ split: FIRST })

    for (const change of [
      { kind: 'lot', id: FIRST, label: 'Late' },
      { kind: 'note', subject_id: FIRST, text: 'Late.' },
      { kind: 'settings', note: 'Late.', note_subject_id: FIRST },
      { kind: 'lot_exclusion', lot_id: FIRST, reason: 'Late' },
      { kind: 'start_part', label: 'Late', spec: SPEC, lot_ids: [FIRST] },
      {
        kind: 'confirm_fill',
        lot_id: FIRST,
        part_pk: '29',
        template_pk: '1',
        value: '10',
        source: { kind: 'operator' },
      },
      { kind: 'confirm_location', lot_id: FIRST, part_pk: '29', location: SHELF.value },
    ] as Change[]) {
      assert.strictEqual(await refusal(change), 'lot_retired', change.kind)
    }
  })

  test('a fill or place is confirmed only from a Match decision that proposes it', async () => {
    const { refusal } = capture()
    const fill = (value: string | null) =>
      ({
        kind: 'confirm_fill',
        lot_id: FIRST,
        part_pk: '29',
        template_pk: '1',
        value,
        source: { kind: 'operator' },
      }) as Change

    assert.strictEqual(await refusal(fill(' ')), 'invalid_parameter_fill')
    assert.strictEqual(await refusal(fill('10')), 'fill_not_decided')
    assert.strictEqual(
      await refusal({
        kind: 'confirm_location',
        lot_id: FIRST,
        part_pk: '29',
        location: SHELF.value,
      }),
      'location_proposal_stale',
    )
  })

  describe('a locked edit', () => {
    const quantity = (lot: string, value: string, revision: string): CaptureEditDto => ({
      expected_revision: revision,
      change: { kind: 'lot', id: lot, quantity: set(value) },
    })
    const note = (revision: string): CaptureEditDto => ({
      expected_revision: revision,
      change: { kind: 'note', subject_id: null, text: 'Counted.' },
    })
    const lock = () => {
      const world = capture()
      return { ...world, open: () => lockCaptureForEdit(world.client, world.config, BATCH, '1') }
    }

    test('applies quantities and notes in order, each on the last one’s revision', async () => {
      const { events, open } = lock()
      const locked = await open()

      const after = await locked.applyInOrder([
        quantity(FIRST, '1', '1'),
        quantity(SECOND, '2', '2'),
        note('3'),
      ])

      assert.strictEqual(after.revision, '4')
      assert.lengthOf(events(), 0)
      await locked.publish()
      assert.deepEqual(events(), [['capture_changed', { batch_id: BATCH, revision: '4' }]])
      assert.deepEqual((await locked.readPublished()).lots, after.lots)
    })

    test('refuses a sequence it could not check, or one out of order', async () => {
      const relabel: CaptureEditDto = {
        expected_revision: '2',
        change: { kind: 'lot', id: FIRST, quantity: set('1'), label: 'Reel' },
      }
      const archive: CaptureEditDto = {
        expected_revision: '2',
        change: { kind: 'batch', archived: true },
      }
      for (const [inputs, code] of [
        [[], 'capture_edit_required'],
        [[note('1'), relabel], 'capture_edit_sequence_unsupported'],
        [[note('1'), archive], 'capture_edit_sequence_unsupported'],
        [[note('1'), note('1')], 'revision_conflict'],
      ] as const) {
        const { open } = lock()
        const locked = await open()
        await expect(locked.applyInOrder(inputs)).rejects.toMatchObject({ code })
      }
    })

    test('is applied once, then published, then read', async () => {
      const { open } = lock()
      const locked = await open()

      await expect(locked.publish()).rejects.toMatchObject({
        code: 'capture_edit_publication_order',
      })
      await locked.apply(note('1'))
      await expect(locked.apply(note('2'))).rejects.toMatchObject({
        code: 'capture_edit_already_applied',
      })
      await expect(locked.readPublished()).rejects.toMatchObject({
        code: 'capture_edit_publication_required',
      })
      await locked.publish()
      await expect(locked.publish()).rejects.toMatchObject({
        code: 'capture_edit_publication_order',
      })
    })
  })

  describe('work that reads the batch under its lock', () => {
    test('needs a live batch at the revision it saw, unless it only settles', async () => {
      const { client, config, tables } = capture()

      assert.deepInclude(await lockCaptureForInputs(client, config, BATCH, '1'), {
        sourceId: STOCK_PLAN.sourceId,
        streamId: STREAM,
      })
      await expect(lockCaptureForInputs(client, config, BATCH, '2')).rejects.toMatchObject({
        code: 'revision_conflict',
      })

      tables.capture_batch![0]!.archived = true
      await expect(lockCaptureForInputs(client, config, BATCH)).rejects.toMatchObject({
        code: 'batch_archived',
      })
      assert.isTrue((await lockCaptureForInputSettlement(client, config, BATCH)).snapshot.archived)
    })

    test('is refused when the batch’s source is not its own', async () => {
      for (const change of [{ namespace_key: 'other' }, { created_by: testId('a', 9) }]) {
        const { client, config, tables } = capture()
        Object.assign(tables.capture_source![0]!, change)

        await expect(captureInTransaction(client, config, BATCH)).rejects.toMatchObject({
          code: 'native_source_binding_invalid',
        })
      }
    })

    test('may read the observations alone', async () => {
      const { client, config, service } = capture()

      assert.deepEqual(
        await observationsInTransaction(client, config, BATCH),
        (await service.read(BATCH)).observations,
      )
      await expect(
        observationsInTransaction(client, { ...config, actorId: testId('a', 9) }, BATCH),
      ).rejects.toMatchObject({ code: 'not_found' })
    })
  })

  describe('an agent’s write', () => {
    test('is one revision, kept under its session', async () => {
      const { client, config, events, revision, tables } = capture()
      const session = testId('9', 1)

      const write = await lockCaptureForAgentWrite(client, config, BATCH)
      assert.deepInclude(write, { revision: '1', nextRevision: '2' })
      assert.strictEqual(await write.finish({ formed: 1 }, session), '2')

      assert.strictEqual(revision(), '2')
      assert.deepInclude(tables.capture_revision![0], { agent_session_id: session })
      assert.lengthOf(events(), 1)
    })

    test('that would make the batch unreadable is refused as over capacity', async () => {
      const { client, config, events, tables } = capture()
      const write = await lockCaptureForAgentWrite(client, config, BATCH)
      const [note] = tables.capture_note!
      for (let n = 0; n < 130; n += 1) {
        tables.capture_note!.push({ ...note!, id: testId('e', n + 1), text: 'x'.repeat(2000) })
      }

      await expect(write.finish({}, testId('9', 1))).rejects.toMatchObject({
        code: 'capture_capacity',
      })
      assert.lengthOf(events(), 0)
    })

    test('is refused for an archived batch', async () => {
      const { client, config, tables } = capture()
      tables.capture_batch![0]!.archived = true

      await expect(lockCaptureForAgentWrite(client, config, BATCH)).rejects.toMatchObject({
        code: 'batch_archived',
      })
    })
  })

  describe('a new batch', () => {
    const input = { title: 'Shed', note: 'Boxes from the shed.' }

    test('has a source and stream of its own, and is made once per key', async () => {
      const { service, tables } = capture()
      assert.isUndefined(await service.retainedCreate('key', input))

      const made = (await service.create('key', input)) as CaptureSnapshotDto

      assert.deepInclude(made, { title: 'Shed', revision: '1', lots: [], archived: false })
      assert.strictEqual(made.notes[0]!.text, input.note)
      const row = tables.capture_batch!.at(-1)!
      assert.notStrictEqual(row.source_id, STOCK_PLAN.sourceId)
      assert.deepInclude(tables.capture_source!.at(-1), {
        id: row.source_id,
        namespace_key: `native_batch:${String(row.source_id)}`,
      })
      assert.deepEqual(await service.create('key', input), made)
      assert.deepEqual(await service.retainedCreate('key', input), made)
      assert.lengthOf(tables.capture_batch!, 2)
    })

    test('starts from the defaults, as records read for it', async () => {
      const { service, tables } = capture()

      const made = (await service.create('key', input, {
        location: { kind: 'location', pk: '43', name: 'Shelf' },
        supplier: {
          kind: 'company',
          pk: '6',
          name: 'Shop',
          supplier: true,
          manufacturer: false,
        },
        autoTags: true,
        instructions: 'Count the reels.',
        notices: [],
      } as never)) as CaptureSnapshotDto

      const { location } = made.defaults
      assert(location.mode === 'set')
      const read = made.observations.find((found) => found.id === location.value.observation_id)
      assert.deepInclude(read, { model: 'location', pk: '43', label: 'Shelf' })
      const { supplier, shared_tags } = made.settings_intent!.value
      assert(supplier.selection.mode === 'existing')
      assert.strictEqual(supplier.selection.reference.pk, '6')
      assert.isTrue(shared_tags.auto)
      assert.deepInclude(tables.capture_instruction![0], {
        batch_id: made.id,
        text: 'Count the reels.',
      })
    })

    test('is refused once its defaults’ target context has gone', async () => {
      const { service, tables } = capture()
      tables.target![0]!.current_context_id = testId('b', 9)

      await expect(
        service.create('key', input, { autoTags: false, notices: [] } as never),
      ).rejects.toMatchObject({ code: 'target_context_changed' })
      assert.lengthOf(tables.capture_batch!, 1)
    })
  })

  describe('a record read', () => {
    const read = (n: number) => ({
      id: testId('e', n),
      model: 'part' as const,
      pk: String(100 + n),
      label: 'Diode',
      target_context_id: STOCK_PLAN.contextId,
      observed_at: '2026-01-02T00:00:00.000Z',
    })

    test('is kept for choosing from, without a new revision', async () => {
      const { events, revision, service } = capture()

      assert.deepEqual(await service.observe(BATCH, 'key', read(1)), read(1))

      assert.deepInclude((await service.read(BATCH)).observations.at(-1), { pk: '101' })
      assert.strictEqual(revision(), '1')
      assert.strictEqual(events()[0]![0], 'capture_observation')
    })

    test('is refused past a hundred, or for an archived batch', async () => {
      const { client, config, service, tables } = capture()
      const [first] = tables.capture_observation!
      while (tables.capture_observation!.length < 100) {
        const n = tables.capture_observation!.length + 100
        tables.capture_observation!.push({ ...first!, id: testId('e', n) })
      }

      await expect(service.observe(BATCH, 'key', read(1))).rejects.toMatchObject({
        code: 'capture_capacity',
      })
      const scope = await lockCaptureForOperatorCommand(client, config, BATCH, '1')
      await expect(scope.retainObservation(read(1))).rejects.toMatchObject({
        code: 'capture_capacity',
      })
      tables.capture_batch![0]!.archived = true
      await expect(service.observe(BATCH, 'key', read(1))).rejects.toMatchObject({
        code: 'batch_archived',
      })
    })
  })

  describe('an answer to a field question', () => {
    const answer = {
      expected_capture_revision: '1',
      lot_id: FIRST,
      field: 'quantity',
      basis: '0'.repeat(64),
    }

    test('needs Processing to check it', async () => {
      const { edit } = capture()

      await expect(
        edit({ kind: 'lot', id: FIRST, label: 'Reel' }, 'key', {
          field_basis: { lot_id: FIRST, basis: answer.basis },
        }),
      ).rejects.toMatchObject({ code: 'field_answers_unavailable' })
    })

    test('is checked before the edit, and the edit seen before it is published', async () => {
      const seen: unknown[] = []
      const { edit, events } = capture({
        async checkFieldBasis(_client, before, basis) {
          seen.push(['checked', before.revision, basis.lot_id])
        },
        async afterEdit(_client, after, change) {
          seen.push(['applied', after.revision, change.kind, events().length])
        },
      })

      await edit({ kind: 'lot', id: FIRST, label: 'Reel' }, 'key', {
        field_basis: { lot_id: FIRST, basis: answer.basis },
      })

      assert.deepEqual(seen, [
        ['checked', '1', FIRST],
        ['applied', '2', 'lot', 0],
      ])
      assert.lengthOf(events(), 1)
    })
  })

  test('the list is the operator’s batches, newest first, a page at a time', async () => {
    const { service, tables } = capture()
    const [first] = tables.capture_batch!
    const more = (n: number, change: object) => ({
      ...first!,
      id: testId('7', 60 + n),
      updated_at: new Date(`2026-01-0${n}T00:00:00.000Z`),
      ...change,
    })
    tables.capture_batch!.push(
      more(3, { title: 'Newest' }),
      more(2, { title: 'Put away', archived: true }),
      more(4, { title: 'Someone else’s', actor_id: testId('a', 9) }),
    )
    const titles = async (options: Parameters<typeof service.list>[0]) =>
      (await service.list(options)).batches.map((found) => found.title)

    assert.deepEqual(await titles({}), ['Newest', 'Put away', 'Bench'])
    assert.deepEqual(await titles({ archived: 'exclude' }), ['Newest', 'Bench'])
    assert.deepEqual(await titles({ offset: '2' }), ['Bench'])
    assert.isFalse((await service.list()).truncated)
  })

  test('another operator’s batch does not exist', async () => {
    const { config, pool } = capture()
    const service = captureService(pool, { ...config, actorId: testId('a', 9) })

    await expect(service.read(BATCH)).rejects.toMatchObject({ code: 'not_found' })
  })

  test('a quantity is named by its value, or by how it is unset', () => {
    assert.strictEqual(quantityText(set('10')), '10')
    assert.strictEqual(quantityText({ mode: 'unknown' }), 'unknown')
    assert.isNull(quantityText(undefined))
  })
})
