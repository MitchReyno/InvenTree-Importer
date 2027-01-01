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
  EFFECTS_BUILD,
  EFFECTS_VERSION,
  decodeEffectsPlan,
  partEffects,
  recordEffects,
  type CompanyBinding,
  type EffectsPlan,
  type EffectsStockOperation,
  type LocationBinding,
  type PartBinding,
  type EffectsCapability,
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

/** A stock line, whose details and tags may be left out for none. */
type PlannedLine = Omit<EffectsStockOperation, 'details' | 'tags'> &
  Partial<Pick<EffectsStockOperation, 'details' | 'tags'>>

/**
 * Everything a plan holds apart from what the version derives (version, build, capability,
 * manifest digest and the effect index). Preparation fills it from Review material:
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
  operations: PlannedLine[]
  evidence: MediaPlanEvidence[]
  /** Up to eight stock attachments per stock line, each a distinct version. */
  attachments: AttachmentOperation[]
  partImages: PartImageBinding[]
  gapsFills: GapsFill[]
  /**
   * The drafts its Parts and their changes use, in creation order (`orderedCatalogue`).
   */
  catalogue?: CatalogueBinding[]
  /** What changes on the existing Parts its stock lines use. */
  existingPartChanges?: ExistingPartChange[]
  /** The datasheets its Parts' manufacturer parts get. */
  manufacturerDatasheets?: ManufacturerDatasheet[]
  /** The basis of its provenance files; a plan that leaves it out names an empty one. */
  recordFiles?: EffectsPlan['recordFiles']
  /** Only for a batch that asks for one. */
  purchaseOrder?: PurchaseOrderPlan
}

/**
 * Builds the server-encoded plan bytes and checks them with the same decoder approval and apply
 * use, so a builder mistake fails here rather than at reservation.
 */
export function buildRealServerPlan(input: StageEffectsPlanInput, capability: EffectsCapability) {
  const {
    catalogue = [],
    existingPartChanges = [],
    manufacturerDatasheets = [],
    recordFiles = { basisDigest: sha256('').toString('hex') },
    // Left out rather than null: a plan without an order says nothing of one.
    purchaseOrder,
    partAttachments,
    ...fields
  } = input
  const operations = input.operations.map(({ details = {}, tags = [], ...operation }) => ({
    ...operation,
    locationOperationKey: operation.locationOperationKey ?? null,
    details,
    tags,
  }))
  const plan: EffectsPlan = {
    ...fields,
    catalogue,
    existingPartChanges,
    manufacturerDatasheets,
    recordFiles,
    ...(purchaseOrder ? { purchaseOrder } : {}),
    partAttachments,
    version: EFFECTS_VERSION,
    build: EFFECTS_BUILD,
    capability,
    manifestDigest: effectsManifestDigestFor(capability),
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
