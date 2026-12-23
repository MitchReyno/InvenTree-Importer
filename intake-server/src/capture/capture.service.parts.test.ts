import type { CapturePartSpecDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { PART } from '#test/support/fake-manual-run.ts'
import { FIRST, SECOND, type Change, SPEC, capture, lotOf } from '#test/support/fake-capture.ts'

useSystemClock()

describe('capture.service', () => {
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
        operation: { op: 'set_name', value: '10 kΩ resistor', base: SPEC.name },
      })

      const [part] = after.parts
      assert(part!.choice.mode === 'create')
      assert.deepEqual(part!.choice.spec, { ...SPEC, name: '10 kΩ resistor' })
      assert.strictEqual(part!.revision, '3')
      assert.strictEqual(
        await refusal({
          kind: 'record',
          target: { kind: 'part', part_subject_id: testId('c', 9) },
          operation: { op: 'set_name', value: 'Lost', base: SPEC.name },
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
})
