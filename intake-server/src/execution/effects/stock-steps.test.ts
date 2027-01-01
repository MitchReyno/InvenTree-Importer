import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import type { AttachmentOperation } from '#/execution/media-plan.ts'
import { INVENTREE_UPLOAD_LIMIT_BYTES } from '@invimport/contracts/media'
import {
  stockSteps,
  isStockStepKind,
  linkEffectKey,
  stockAttachmentKey,
  tagsEffectKey,
  uploadsOverServerLimit,
} from './stock-steps.ts'

const LINES = [testId('a', 1), testId('a', 2)] as const

const attachment = (index: number, stockOperationKey: string, byteSize = 1) =>
  ({
    artifactKey: testId('e', index),
    versionId: testId('c', index),
    stockOperationKey,
    byteSize: String(byteSize),
  }) as AttachmentOperation

describe('stock-steps', () => {
  test('each line is linked, then takes its own attachments once the link is made', () => {
    const effects = stockSteps(
      LINES.map((operationKey) => ({
        operationKey,
        barcode: `code ${operationKey}`,
        details: {},
        tags: [],
      })),
      [attachment(1, LINES[1]), attachment(2, LINES[0]), attachment(3, LINES[1])],
    )

    assert.deepEqual(
      effects.map((effect) => [effect.operationKey, effect.dependencies]),
      [
        [linkEffectKey(LINES[0]), [LINES[0]]],
        [stockAttachmentKey(testId('e', 2)), [LINES[0], linkEffectKey(LINES[0])]],
        [linkEffectKey(LINES[1]), [LINES[1]]],
        [stockAttachmentKey(testId('e', 1)), [LINES[1], linkEffectKey(LINES[1])]],
        [stockAttachmentKey(testId('e', 3)), [LINES[1], linkEffectKey(LINES[1])]],
      ],
    )
    assert.deepEqual(effects[0]!.input, { barcode: `code ${LINES[0]}` })
    assert.isTrue(effects.every((effect) => isStockStepKind(effect.kind)))
    assert.isFalse(isStockStepKind('part_attachment'))
  })

  test('a line’s tags follow its link and are named by digest, so any size fits the step', () => {
    const line = { operationKey: LINES[0], barcode: 'code', details: {} }
    const long = Array.from({ length: 32 }, (_, index) => `${index}`.padEnd(100, 'x'))
    const steps = stockSteps([{ ...line, tags: long }], [attachment(1, LINES[0])])
    const link = linkEffectKey(LINES[0])
    assert.deepEqual(
      steps.map((step) => [step.kind, step.dependencies]),
      [
        ['link_stock_barcode', [LINES[0]]],
        ['stock_tags', [LINES[0], link]],
        ['stock_attachment', [LINES[0], link]],
      ],
    )
    const [, tags] = steps
    assert.strictEqual(tags!.operationKey, tagsEffectKey(LINES[0]))
    assert.strictEqual(tags!.input.tag_count, '32')
    assert.match(tags!.input.tags_sha256!, /^[0-9a-f]{64}$/)
    assert.isTrue(isStockStepKind('stock_tags'))
    assert.lengthOf(stockSteps([{ ...line, tags: [] }], []), 1)
  })

  test('every kind of file over the upload limit is found, and only a stock photo names its lot', () => {
    type Files = Parameters<typeof uploadsOverServerLimit>[0]
    const file = (byteSize: number) => ({ byteSize: String(byteSize) })
    const plan = (size: number) =>
      ({
        attachments: [attachment(1, LINES[0], size)],
        partAttachments: [{ version: { ...file(size), versionId: testId('c', 1) } }],
        manufacturerDatasheets: [{ version: { ...file(size), versionId: testId('c', 2) } }],
        partImages: [{ version: file(size) }],
        gapsFills: [{ kind: 'datasheet', version: file(size) }, { kind: 'parameter' }],
        companies: [{ spec: { logo: file(size) } }, { spec: { logo: null } }],
      }) as unknown as Files

    assert.deepEqual(uploadsOverServerLimit(plan(INVENTREE_UPLOAD_LIMIT_BYTES)), [])
    assert.deepEqual(
      uploadsOverServerLimit(plan(INVENTREE_UPLOAD_LIMIT_BYTES + 1)).map((item) => item.lotId),
      [LINES[0], null, null, null, null, null],
    )
  })
})
