import { DATASHEET_COMMENT } from '#/inventory/datasheet.ts'
import { canonical } from '@invimport/contracts/json'
import { id, pk } from '#/execution/plan.ts'
import { validateEvidence, type MediaPlanEvidence } from '#/execution/media-plan.ts'
import { logicalEffectKey, planRecord } from './effects-keys.ts'
import type { EffectOperation } from './effects-plan.ts'

/**
 * `bench-effects-plan/3`'s new effects: a Part image, and gaps fills (a datasheet attachment or
 * a key parameter) on an existing Part. Each carries the value it expects to be missing; the
 * executor re-reads it just before the write and records a conflict when it is no longer empty.
 */
export type StageEffectKind = 'part_image' | 'datasheet_fill' | 'parameter_fill'

export const STAGE_EFFECT_KINDS: readonly StageEffectKind[] = [
  'part_image',
  'datasheet_fill',
  'parameter_fill',
]

/** `/3` attaches up to this many stock images to one stock line; earlier versions one. */
export const MAX_STOCK_ATTACHMENTS_PER_STOCK = 8
/** One Part image per target Part, and a target Part per stock line at most. */
export const MAX_PART_IMAGES = 10
export const MAX_GAPS_FILLS = 32
/** The comment the importer gives a datasheet attachment; the fill adds the same. */
export { DATASHEET_COMMENT }
const PARAMETER_VALUE_MAX = 256

export interface PartImageBinding {
  partSubjectId: string
  /** An existing Part's PK, or null for a Part this run creates (`partOperationKey`). */
  part: string | null
  partOperationKey: string | null
  version: MediaPlanEvidence
  expected: { image: null }
}

export interface DatasheetFill {
  kind: 'datasheet'
  partSubjectId: string
  part: string
  artifactKey: string
  /** A retained PDF; it becomes a Part attachment commented "Datasheet". The Part's link stays. */
  version: MediaPlanEvidence
  expected: { datasheet: null }
}

export interface ParameterFill {
  kind: 'parameter'
  partSubjectId: string
  part: string
  template: string
  value: string
  /** No row for the template (a create), or an existing row whose value is empty (an update). */
  expected: { row: null } | { row: string; data: '' }
}

export type GapsFill = DatasheetFill | ParameterFill

export function partImageKey(
  binding: Pick<PartImageBinding, 'partSubjectId' | 'part' | 'partOperationKey'>,
) {
  return logicalEffectKey(
    binding.partSubjectId,
    'part_image',
    binding.part ?? binding.partOperationKey ?? '',
  )
}

export function gapsFillKey(fill: GapsFill) {
  if (fill.kind === 'datasheet') {
    return logicalEffectKey(fill.partSubjectId, 'datasheet_fill', fill.part)
  }
  return logicalEffectKey(fill.partSubjectId, 'parameter_fill', `${fill.part}:${fill.template}`)
}

/** Effects follow the Part and record creates they depend on, and precede every stock line. */
export function stageEffects(
  partImages: readonly PartImageBinding[],
  gapsFills: readonly GapsFill[],
): EffectOperation[] {
  return [
    ...partImages.map((binding) => ({
      operationKey: partImageKey(binding),
      partSubjectId: binding.partSubjectId,
      kind: 'part_image' as const,
      dependencies: binding.partOperationKey ? [binding.partOperationKey] : [],
      input: {
        part: binding.part ?? '',
        version_id: binding.version.versionId,
        blob_sha256: binding.version.blobDigest,
        byte_size: binding.version.byteSize,
        media_type: binding.version.mediaType,
        expected: 'no_image',
      },
    })),
    ...gapsFills.map((fill): EffectOperation => {
      if (fill.kind === 'datasheet') {
        return {
          operationKey: gapsFillKey(fill),
          partSubjectId: fill.partSubjectId,
          kind: 'datasheet_fill' as const,
          dependencies: [],
          input: {
            part: fill.part,
            artifact_key: fill.artifactKey,
            version_id: fill.version.versionId,
            blob_sha256: fill.version.blobDigest,
            byte_size: fill.version.byteSize,
            media_type: fill.version.mediaType,
            comment: DATASHEET_COMMENT,
            expected: 'no_datasheet',
          },
        }
      }
      const update = fill.expected.row !== null
      return {
        operationKey: gapsFillKey(fill),
        partSubjectId: fill.partSubjectId,
        kind: 'parameter_fill' as const,
        dependencies: [],
        input: {
          part: fill.part,
          template: fill.template,
          data: fill.value,
          mode: update ? 'update' : 'create',
          parameter: fill.expected.row ?? '',
          expected: update ? 'empty_value' : 'no_row',
        },
      }
    }),
  ]
}

interface StageScopeContext {
  versions: Map<string, MediaPlanEvidence>
  parts: readonly { subjectId: string; prior: unknown }[]
  operations: readonly { part: string | null; partOperationKey: string | null }[]
}

