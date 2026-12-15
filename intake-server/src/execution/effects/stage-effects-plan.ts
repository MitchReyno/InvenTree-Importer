import { canonical } from '@invimport/contracts/json'

import { sha256 } from '#/db/authority.ts'
import {
  partTransferEffects,
  type PartTransfer,
} from '#/execution/attachments/part-attachment-plan.ts'
import type { AttachmentOperation, MediaPlanEvidence } from '#/execution/media-plan.ts'

import { effectsManifestDigestFor } from './effects-capability.ts'
import {
  decodeEffectsPlan,
  effectsPlanManifestDigest,
  FOURTH_EFFECTS_BUILD,
  FOURTH_EFFECTS_VERSION,
  partEffects,
  recordEffects,
  STAGE_EFFECTS_BUILD,
  STAGE_EFFECTS_CAPABILITY,
  type CompanyBinding,
  type DESIGNATED_EFFECTS_CAPABILITY,
  type EffectsPlan,
  type EffectsStockOperation,
  type LocationBinding,
  type OWNED_FOURTH_EFFECTS_CAPABILITY,
  type PartBinding,
} from './effects-plan.ts'
import { fourthEffects } from './fourth-effects-scope.ts'
import { stageEffects, type GapsFill, type PartImageBinding } from './stage-effects-scope.ts'

export {
  MAX_STOCK_ATTACHMENTS_PER_STOCK,
  gapsFillKey,
  partImageKey,
  type DatasheetFill,
  type GapsFill,
  type ParameterFill,
  type PartImageBinding,
} from './stage-effects-scope.ts'

/**
 * Everything a `bench-effects-plan/3` holds apart from what the version derives (version, build,
 * capability, manifest digest and the effect index). Preparation fills it from Review material:
 * the deployment binding, the retained source, typed Part and record bindings, stock lines with
 * their stock images, and the `/7` lots' Part images and gaps fills. Every media version a Part
 * image, datasheet or attachment names must also be in `evidence`.
 */
export interface StageEffectsPlanInput {
  deploymentId: string
  targetId: string
  contextId: string
  epoch: string
  continuity: string
  sourceId: string
  originalSourceKey: string
  mediaConfigured: boolean
  mediaInputsDigest: string
  parts: PartBinding[]
  partAttachments: PartTransfer[]
  locations: LocationBinding[]
  companies: CompanyBinding[]
  /** Stock lines; `locationOperationKey` names a new location created earlier in the run. */
  operations: EffectsStockOperation[]
  evidence: MediaPlanEvidence[]
  /** Up to eight stock attachments per stock line, each a distinct version. */
  attachments: AttachmentOperation[]
  partImages: PartImageBinding[]
  gapsFills: GapsFill[]
}

/**
 * Builds the server-encoded `/3` plan bytes and checks them with the same decoder approval and
 * apply use, so a builder mistake fails here rather than at reservation.
 */
export function buildStageEffectsPlan(input: StageEffectsPlanInput) {
  const plan: EffectsPlan = {
    ...input,
    version: 'bench-effects-plan/3',
    build: STAGE_EFFECTS_BUILD,
    capability: STAGE_EFFECTS_CAPABILITY,
    manifestDigest: effectsManifestDigestFor('bench-effects-plan/3'),
    operations: input.operations.map((operation) => ({
      ...operation,
      locationOperationKey: operation.locationOperationKey ?? null,
    })),
    effects: [
      ...recordEffects(input.locations, input.companies),
      ...input.parts.flatMap(partEffects),
      ...partTransferEffects(input.partAttachments),
      ...stageEffects(input.partImages, input.gapsFills),
    ],
  }
  const bytes = Buffer.from(canonical(plan))
  const digest = sha256(bytes)
  return { plan: decodeEffectsPlan(bytes, digest), bytes, digest }
}

/**
 * Builds `bench-effects-plan/4` bytes from the same input under either `/4` capability: the `/3`
 * scope plus each stock line's barcode link and its stock attachments as effects.
 */
export function buildFourthEffectsPlan(
  input: StageEffectsPlanInput,
  capability: typeof OWNED_FOURTH_EFFECTS_CAPABILITY | typeof DESIGNATED_EFFECTS_CAPABILITY,
) {
  const operations = input.operations.map((operation) => ({
    ...operation,
    locationOperationKey: operation.locationOperationKey ?? null,
  }))
  const plan: EffectsPlan = {
    ...input,
    version: FOURTH_EFFECTS_VERSION,
    build: FOURTH_EFFECTS_BUILD,
    capability,
    manifestDigest: effectsPlanManifestDigest(FOURTH_EFFECTS_VERSION, capability),
    operations,
    effects: [
      ...recordEffects(input.locations, input.companies),
      ...input.parts.flatMap(partEffects),
      ...partTransferEffects(input.partAttachments),
      ...stageEffects(input.partImages, input.gapsFills),
      ...fourthEffects(operations, input.attachments),
    ],
  }
  const bytes = Buffer.from(canonical(plan))
  const digest = sha256(bytes)
  return { plan: decodeEffectsPlan(bytes, digest), bytes, digest }
}
