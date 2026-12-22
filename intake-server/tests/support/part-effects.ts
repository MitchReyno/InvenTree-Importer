import { randomUUID } from 'node:crypto'
import { partTransferKey, type PartTransfer } from '#/execution/attachments/part-attachment-plan.ts'
import {
  gapsFillKey,
  partImageKey,
  type StageEffectsPlanInput,
} from '#/execution/effects/stage-effects-plan.ts'
import { fourthEffectsFixture } from './fourth-effects.ts'
import { stageEffectsFixture } from './stage-effects.ts'

/** The existing Part whose effects are left unknown before someone deletes it. */
export const PART = '144'

export const PART_EFFECT_KINDS = [
  'part_attachment',
  'datasheet_fill',
  'part_image',
  'parameter_fill',
  'parameter_create',
] as const
export type PartEffectKind = (typeof PART_EFFECT_KINDS)[number]
export type PartEffectsVersion = 3 | 4

/** Answers that don't say the record read was deleted (`detailReadFault`). */
const UNPROVING = [
  'unauthorized',
  'forbidden',
  'unavailable',
  'lost',
  'proxy_missing',
  'other_model',
  'unknown_route',
] as const
export const UNPROVING_PART_READS = UNPROVING.map((answer) => `part_read_${answer}`)
/** The same answers to the read of the effect's own attachment or parameter. */
export const UNPROVING_OWN_READS = UNPROVING.map((answer) => `own_read_${answer}`)

/** The record of its own an effect makes or fills; a Part image is a field of the Part. */
export function ownModel(kind: string): 'attachment' | 'parameter' | null {
  if (kind === 'part_image') {
    return null
  }
  return kind === 'parameter_fill' || kind === 'parameter_create' ? 'parameter' : 'attachment'
}

/** A `/3` or `/4` fixture with an existing Part that has one empty parameter row and no image. */
export async function partEffectsFixture(version: PartEffectsVersion) {
  const f = version === 3 ? await stageEffectsFixture() : await fourthEffectsFixture()
  await f.fixture.fake.seedMatch({
    // The `/4` fixture seeds the Part itself.
    parts: version === 3 ? [{ pk: Number(PART), name: 'RES-0144', image: null }] : [],
    parameters: [{ pk: 5501, model_type: 'part', model_id: Number(PART), template: 202, data: '' }],
  })
  return f
}

export type PartEffects = Awaited<ReturnType<typeof partEffectsFixture>>

/**
 * One effect of `kind` on the existing Part: the plan fields it needs, its key, and the fault that
 * leaves it unknown with its PK retained.
 */
export async function partEffect(
  f: PartEffects,
  version: PartEffectsVersion,
  kind: PartEffectKind,
): Promise<{ plan: Partial<StageEffectsPlanInput>; key: string; uncertain: string }> {
  const target = { partSubjectId: f.capture.partId, part: PART }
  const wrongFile = version === 3 ? 'part_attachment_wrong_content' : 'attachment_wrong_bytes'
  if (kind === 'parameter_fill') {
    const fill = {
      kind: 'parameter' as const,
      ...target,
      template: '202',
      value: '1%',
      expected: { row: '5501', data: '' as const },
    }
    return { plan: { gapsFills: [fill] }, key: gapsFillKey(fill), uncertain: 'parameter_fill_drop' }
  }
  if (kind === 'parameter_create') {
    const fill = {
      kind: 'parameter' as const,
      ...target,
      template: '201',
      value: '10k',
      expected: { row: null },
    }
    return { plan: { gapsFills: [fill] }, key: gapsFillKey(fill), uncertain: 'parameter_malformed' }
  }
  if (kind === 'part_image') {
    const evidence = await f.seedVersion('image/png', Buffer.from('synthetic Part image'))
    const image = {
      ...target,
      partOperationKey: null,
      version: evidence,
      expected: { image: null },
    }
    return {
      plan: { evidence: [evidence], partImages: [image] },
      key: partImageKey(image),
      uncertain: 'part_image_wrong_content',
    }
  }
  const evidence = await f.seedVersion(
    'application/pdf',
    Buffer.from(`%PDF-1.7\n% RES-0144 ${kind}\n%%EOF\n`),
  )
  if (kind === 'datasheet_fill') {
    const fill = {
      kind: 'datasheet' as const,
      ...target,
      artifactKey: randomUUID(),
      version: evidence,
      expected: { datasheet: null },
    }
    return {
      plan: { evidence: [evidence], gapsFills: [fill] },
      key: gapsFillKey(fill),
      uncertain: wrongFile,
    }
  }
  const transfer: PartTransfer = {
    ...target,
    artifactKey: randomUUID(),
    destinationKey: `existing:${PART}`,
    partOperationKey: null,
    version: evidence,
    prior: null,
  }
  return {
    plan: { evidence: [evidence], partAttachments: [transfer] },
    key: partTransferKey(transfer),
    uncertain: wrongFile,
  }
}
