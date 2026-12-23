import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import type { AttachmentOperation } from '#/execution/media-plan.ts'
import {
  fourthEffects,
  isFourthEffectKind,
  linkEffectKey,
  SERVER_UPLOAD_LIMIT_BYTES,
  stockAttachmentKey,
  uploadsOverServerLimit,
} from './fourth-effects-scope.ts'

const LINES = [testId('a', 1), testId('a', 2)] as const

const attachment = (index: number, stockOperationKey: string, byteSize = 1) =>
  ({
    artifactKey: testId('e', index),
    versionId: testId('c', index),
    stockOperationKey,
    byteSize: String(byteSize),
  }) as AttachmentOperation

describe('fourth-effects-scope', () => {
  test('each line is linked, then takes its own attachments once the link is made', () => {
    const effects = fourthEffects(
      LINES.map((operationKey) => ({ operationKey, barcode: `code ${operationKey}` })),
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
    assert.isTrue(effects.every((effect) => isFourthEffectKind(effect.kind)))
    assert.isFalse(isFourthEffectKind('part_attachment'))
  })

  test('every kind of file over the upload limit is found, and only a stock photo names its lot', () => {
    type Files = Parameters<typeof uploadsOverServerLimit>[0]
    const file = (byteSize: number) => ({ byteSize: String(byteSize) })
    const plan = (size: number) =>
      ({
        attachments: [attachment(1, LINES[0], size)],
        partAttachments: [{ version: file(size) }],
        partImages: [{ version: file(size) }],
        gapsFills: [{ kind: 'datasheet', version: file(size) }, { kind: 'parameter' }],
        companies: [{ spec: { logo: file(size) } }, { spec: { logo: null } }],
      }) as unknown as Files

    assert.deepEqual(uploadsOverServerLimit(plan(SERVER_UPLOAD_LIMIT_BYTES)), [])
    assert.deepEqual(
      uploadsOverServerLimit(plan(SERVER_UPLOAD_LIMIT_BYTES + 1)).map((item) => item.lotId),
      [LINES[0], null, null, null, null],
    )
    assert.deepEqual(
      uploadsOverServerLimit({ attachments: [], partAttachments: [] } as unknown as Files),
      [],
    )
  })
})
