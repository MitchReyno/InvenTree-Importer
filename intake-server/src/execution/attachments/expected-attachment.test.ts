import { assert, describe, test } from 'vitest'
import { everyEffectPlan } from '#test/support/effects-run-plan.ts'
import { BOOK, datasheetPlan, PAGES, placedKeys } from '#test/support/manufacturer-datasheets.ts'
import { FULL_DATASHEET_COMMENT } from '@invimport/contracts/media'
import { DATASHEET_COMMENT } from '#/inventory/datasheet.ts'
import { expectedAttachment } from './expected-attachment.ts'
import { partTransferKey } from './part-attachment-plan.ts'

describe('expected-attachment', () => {
  const { plan, keys } = everyEffectPlan()

  test('each kind of upload is the plan’s own file, on the record given', () => {
    const [transfer] = plan.partAttachments
    const [photo] = plan.attachments
    const fill = plan.gapsFills!.find((item) => item.kind === 'datasheet')!
    const expected = (kind: string, operationKey: string) =>
      expectedAttachment(plan, { kind, operationKey }, '900')

    assert.deepEqual(expected('part_attachment', keys.createdAttachment), {
      artifactKey: transfer!.artifactKey,
      partPk: '900',
      version: transfer!.version,
    })
    assert.deepInclude(expected('stock_attachment', keys.stockAttachment), {
      artifactKey: photo!.artifactKey,
      partPk: '900',
      modelType: 'stockitem',
    })
    assert.deepInclude(expected('datasheet_fill', keys.datasheetFill), {
      artifactKey: fill.artifactKey,
      partPk: '900',
      comment: DATASHEET_COMMENT,
    })
  })

  test('a `/5` datasheet is expected under its comment, on a Part or a manufacturer part', () => {
    const { plan: files } = datasheetPlan('new')
    const [pages, book] = placedKeys('new')
    for (const [document, key] of [pages, book].entries()) {
      const comment = [DATASHEET_COMMENT, FULL_DATASHEET_COMMENT][document]
      const version = [PAGES, BOOK][document]
      const transfer = files.partAttachments[document]!

      const given = { kind: 'manufacturer_datasheet', operationKey: key! }
      assert.deepEqual(expectedAttachment(files, given, '88'), {
        artifactKey: key,
        partPk: '88',
        version,
        comment,
        modelType: 'manufacturerpart',
      })
      const onPart = { kind: 'part_attachment', operationKey: partTransferKey(transfer) }
      assert.deepEqual(expectedAttachment(files, onPart, '900'), {
        artifactKey: transfer.artifactKey,
        partPk: '900',
        version,
        comment,
      })
    }
  })

  test('no other effect is an upload', () => {
    for (const [kind, key] of [
      ['create_part', keys.createPart],
      ['parameter_fill', keys.parameterFill],
      ['datasheet_fill', keys.parameterFill],
      ['part_attachment', keys.stockAttachment],
      ['stock_attachment', keys.createdAttachment],
    ] as const) {
      assert.isNull(expectedAttachment(plan, { kind, operationKey: key }, '900'), kind)
    }
  })
})
