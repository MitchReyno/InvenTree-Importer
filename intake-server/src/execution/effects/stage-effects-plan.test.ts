import { assert, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { canonical } from '@invimport/contracts/json'
import { validate } from '@invimport/contracts'
import { sha256 } from '#/db/authority.ts'
import { contributionBarcode } from '#/execution/plan.ts'
import type { AttachmentOperation, MediaPlanEvidence } from '#/execution/media-plan.ts'
import { effectsManifestDigestFor } from '#/execution/effects/effects-capability.ts'
import {
  RECORD_EFFECTS_BUILD,
  RECORD_EFFECTS_CAPABILITY,
  STAGE_EFFECTS_BUILD,
  STAGE_EFFECTS_CAPABILITY,
  decodeEffectsPlan,
  locationCreateKey,
  logicalEffectKey,
  partSpecDigest,
  recordSpecDigest,
} from '#/execution/effects/effects-plan.ts'
import {
  MAX_STOCK_ATTACHMENTS_PER_STOCK,
  buildStageEffectsPlan,
  gapsFillKey,
  partImageKey,
  type DatasheetFill,
  type ParameterFill,
  type StageEffectsPlanInput,
} from '#/execution/effects/stage-effects-plan.ts'

describe('stage-effects-plan', () => {
  const ORIGINAL = '10000000-0000-4000-8000-000000000031'

  function version(mediaType: MediaPlanEvidence['mediaType'] = 'image/png', seed = 'a') {
    const versionId = randomUUID()
    const digest = seed.repeat(64).slice(0, 64)
    return {
      versionId,
      evidenceId: randomUUID(),
      blobDigest: digest,
      byteSize: '68',
      mediaType,
      kind: 'original' as const,
      originalVersionId: versionId,
      originalDigest: digest,
      recipeDigest: null,
    }
  }

  function stockAttachment(evidence: MediaPlanEvidence, stockOperationKey: string) {
    return {
      ...evidence,
      artifactKey: randomUUID(),
      stockOperationKey,
      destination: 'stock_attachment' as const,
    } satisfies AttachmentOperation
  }

  /** An existing Part RES-0144 (pk 144) gets an image, a datasheet and two parameter fills. */
  function input(): StageEffectsPlanInput {
    const contribution = randomUUID()
    const stockKey = randomUUID()
    const partImage = version('image/png', 'c')
    const datasheet = version('application/pdf', 'd')
    const stockImage = version('image/png', 'e')
    return {
      deploymentId: randomUUID(),
      targetId: randomUUID(),
      contextId: randomUUID(),
      epoch: randomUUID(),
      continuity: 'owned-test',
      sourceId: randomUUID(),
      originalSourceKey: ORIGINAL,
      mediaConfigured: true,
      mediaInputsDigest: 'f'.repeat(64),
      parts: [],
      partAttachments: [],
      locations: [],
      companies: [],
      operations: [
        {
          operationKey: stockKey,
          contributionKey: contribution,
          part: '144',
          partOperationKey: null,
          location: '43',
          locationOperationKey: null,
          quantity: '5',
          barcode: contributionBarcode(ORIGINAL, contribution),
        },
      ],
      evidence: [partImage, datasheet, stockImage],
      attachments: [stockAttachment(stockImage, stockKey)],
      partImages: [
        {
          partSubjectId: randomUUID(),
          part: '144',
          partOperationKey: null,
          version: partImage,
          expected: { image: null },
        },
      ],
      gapsFills: [
        {
          kind: 'datasheet',
          partSubjectId: randomUUID(),
          part: '144',
          artifactKey: randomUUID(),
          version: datasheet,
          expected: { datasheet: null },
        },
        {
          kind: 'parameter',
          partSubjectId: randomUUID(),
          part: '144',
          template: '201',
          value: '4.7 kΩ',
          expected: { row: null },
        },
        {
          kind: 'parameter',
          partSubjectId: randomUUID(),
          part: '144',
          template: '202',
          value: '1%',
          expected: { row: '5501', data: '' },
        },
      ],
    }
  }

  function decode(plan: unknown) {
    const bytes = Buffer.from(canonical(plan))
    return decodeEffectsPlan(bytes, sha256(bytes))
  }

  test('a /3 plan binds its own build, capability and manifest and round-trips its bytes', () => {
    const built = buildStageEffectsPlan(input())
    assert.strictEqual(built.plan.version, 'bench-effects-plan/3')
    assert.strictEqual(built.plan.build, STAGE_EFFECTS_BUILD)
    assert.strictEqual(built.plan.capability, STAGE_EFFECTS_CAPABILITY)
    assert.strictEqual(built.plan.manifestDigest, effectsManifestDigestFor('bench-effects-plan/3'))
    assert.notStrictEqual(
      effectsManifestDigestFor('bench-effects-plan/3'),
      effectsManifestDigestFor('bench-effects-plan/2'),
    )
    assert.strictEqual(built.bytes.toString('utf8'), canonical(built.plan))
    assert.deepEqual(built.digest, sha256(built.bytes))
    assert.deepEqual(decodeEffectsPlan(built.bytes, built.digest), built.plan)
  })

  test('the new effects carry the value they expect to be missing and the Part they change', () => {
    const plan = buildStageEffectsPlan(input()).plan
    const [image, datasheet, create, update] = plan.effects
    assert.deepEqual(
      plan.effects.map((effect) => effect.kind),
      ['part_image', 'datasheet_fill', 'parameter_fill', 'parameter_fill'],
    )
    assert.strictEqual(image.operationKey, partImageKey(plan.partImages![0]))
    assert.strictEqual(image.input.part, '144')
    assert.strictEqual(image.input.expected, 'no_image')
    assert.strictEqual(datasheet.operationKey, gapsFillKey(plan.gapsFills![0]))
    assert.strictEqual(datasheet.input.comment, 'Datasheet')
    assert.strictEqual(datasheet.input.expected, 'no_datasheet')
    assert.strictEqual(datasheet.input.media_type, 'application/pdf')
    assert.strictEqual(create.input.mode, 'create')
    assert.strictEqual(create.input.expected, 'no_row')
    assert.strictEqual(create.input.data, '4.7 kΩ')
    assert.strictEqual(update.input.mode, 'update')
    assert.strictEqual(update.input.parameter, '5501')
    assert.strictEqual(update.input.expected, 'empty_value')
    for (const effect of plan.effects) {
      assert.deepEqual(effect.dependencies, [], 'fills on an existing Part need no earlier effect')
    }
  })

  test('a Part image on a Part created in the same run depends on its create', () => {
    const base = input()
    const subject = randomUUID()
    const category = {
      observation_id: randomUUID(),
      target_context_id: base.contextId,
      model: 'category' as const,
      pk: '81',
    }
    const spec = {
      name: 'New crystal',
      category,
      parameters: [],
      manufacturer: null,
      supplier: null,
      tags: [],
    }
    const createKey = logicalEffectKey(subject, 'create_part')
    const plan = buildStageEffectsPlan({
      ...base,
      parts: [{ subjectId: subject, spec, specDigest: partSpecDigest(spec), prior: null }],
      operations: [{ ...base.operations[0], part: null, partOperationKey: createKey }],
      partImages: [
        { ...base.partImages[0], partSubjectId: subject, part: null, partOperationKey: createKey },
      ],
      gapsFills: [],
    }).plan
    const image = plan.effects.find((effect) => effect.kind === 'part_image')!
    assert.deepEqual(image.dependencies, [createKey])
    assert.strictEqual(image.input.part, '')
    assert.strictEqual(plan.effects[0].kind, 'create_part', 'the create comes before its image')
  })

  test('a /3 plan keeps the /2 record effects and a new location consumed by stock', () => {
    const base = input()
    const draft = randomUUID()
    const spec = { name: 'Shelf C', description: '', parent: '12' }
    const plan = buildStageEffectsPlan({
      ...base,
      locations: [{ draftId: draft, spec, specDigest: recordSpecDigest(spec), prior: null }],
      operations: [
        { ...base.operations[0], location: null, locationOperationKey: locationCreateKey(draft) },
      ],
      partImages: [],
      gapsFills: [],
    }).plan
    assert.deepEqual(
      plan.effects.map((effect) => effect.kind),
      ['create_location'],
    )
  })

  test('eight stock attachments on one stock operation are accepted and a ninth is refused', () => {
    const base = input()
    const stockKey = base.operations[0].operationKey
    const images = Array.from({ length: MAX_STOCK_ATTACHMENTS_PER_STOCK + 1 }, (_, index) =>
      version('image/png', (index + 1).toString(16)),
    )
    const eight = {
      ...base,
      evidence: [...base.evidence.slice(0, 2), ...images.slice(0, 8)],
      attachments: images.slice(0, 8).map((image) => stockAttachment(image, stockKey)),
    }
    assert.strictEqual(MAX_STOCK_ATTACHMENTS_PER_STOCK, 8)
    assert.strictEqual(buildStageEffectsPlan(eight).plan.attachments.length, 8)
    assert.throws(
      () =>
        buildStageEffectsPlan({
          ...eight,
          evidence: [...eight.evidence, images[8]],
          attachments: [...eight.attachments, stockAttachment(images[8], stockKey)],
        }),
      /stock_attachment_limit/,
    )
  })

  test('a /3 plan holds more than ten stock attachments across its stock and keeps the 64-version cap', () => {
    const base = input()
    const operations = [0, 1].map(() => {
      const contribution = randomUUID()
      return {
        ...base.operations[0],
        operationKey: randomUUID(),
        contributionKey: contribution,
        barcode: contributionBarcode(ORIGINAL, contribution),
      }
    })
    const images = Array.from({ length: 6 }, (_, index) => version('image/png', String(index)))
    const attachments = operations.flatMap((operation) =>
      images.map((image) => stockAttachment(image, operation.operationKey)),
    )
    const plan = buildStageEffectsPlan({
      ...base,
      operations,
      evidence: [...base.evidence.slice(0, 2), ...images],
      attachments,
    }).plan
    assert.strictEqual(plan.attachments.length, 12)
    const tooMany = Array.from({ length: 63 }, (_, index) =>
      version('image/png', index.toString(36)),
    ).map((item, index) => ({
      ...item,
      blobDigest: sha256(Buffer.from(String(index))).toString('hex'),
    }))
    for (const item of tooMany) {
      item.originalDigest = item.blobDigest
    }
    assert.throws(
      () => buildStageEffectsPlan({ ...base, evidence: [...base.evidence, ...tooMany] }),
      /invalid_effects_media/,
    )
  })

  test('a /3 plan refuses a second image or fill for one Part field and fills on unconsumed Parts', () => {
    const base = input()
    const [image] = base.partImages
    const datasheet = base.gapsFills[0] as DatasheetFill
    const create = base.gapsFills[1] as ParameterFill
    const cases: [StageEffectsPlanInput, RegExp][] = [
      [
        { ...base, partImages: [image, { ...image, partSubjectId: randomUUID() }] },
        /duplicate_part_image/,
      ],
      [
        { ...base, gapsFills: [datasheet, { ...datasheet, artifactKey: randomUUID() }] },
        /duplicate_gaps_fill/,
      ],
      [{ ...base, gapsFills: [create, { ...create, value: '10 kΩ' }] }, /duplicate_gaps_fill/],
      [{ ...base, partImages: [{ ...image, part: '145' }] }, /unselected_part_image/],
      [{ ...base, gapsFills: [{ ...create, part: '145' }] }, /unselected_gaps_fill/],
      [
        { ...base, partImages: [{ ...image, expected: { image: 'x' } as never }] },
        /invalid_part_image/,
      ],
      [{ ...base, partImages: [{ ...image, version: base.evidence[1] }] }, /invalid_part_image/],
      [{ ...base, gapsFills: [{ ...datasheet, version: base.evidence[0] }] }, /invalid_gaps_fill/],
      [
        {
          ...base,
          gapsFills: [{ ...create, expected: { row: '5501', data: 'filled' } as never }],
        },
        /invalid_gaps_fill/,
      ],
      [{ ...base, evidence: base.evidence.slice(1) }, /stage_effect_evidence_missing/],
      [{ ...base, mediaConfigured: false }, /unconfigured_approved_media/],
    ]
    for (const [value, error] of cases) {
      assert.throws(() => buildStageEffectsPlan(value), error)
    }
  })

  test('earlier readers refuse /3 bytes and /2 plans cannot carry the new fields', () => {
    const plan = buildStageEffectsPlan(input()).plan
    assert.throws(
      () => decode({ ...plan, version: 'bench-effects-plan/2' }),
      /invalid_effects_plan|unsupported_effects_plan/,
    )
    assert.throws(
      () =>
        decode({
          ...plan,
          version: 'bench-effects-plan/2',
          build: RECORD_EFFECTS_BUILD,
          capability: RECORD_EFFECTS_CAPABILITY,
          manifestDigest: effectsManifestDigestFor('bench-effects-plan/2'),
        }),
      /invalid_effects_plan/,
    )
    assert.throws(
      () => decode({ ...plan, build: RECORD_EFFECTS_BUILD }),
      /unsupported_effects_plan/,
    )
    assert.throws(
      () => decode({ ...plan, effects: plan.effects.slice(1) }),
      /effect_index_mismatch/,
    )
    assert.throws(
      () =>
        decode({
          ...plan,
          effects: [
            { ...plan.effects[0], input: { ...plan.effects[0].input, expected: 'anything' } },
            ...plan.effects.slice(1),
          ],
        }),
      /effect_index_mismatch/,
    )
  })

  test('manual preview, run and workspace contracts represent the third capability and more than ten attachments', () => {
    const attachment = {
      artifact_key: randomUUID(),
      lot_id: randomUUID(),
      lot_label: 'Packet A',
      version_id: randomUUID(),
      blob_sha256: 'a'.repeat(64),
      byte_size: '68',
      kind: 'original',
      certainty: 'confirmed',
      remote_pk: '14001',
      verification: null,
      recovery_action: null,
    }
    const run = {
      run_id: randomUUID(),
      approval_id: randomUUID(),
      preparation_id: randomUUID(),
      batch_id: randomUUID(),
      revision: '3',
      round_number: '1',
      state: 'settled_complete',
      effect_certainty: 'confirmed',
      confirmed_stock_ids: ['7101'],
      attributed_stock_ids: ['7101'],
      cancellation_requested: false,
      dispatch_state: 'finished',
      operations: [],
      attachments: Array.from({ length: 16 }, () => ({
        ...attachment,
        artifact_key: randomUUID(),
      })),
      supported_effects: [
        {
          operation_key: randomUUID(),
          part_subject_id: randomUUID(),
          kind: 'part_image',
          label: 'Set the Part image',
          dependencies: [],
          inputs: {},
          certainty: 'none',
          remote_pks: [],
          verification: null,
          recovery_action: null,
          conflict: 'image_present',
        },
        {
          operation_key: randomUUID(),
          part_subject_id: randomUUID(),
          kind: 'datasheet_fill',
          label: 'Add the datasheet to the Part',
          dependencies: [],
          inputs: {},
          certainty: 'unknown',
          remote_pks: [],
          verification: null,
          recovery_action: null,
          effect_answers: {
            lost: {
              not_made_from: '2026-09-01T00:05:00.000Z',
              not_made_ready: true,
              matching_stock: [],
              stock_unread: false,
            },
            check: null,
          },
        },
      ],
      cursor: { stream_id: randomUUID(), sequence: '9' },
    }
    validate('ManualRun', run)
    assert.throws(
      () =>
        validate('ManualRun', {
          ...run,
          attachments: Array.from({ length: 81 }, () => attachment),
        }),
      /invalid_contract/,
    )
    validate('ManualActivity', {
      runs: [{ batch_id: run.batch_id, run_id: run.run_id, state: run.state }],
      truncated: false,
    })
  })
})
