import type { CaptureEditDto, CapturePartSpecDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { chosen } from '#test/support/fake-manual-batch.ts'
import { BATCH, PART } from '#test/support/fake-manual-run.ts'
import { lockCaptureForOperatorCommand, quantityText } from './capture.service.ts'
import {
  FIRST,
  SECOND,
  SHELF,
  OTHER_PART,
  set,
  type Change,
  SPEC,
  capture,
  lotOf,
} from '#test/support/fake-capture.ts'

useSystemClock()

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
      const { refusal, tables } = capture()
      const choose = (spec: CapturePartSpecDto): Change => ({
        kind: 'part',
        id: PART,
        choice: { mode: 'create', spec },
      })

      assert.strictEqual(
        await refusal(choose({ ...SPEC, category: { ...SPEC.category, pk: '7' } as never })),
        'mapping_observation_invalid',
      )
      const maker = tables.capture_observation!.find((row) => row.model === 'company')!
      const { mapping } = maker
      maker.mapping = { kind: 'company', manufacturer: false, supplier: true }
      assert.strictEqual(await refusal(choose(SPEC)), 'company_role_incompatible')
      maker.mapping = mapping
      assert.strictEqual(await refusal(choose(SPEC)), 'accepted')
    })

    test('takes a record edit as its next version, of a Part the batch has', async () => {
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

  test('a quantity is named by its value, or by how it is unset', () => {
    assert.strictEqual(quantityText(set('10')), '10')
    assert.strictEqual(quantityText({ mode: 'unknown' }), 'unknown')
    assert.isNull(quantityText(undefined))
  })
})
