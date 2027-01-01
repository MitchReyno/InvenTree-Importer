import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import type { MediaPlanEvidence } from '#/execution/media-plan.ts'
import { logicalEffectKey } from './effects-keys.ts'
import {
  decodeStageScope,
  gapsFillKey,
  partImageKey,
  stageEffects,
  type DatasheetFill,
  type ParameterFill,
  type PartImageBinding,
} from './stage-effects-scope.ts'

const SUBJECT = testId('a', 1)
const CREATE = logicalEffectKey(SUBJECT, 'create_part')

function evidence(index: number, mediaType: MediaPlanEvidence['mediaType']): MediaPlanEvidence {
  const versionId = testId('c', index)
  const digest = String(index).repeat(64)
  return {
    versionId,
    evidenceId: testId('d', index),
    blobDigest: digest,
    byteSize: '512',
    mediaType,
    kind: 'original',
    originalVersionId: versionId,
    originalDigest: digest,
    recipeDigest: null,
  }
}
const photo = evidence(1, 'image/png')
const pdf = evidence(2, 'application/pdf')

const image: PartImageBinding = {
  partSubjectId: SUBJECT,
  part: '9',
  partOperationKey: null,
  version: photo,
  expected: { image: null },
}
const createdImage: PartImageBinding = { ...image, part: null, partOperationKey: CREATE }
const datasheet: DatasheetFill = {
  kind: 'datasheet',
  partSubjectId: SUBJECT,
  part: '9',
  artifactKey: testId('e', 1),
  version: pdf,
  expected: { datasheet: null },
}
const parameter: ParameterFill = {
  kind: 'parameter',
  partSubjectId: SUBJECT,
  part: '9',
  template: '5',
  value: '10k',
  expected: { row: null },
}

const context = {
  versions: new Map([photo, pdf].map((version) => [version.versionId, version])),
  parts: [{ subjectId: SUBJECT, prior: null }],
  operations: [
    { part: '9', partOperationKey: null },
    { part: null, partOperationKey: CREATE },
  ],
}

const decode = (
  partImages: unknown,
  gapsFills: unknown = [],
  other: Partial<typeof context> = {},
) => decodeStageScope({ partImages, gapsFills }, { ...context, ...other })

describe('stage-effects-scope', () => {
  test('each effect carries what it expects to find missing', () => {
    const effects = stageEffects(
      [image, createdImage],
      [datasheet, parameter, { ...parameter, expected: { row: '70', data: '' } }],
    )

    assert.deepEqual(
      effects.map((effect) => [effect.kind, effect.dependencies, effect.input.expected]),
      [
        ['part_image', [], 'no_image'],
        ['part_image', [CREATE], 'no_image'],
        ['datasheet_fill', [], 'no_datasheet'],
        ['parameter_fill', [], 'no_row'],
        ['parameter_fill', [], 'empty_value'],
      ],
    )
    assert.deepEqual(
      effects.slice(3).map(({ input }) => [input.mode, input.parameter]),
      [
        ['create', ''],
        ['update', '70'],
      ],
    )
  })

  test('one field of one Part has one key, whatever it is filled with', () => {
    assert.strictEqual(gapsFillKey(parameter), gapsFillKey({ ...parameter, value: '22k' }))
    assert.strictEqual(
      partImageKey(image),
      partImageKey({ ...image, version: pdf } as typeof image),
    )
    const keys = [
      partImageKey(image),
      partImageKey({ ...image, part: '8' }),
      gapsFillKey(datasheet),
      gapsFillKey(parameter),
      gapsFillKey({ ...parameter, template: '6' }),
      gapsFillKey({ ...parameter, part: '8' }),
    ]
    assert.strictEqual(new Set(keys).size, keys.length)
  })

  test('a scope that fits its plan is accepted as it is', () => {
    const fills = [datasheet, parameter, { ...parameter, template: '6' }]

    assert.deepEqual(decode([image, createdImage], fills), {
      partImages: [image, createdImage],
      gapsFills: fills,
    })
  })

  test('an image must be a retained photo for a Part the plan stocks', () => {
    const foreign = logicalEffectKey(testId('a', 2), 'create_part')
    for (const [item, code] of [
      [{ ...image, version: pdf }, 'invalid_part_image'],
      [{ ...image, expected: { image: 'x' } }, 'invalid_part_image'],
      [{ ...image, version: { ...photo, byteSize: '513' } }, 'stage_effect_evidence_missing'],
      [{ ...image, partOperationKey: CREATE }, 'ambiguous_part_image_identity'],
      [{ ...image, part: '8' }, 'unselected_part_image'],
      [{ ...createdImage, partOperationKey: foreign }, 'part_image_output_missing'],
      [{ ...image, extra: 1 }, 'invalid_effects_plan'],
    ] as const) {
      assert.throws(() => decode([item]), code)
    }
    assert.throws(() => decode([image, image]), 'duplicate_part_image')
    const prior = { parts: [{ subjectId: SUBJECT, prior: { pk: '9' } }] }
    assert.throws(
      () => decode([createdImage], [], prior as unknown as typeof context),
      'part_image_output_missing',
    )
  })

  test('a fill must be writable, expect an empty field and be for a stocked Part', () => {
    for (const [item, code] of [
      [{ ...datasheet, version: photo }, 'invalid_gaps_fill'],
      [{ ...datasheet, expected: { datasheet: '3' } }, 'invalid_gaps_fill'],
      [{ ...parameter, value: '' }, 'invalid_gaps_fill'],
      [{ ...parameter, value: 'a\nb' }, 'invalid_gaps_fill'],
      [{ ...parameter, expected: { row: '70', data: '1k' } }, 'invalid_gaps_fill'],
      [{ ...parameter, expected: { row: '70' } }, 'invalid_gaps_fill'],
      [{ ...parameter, expected: { row: 'x', data: '' } }, 'invalid_stock_pk'],
      [{ ...parameter, part: '8' }, 'unselected_gaps_fill'],
      [{ ...parameter, kind: 'note' }, 'invalid_gaps_fill'],
      [null, 'invalid_gaps_fill'],
    ] as const) {
      assert.throws(() => decode([], [item]), code, undefined, JSON.stringify(item))
    }
    assert.throws(
      () => decode([], [parameter, { ...parameter, value: '22k' }]),
      'duplicate_gaps_fill',
    )
    assert.throws(() => decode([], [datasheet, datasheet]), 'duplicate_gaps_fill')
  })

  test('a scope past its limits is refused', () => {
    assert.throws(() => decode(new Array(11).fill(image)), 'invalid_effects_scope')
    assert.throws(() => decode([], new Array(33).fill(parameter)), 'invalid_effects_scope')
    assert.throws(() => decode({}), 'invalid_effects_scope')
  })
})
