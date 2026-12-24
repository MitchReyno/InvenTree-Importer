import { assert, describe, test } from 'vitest'
import { everyEffectPlan } from '#test/support/effects-run-plan.ts'
import { DATASHEET_COMMENT } from '#/execution/effects/stage-effects-scope.ts'
import { expectedAttachment } from './expected-attachment.ts'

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