function retained(version: MediaPlanEvidence, context: StageScopeContext) {
  const sealed = context.versions.get(version.versionId)
  if (!sealed || canonical(sealed) !== canonical(version)) {
    throw new Error('stage_effect_evidence_missing')
  }
}

function decodePartImage(item: unknown, context: StageScopeContext, targets: Set<string>) {
  const binding = planRecord(item, [
    'partSubjectId',
    'part',
    'partOperationKey',
    'version',
    'expected',
  ])
  id(binding.partSubjectId)
  const version = validateEvidence(binding.version)
  if (
    (version.mediaType !== 'image/png' && version.mediaType !== 'image/jpeg') ||
    canonical(binding.expected) !== canonical({ image: null })
  ) {
    throw new Error('invalid_part_image')
  }
  retained(version, context)
  let target: string
  if (binding.part === null) {
    id(binding.partOperationKey)
    const created = context.parts.some(
      (part) =>
        part.prior === null &&
        part.subjectId === binding.partSubjectId &&
        logicalEffectKey(part.subjectId, 'create_part') === binding.partOperationKey,
    )
    if (!created) {
      throw new Error('part_image_output_missing')
    }
    target = binding.partOperationKey as string
  } else {
    pk(binding.part)
    if (binding.partOperationKey !== null) {
      throw new Error('ambiguous_part_image_identity')
    }
    target = binding.part as string
  }
  const consumed = context.operations.some((operation) =>
    binding.part === null
      ? operation.partOperationKey === binding.partOperationKey
      : operation.part === binding.part,
  )
  if (!consumed) {
    throw new Error('unselected_part_image')
  }
  if (targets.has(target)) {
    throw new Error('duplicate_part_image')
  }
  targets.add(target)
  return binding as unknown as PartImageBinding
}

function decodeGapsFill(item: unknown, context: StageScopeContext, fields: Set<string>) {
  const kind = (item as Record<string, unknown> | null)?.kind
  let fill: GapsFill
  let field: string
  if (kind === 'datasheet') {
    const value = planRecord(item, [
      'kind',
      'partSubjectId',
      'part',
      'artifactKey',
      'version',
      'expected',
    ])
    id(value.artifactKey)
    const version = validateEvidence(value.version)
    if (
      version.mediaType !== 'application/pdf' ||
      canonical(value.expected) !== canonical({ datasheet: null })
    ) {
      throw new Error('invalid_gaps_fill')
    }
    retained(version, context)
    fill = value as unknown as DatasheetFill
    field = 'datasheet'
  } else if (kind === 'parameter') {
    const value = planRecord(item, [
      'kind',
      'partSubjectId',
      'part',
      'template',
      'value',
      'expected',
    ])
    pk(value.template)
    const text = value.value
    const expected = value.expected as Record<string, unknown> | null
    const expectsNoRow = canonical(expected) === canonical({ row: null })
    const expectsEmpty =
      !!expected &&
      typeof expected === 'object' &&
      Object.keys(expected).sort().join(',') === 'data,row' &&
      expected.data === ''
    if (expectsEmpty) {
      pk(expected.row)
    }
    if (
      typeof text !== 'string' ||
      !text.trim() ||
      [...text].length > PARAMETER_VALUE_MAX ||
      /[\x00-\x1f\x7f]/.test(text) ||
      (!expectsNoRow && !expectsEmpty)
    ) {
      throw new Error('invalid_gaps_fill')
    }
    fill = value as unknown as ParameterFill
    field = `parameter:${String(value.template)}`
  } else {
    throw new Error('invalid_gaps_fill')
  }
  id(fill.partSubjectId)
  pk(fill.part)
  if (!context.operations.some((operation) => operation.part === fill.part)) {
    throw new Error('unselected_gaps_fill')
  }
  const identity = `${fill.part}:${field}`
  if (fields.has(identity)) {
    throw new Error('duplicate_gaps_fill')
  }
  fields.add(identity)
  return fill
}

/** Validates `/3`'s Part images and gaps fills against the plan's evidence, Parts and stock. */
export function decodeStageScope(
  value: { partImages: unknown; gapsFills: unknown },
  context: StageScopeContext,
) {
  if (
    !Array.isArray(value.partImages) ||
    value.partImages.length > MAX_PART_IMAGES ||
    !Array.isArray(value.gapsFills) ||
    value.gapsFills.length > MAX_GAPS_FILLS
  ) {
    throw new Error('invalid_effects_scope')
  }
  const targets = new Set<string>()
  const fields = new Set<string>()
  return {
    partImages: value.partImages.map((item) => decodePartImage(item, context, targets)),
    gapsFills: value.gapsFills.map((item) => decodeGapsFill(item, context, fields)),
  }
}
