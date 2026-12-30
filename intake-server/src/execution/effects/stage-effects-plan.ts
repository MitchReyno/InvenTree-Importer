import { canonical } from '@invimport/contracts/json'
import { sha256 } from '#/db/authority.ts'
import type { AttachmentOperation, MediaPlanEvidence } from '#/execution/media-plan.ts'
import {
  partTransferEffects,
  type PartTransfer,
} from '#/execution/attachments/part-attachment-plan.ts'
import { catalogueCreates, type CatalogueBinding } from './catalogue-plan.ts'
import { effectsManifestDigestFor } from './effects-capability.ts'
import { existingPartEffects, type ExistingPartChange } from './existing-part-changes.ts'
import {
  manufacturerDatasheetEffects,
  type ManufacturerDatasheet,
} from './manufacturer-datasheets.ts'
import {
  EFFECTS_VERSIONS,
  FIFTH_EFFECTS_VERSION,
  STAGE_EFFECTS_BUILD,
  STAGE_EFFECTS_CAPABILITY,
  decodeEffectsPlan,
  effectsPlanManifestDigest,
  effectsVersionFor,
  partEffects,
  recordEffects,
  type CompanyBinding,
  type EffectsPlan,
  type EffectsStockOperation,
  type LocationBinding,
  type PartBinding,
  type RealServerCapability,
} from './effects-plan.ts'
import {
  orderEffects,
  placeholderEffects,
  receivedLots,
  type PurchaseOrderPlan,
} from './purchase-order-plan.ts'
import { stageEffects, type GapsFill, type PartImageBinding } from './stage-effects-scope.ts'
import { stockSteps } from './stock-steps.ts'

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
 * their stock images, and the lots' Part images and gaps fills. Every media version a Part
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
  /**
   * `/5` only: the drafts its Parts and their changes use, in creation order (`orderedCatalogue`).
   */
  catalogue?: CatalogueBinding[]
  /** `/5` only: what changes on the existing Parts its stock lines use. */
  existingPartChanges?: ExistingPartChange[]
  /** `/5` only: the datasheets its Parts' manufacturer parts get. */
  manufacturerDatasheets?: ManufacturerDatasheet[]
  /** `/5` only: the basis of its provenance files. None was kept for a plan that leaves it out. */
  recordFiles?: EffectsPlan['recordFiles']
  /** `/5` only, and only for a batch that asks for one. */
  purchaseOrder?: PurchaseOrderPlan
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
      ...input.parts.flatMap((part) => partEffects(part)),
      ...partTransferEffects(input.partAttachments),
      ...stageEffects(input.partImages, input.gapsFills),
    ],
  }
  const bytes = Buffer.from(canonical(plan))
  const digest = sha256(bytes)
  return { plan: decodeEffectsPlan(bytes, digest), bytes, digest }
}

/**
 * Builds `/4` or `/5` bytes from the same input, as the capability's version: the `/3` scope plus
 * the steps each stock line derives. A `/5` line also holds its details and tags, and a `/5` plan its
 * purchase order.
 */
export function buildRealServerPlan(
  input: StageEffectsPlanInput,
  capability: RealServerCapability,
) {
  const version = effectsVersionFor(capability)
  const fifth = version === FIFTH_EFFECTS_VERSION
  const {
    catalogue = [],
    existingPartChanges = [],
    manufacturerDatasheets = [],
    recordFiles = { basisDigest: sha256('').toString('hex') },
    // Left out rather than null: a plan without an order says nothing of one.
    purchaseOrder,
    ...fields
  } = input
  const partAttachments = input.partAttachments.map((transfer) =>
    fifth ? { ...transfer, comment: transfer.comment ?? null } : transfer,
  )
  const operations = input.operations.map(({ details, tags, ...operation }) => ({
    ...operation,
    locationOperationKey: operation.locationOperationKey ?? null,
    ...(fifth ? { details: details ?? {}, tags: tags ?? [] } : {}),
  }))
  const plan: EffectsPlan = {
    ...fields,
    ...(fifth ? { catalogue, existingPartChanges, manufacturerDatasheets, recordFiles } : {}),
    ...(purchaseOrder ? { purchaseOrder } : {}),
    partAttachments,
    version,
    build: EFFECTS_VERSIONS[version].build,
    capability,
    manifestDigest: effectsPlanManifestDigest(version, capability),
    operations,
    effects: [
      ...recordEffects(input.locations, input.companies),
      ...catalogueCreates(catalogue),
      ...input.parts.flatMap((part) => partEffects(part, catalogue, input.companies)),
      ...(purchaseOrder ? placeholderEffects(purchaseOrder, input) : []),
      ...partTransferEffects(partAttachments),
      ...stageEffects(input.partImages, input.gapsFills),
      ...existingPartEffects(existingPartChanges, catalogue, input.companies),
      ...manufacturerDatasheetEffects(manufacturerDatasheets),
      ...(purchaseOrder ? orderEffects(purchaseOrder, { ...input, operations }) : []),
      ...stockSteps(operations, input.attachments, receivedLots(purchaseOrder)),
    ],
  }
  const bytes = Buffer.from(canonical(plan))
  const digest = sha256(bytes)
  return { plan: decodeEffectsPlan(bytes, digest), bytes, digest }
}
