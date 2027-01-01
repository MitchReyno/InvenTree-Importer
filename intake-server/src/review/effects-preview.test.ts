import { validate, type ManualEffectDto } from '@invimport/contracts'
import { assert, describe, test } from 'vitest'
import type { EffectsPlan } from '#/execution/effects/effects-plan.ts'
import { existingPartChangeKey } from '#/execution/effects/existing-part-changes.ts'
import { cataloguePlan } from '#test/support/catalogue-plan.ts'
import { changesPlan, everyChange } from '#test/support/existing-part-changes.ts'
import { datasheetPlan, PAGES } from '#test/support/manufacturer-datasheets.ts'
import { originalVersion } from '#test/support/media-inputs.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import {
  partAttachmentsPreview,
  recordFileCountsPreview,
  supportedEffectsPreview,
} from './effects-preview.ts'
import { evidenceVersion } from './media/media-plan.ts'

const pdf = originalVersion(1, 'application/pdf')
const version = evidenceVersion(pdf, [pdf])

type Transfer = EffectsPlan['partAttachments'][number]

function preview(transfer: Partial<Transfer>, effects: Partial<ManualEffectDto>[] = []) {
  const plan = {
    parts: [{ subjectId: 'created', spec: { name: 'New resistor' } }],
    partAttachments: [
      {
        artifactKey: 'artifact',
        partSubjectId: 'existing',
        part: null,
        partOperationKey: null,
        prior: null,
        version,
        ...transfer,
      },
    ],
  } as unknown as EffectsPlan
  return partAttachmentsPreview(plan, effects as ManualEffectDto[])[0]!
}

describe('effects-preview', () => {
  test('a plan with provenance files counts the records they can go on', () => {
    const { plan } = newRecordsPlan({ version: 5 })

    assert.isUndefined(recordFileCountsPreview(newRecordsPlan({ version: 4 }).plan))
    assert.deepEqual(recordFileCountsPreview(plan), [
      { model: 'part', count: '1' },
      { model: 'manufacturerpart', count: '1' },
      { model: 'supplierpart', count: '1' },
      { model: 'stockitem', count: '2' },
      { model: 'company', count: '1' },
    ])
  })

  test('an effect is shown with its operation, its dependencies and a plain label', () => {
    const effect = {
      operationKey: 'op',
      partSubjectId: 'part',
      kind: 'part_image',
      dependencies: ['before'],
      input: { version_id: 'v' },
    }

    assert.deepEqual(supportedEffectsPreview({ effects: [effect] } as unknown as EffectsPlan), [
      {
        operation_key: 'op',
        part_subject_id: 'part',
        kind: 'part_image',
        label: 'Set the Part image',
        dependencies: ['before'],
        inputs: { version_id: 'v' },
      },
    ])
  })

  test('a new template shows its choices, which its input only counts', () => {
    const { plan, keys } = cataloguePlan()
    const shown = supportedEffectsPreview(plan)
    shown.forEach((effect) => validate('SupportedEffectPreview', effect))
    const of = (key: string) => shown.find((effect) => effect.operation_key === key)!
    assert.deepEqual(of(keys.grade).choices, ['Commercial', 'Military'])
    assert.deepInclude(of(keys.grade).inputs, { choice_count: '2' })
    assert.notProperty(of(keys.resistance), 'choices')
    assert.notProperty(of(keys.memory), 'choices')
  })

  test('each change to an existing Part has its own label', () => {
    const changes = everyChange()
    const shown = supportedEffectsPreview(changesPlan(changes).plan)
    shown.forEach((effect) => validate('SupportedEffectPreview', effect))
    const keys = changes.map(existingPartChangeKey)
    assert.deepEqual(
      keys.map((key) => shown.find((effect) => effect.operation_key === key)!.label),
      [
        'Change a parameter’s value',
        'Add a manufacturer part to the Part',
        'Add a supplier part to the Part',
      ],
    )
  })

  test('a `/5` file says which document it attaches, and to what', () => {
    const shown = supportedEffectsPreview(datasheetPlan('new', PAGES).plan)
    shown.forEach((effect) => validate('SupportedEffectPreview', effect))
    assert.deepEqual(
      shown.map(({ label }) => label).filter((label) => label.startsWith('Attach')),
      [
        'Attach “Datasheet” to the Part',
        'Attach “Datasheet (full document)” to the Part',
        'Attach “Datasheet” to the manufacturer part',
        'Attach “Datasheet (full document)” to the manufacturer part',
      ],
    )
  })

  test('a file for a created Part names the Part and the operation that creates it', () => {
    const shown = preview({ partSubjectId: 'created', partOperationKey: 'create' })

    assert.include(shown, {
      part_label: 'New resistor',
      part_id: null,
      part_operation_key: 'create',
      blob_sha256: pdf.digest,
      prior_run_id: null,
      prior_remote_pk: null,
    })
  })

  test('a file for an existing Part takes the label its lot shows, or its PK', () => {
    const effects = [
      { part_id: '8', part_label: 'Other' },
      { part_id: '9', part_label: 'Capacitor' },
    ]
    const shown = preview({ part: '9' }, effects)

    assert.include(shown, { part_label: 'Capacitor', part_id: '9' })
    assert.notProperty(shown, 'part_operation_key')
    assert.strictEqual(preview({ part: '7' }, effects).part_label, 'Part #7')
  })

  test('a file an earlier run attached names that run and its attachment', () => {
    const prior = { runId: 'run', pk: '77' } as Transfer['prior']

    assert.include(preview({ part: '9', prior }), { prior_run_id: 'run', prior_remote_pk: '77' })
  })
})
