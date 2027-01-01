import {
  transferCommentsHold,
  partTransferEffects,
  partTransferKey,
  partDestinationKey,
  type PartTransfer,
} from '#/execution/attachments/part-attachment-plan.ts'
import { approvedTagNamesValid } from '#/inventory/tags.ts'
import {
  effectsCapable,
  effectsManifestDigestFor,
  type EffectsCapability,
} from './effects-capability.ts'
import { stockSteps, isStockStepKind, type StockStepKind } from './stock-steps.ts'
import { MAX_PART_FILES, Quantity, validate, type CapturePartSpecDto } from '@invimport/contracts'
import { canonical, strictJson } from '@invimport/contracts/json'
import { decodeStored, sha256, verifyBytes } from '#/digest.ts'
import { id, pk, contributionBarcode } from '#/execution/plan.ts'
import {
  validateEvidence,
  type MediaPlanEvidence,
  type AttachmentOperation,
} from '#/execution/media-plan.ts'
import {
  companyCreateKey,
  logicalEffectKey,
  planRecord as record,
  recordPrior,
  type RecordPrior,
} from './effects-keys.ts'
import {
  catalogueCreates,
  catalogueTarget,
  partCatalogueKeys,
  partSupplierDraftId,
  plannedReference,
  referenceInput,
  type CatalogueBinding,
  type CatalogueCreateKind,
  type DraftBinding,
} from './catalogue-plan.ts'
import { checkCatalogueUse, decodeCatalogue } from './catalogue-decode.ts'
import {
  changeDraftIds,
  changeSupplierDraftIds,
  checkExistingPartChanges,
  decodeExistingPartChanges,
  existingPartEffects,
  type ExistingPartChange,
  type ExistingPartChangeKind,
} from './existing-part-changes.ts'
import {
  decodeManufacturerDatasheets,
  manufacturerDatasheetEffects,
  type ManufacturerDatasheet,
} from './manufacturer-datasheets.ts'
import { EFFECTS_VERSION } from './effects-version.ts'
import {
  MAX_ORDER_STEPS,
  checkOrderLots,
  decodeOrderShape,
  isOrderStepKind,
  orderEffects,
  placeholderEffects,
  receivedLots,
  type OrderStepKind,
  type PurchaseOrderPlan,
} from './purchase-order-plan.ts'
import { checkStockLineDetails, type StockLineDetails } from './stock-line-details.ts'
import {
  MAX_STOCK_ATTACHMENTS_PER_STOCK,
  decodeStageScope,
  stageEffects,
  type GapsFill,
  type PartImageBinding,
  type StageEffectKind,
} from './stage-effects-scope.ts'

export {
  companyCreateKey,
  logicalEffectKey,
  EFFECTS_VERSION,
  effectsCapable,
  type EffectsCapability,
  type RecordPrior,
}

/** The plan's one build. The fake and a designated server each hold it under their own capability. */
export const EFFECTS_BUILD = 'bench-effects/5'
export const OWNED_EFFECTS_CAPABILITY = 'owned-fake-effects/5'
export const DESIGNATED_EFFECTS_CAPABILITY = 'inventree-effects/2'
export type EffectsBuild = typeof EFFECTS_BUILD
export type EffectKind =
  | 'create_part'
  | 'parameter'
  | 'manufacturer'
  | 'supplier'
  | 'part_attachment'
  | 'create_location'
  | 'create_company'
  | CatalogueCreateKind
  | StageEffectKind
  | ExistingPartChangeKind
  | 'manufacturer_datasheet'
  | OrderStepKind
  | StockStepKind

/** The catalogue effects a plan's budget counts; its stock lines' and order's steps are apart. */
export function catalogueEffects(plan: Pick<EffectsPlan, 'effects'>) {
  return plan.effects.filter(({ kind }) => !isStockStepKind(kind) && !isOrderStepKind(kind))
}

/** A new location's parent is an existing observed location, never another draft. */
export interface LocationSpec {
  name: string
  description: string
  parent: string | null
}
export interface LocationBinding {
  draftId: string
  spec: LocationSpec
  specDigest: string
  prior: RecordPrior | null
}
/** A new supplier; an optional logo is sent as the company image in the same create request. */
export interface CompanySpec {
  name: string
  description: string
  isManufacturer: boolean
  logo: MediaPlanEvidence | null
}
export interface CompanyBinding {
  draftId: string
  spec: CompanySpec
  specDigest: string
  prior: RecordPrior | null
  /** Parts name it and the batch's settings don't, so not every line came from it. */
  onlyForParts?: true
}
export interface PartBinding {
  subjectId: string
  /** It may name catalogue drafts; `catalogue` holds each. */
  spec: CapturePartSpecDto
  specDigest: string
  prior: RecordPrior | null
}
export interface EffectOperation {
  operationKey: string
  partSubjectId: string
  kind: EffectKind
  dependencies: string[]
  input: Record<string, string>
}
export interface EffectsStockOperation {
  operationKey: string
  contributionKey: string
  part: string | null
  partOperationKey: string | null
  location: string | null
  /** A new location created earlier in this run. */
  locationOperationKey: string | null
  quantity: string
  barcode: string
  /** What the create sends besides Part, quantity and location, and its note's text. */
  details: StockLineDetails
  /** The tags set after the link; none derives no step. */
  tags: string[]
}
export interface EffectsPlan {
  version: typeof EFFECTS_VERSION
  build: EffectsBuild
  capability: EffectsCapability
  deploymentId: string
  targetId: string
  contextId: string
  epoch: string
  continuity: string
  sourceId: string
  originalSourceKey: string
  mediaConfigured: boolean
  manifestDigest: string
  parts: PartBinding[]
  partAttachments: PartTransfer[]
  effects: EffectOperation[]
  operations: EffectsStockOperation[]
  evidence: MediaPlanEvidence[]
  attachments: AttachmentOperation[]
  mediaInputsDigest: string
  locations: LocationBinding[]
  companies: CompanyBinding[]
  partImages: PartImageBinding[]
  gapsFills: GapsFill[]
  /** The catalogue drafts its Parts use, each after the ones it names. */
  catalogue: CatalogueBinding[]
  existingPartChanges: ExistingPartChange[]
  /** Each datasheet, with the whole document it was cut from after it. */
  manufacturerDatasheets: ManufacturerDatasheet[]
  /** What the round's provenance files rest on, which the preparation keeps. */
  recordFiles: {
    basisDigest: string
    /** The files the order's archive holds; absent when the round attaches none. */
    archiveDigest?: string
  }
  /** Only in a batch that asks for an order. */
  purchaseOrder?: PurchaseOrderPlan
}

/** A plan whose provenance files' basis is still to be named. */
export type PlanBeforeFiles = Omit<EffectsPlan, 'recordFiles'>

const isDigest = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)

/** Only an order's round has an archive. */
function requireRecordFiles(value: unknown, ordered: boolean) {
  const archived = ordered && Object.hasOwn(Object(value) as object, 'archiveDigest')
  const named = record(value, ['basisDigest', ...(archived ? ['archiveDigest'] : [])])
  if (!isDigest(named.basisDigest) || (archived && !isDigest(named.archiveDigest))) {
    throw new Error('invalid_effects_plan')
  }
}

export function partSpecDigest(spec: CapturePartSpecDto) {
  return sha256(canonical(spec)).toString('hex')
}

export function recordSpecDigest(spec: LocationSpec | CompanySpec) {
  return sha256(canonical(spec)).toString('hex')
}

export function locationCreateKey(draftId: string) {
  return logicalEffectKey(draftId, 'create_location')
}

/** The new suppliers a plan's new Parts, and its changes to existing ones, are to have. */
export function namedSuppliers(
  parts: readonly Pick<PartBinding, 'spec' | 'prior'>[],
  changes: readonly ExistingPartChange[],
): Set<string> {
  return new Set([
    ...parts.flatMap((part) => partSupplierDraftId(part) ?? []),
    ...changeSupplierDraftIds(changes),
  ])
}

/** Record creates have no dependencies and run before any Part or stock step that consumes them. */
export function recordEffects(
  locations: readonly LocationBinding[],
  companies: readonly CompanyBinding[],
): EffectOperation[] {
  return [
    ...locations
      .filter((binding) => !binding.prior)
      .map((binding) => ({
        operationKey: locationCreateKey(binding.draftId),
        partSubjectId: binding.draftId,
        kind: 'create_location' as const,
        dependencies: [],
        input: {
          name: binding.spec.name,
          description: binding.spec.description,
          parent: binding.spec.parent ?? '',
        },
      })),
    ...companies
      .filter((binding) => !binding.prior)
      .map((binding) => ({
        operationKey: companyCreateKey(binding.draftId),
        partSubjectId: binding.draftId,
        kind: 'create_company' as const,
        dependencies: [],
        input: {
          name: binding.spec.name,
          description: binding.spec.description,
          is_supplier: 'true',
          is_manufacturer: String(binding.spec.isManufacturer),
          image: binding.spec.logo?.versionId ?? '',
        },
      })),
  ]
}

export function partEffects(
  binding: PartBinding,
  catalogue: readonly CatalogueBinding[] = [],
  companies: readonly CompanyBinding[] = [],
): EffectOperation[] {
  if (binding.prior) {
    return []
  }

  const named = (
    field: string,
    reference: Parameters<typeof plannedReference>[0],
    drafts: readonly DraftBinding[] = catalogue,
  ) => referenceInput(field, catalogueTarget(drafts, plannedReference(reference)!))

  const subject = binding.subjectId
  const createKey = logicalEffectKey(subject, 'create_part')
  const effects: EffectOperation[] = [
    {
      operationKey: createKey,
      partSubjectId: subject,
      kind: 'create_part',
      dependencies: partCatalogueKeys(binding, catalogue, companies),
      input: {
        name: binding.spec.name,
        // Absent when unset, so plans frozen before descriptions keep their bytes.
        ...(binding.spec.description === undefined
          ? {}
          : { description: binding.spec.description }),
        ...named('category', binding.spec.category),
        tags: canonical(binding.spec.tags),
      },
    },
  ]
  for (const parameter of binding.spec.parameters) {
    const { template } = parameter
    effects.push({
      operationKey: logicalEffectKey(
        subject,
        'parameter',
        'draft_id' in template ? template.draft_id : template.pk,
      ),
      partSubjectId: subject,
      kind: 'parameter',
      dependencies: [createKey],
      input: { ...named('template', template), data: parameter.value },
    })
  }
  if (binding.spec.manufacturer) {
    effects.push({
      operationKey: logicalEffectKey(subject, 'manufacturer'),
      partSubjectId: subject,
      kind: 'manufacturer',
      dependencies: [createKey],
      input: {
        ...named('manufacturer', binding.spec.manufacturer.company),
        MPN: binding.spec.manufacturer.mpn,
      },
    })
  }
  if (binding.spec.supplier) {
    effects.push({
      operationKey: logicalEffectKey(subject, 'supplier'),
      partSubjectId: subject,
      kind: 'supplier',
      dependencies: binding.spec.manufacturer
        ? [createKey, logicalEffectKey(subject, 'manufacturer')]
        : [createKey],
      input: {
        ...named('supplier', binding.spec.supplier.company, companies),
        SKU: binding.spec.supplier.sku,
      },
    })
  }
  return effects
}

export const MAX_PLAN_PARTS = 10

/** The catalogue effects one plan holds, apart from the steps its stock lines derive. */
export const MAX_CATALOGUE_EFFECTS = 300

export const MAX_PLAN_OPERATIONS = 10

/** The most steps a plan's stock lines derive: each its link, tags, note and uploads. */
const MAX_STOCK_STEPS = MAX_PLAN_OPERATIONS * (3 + MAX_STOCK_ATTACHMENTS_PER_STOCK)

/** Retained evidence versions per plan, each derived crop and its original counted. */
export const MAX_PLAN_EVIDENCE = 64
/** Matches the `plan_bytes` check constraint on retained preparations and runs. */
export const MAX_PLAN_BYTES = 262144

/** Rebuild the index from typed specifications; arbitrary handler/body/dependency inputs are refused. */
export function decodeEffectsPlan(bytes: Buffer, digest: Buffer): EffectsPlan {
  return decodeStored(() => effectsPlan(bytes, digest))
}

function effectsPlan(bytes: Buffer, digest: Buffer): EffectsPlan {
  verifyBytes(bytes, digest)
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  const parsed = strictJson(text)
  if ((parsed as Record<string, unknown> | null)?.version !== EFFECTS_VERSION) {
    throw new Error('unsupported_effects_plan')
  }
  const ordered = Object.hasOwn(parsed as object, 'purchaseOrder')
  const value = record(parsed, [
    ...(ordered ? ['purchaseOrder'] : []),
    'catalogue',
    'existingPartChanges',
    'manufacturerDatasheets',
    'recordFiles',
    'locations',
    'companies',
    'partImages',
    'gapsFills',
    'version',
    'deploymentId',
    'targetId',
    'contextId',
    'epoch',
    'build',
    'continuity',
    'capability',
    'sourceId',
    'originalSourceKey',
    'operations',
    'manifestDigest',
    'mediaConfigured',
    'parts',
    'partAttachments',
    'effects',
    'evidence',
    'attachments',
    'mediaInputsDigest',
  ])
  if (
    canonical(value) !== text ||
    value.build !== EFFECTS_BUILD ||
    !effectsCapable(value.capability as string | undefined) ||
    typeof value.continuity !== 'string' ||
    !value.continuity ||
    value.continuity.length > 256
  ) {
    throw new Error('unsupported_effects_plan')
  }
  if (typeof value.mediaConfigured !== 'boolean') {
    throw new Error('invalid_media_configuration_binding')
  }
  if (value.manifestDigest !== effectsManifestDigestFor(value.capability as EffectsCapability)) {
    throw new Error('capability_manifest_mismatch')
  }
  for (const key of [
    'deploymentId',
    'targetId',
    'contextId',
    'epoch',
    'sourceId',
    'originalSourceKey',
  ]) {
    id(value[key])
  }
  if (
    !Array.isArray(value.parts) ||
    value.parts.length > MAX_PLAN_PARTS ||
    !Array.isArray(value.effects) ||
    value.effects.length >
      MAX_CATALOGUE_EFFECTS + MAX_STOCK_STEPS + (ordered ? MAX_ORDER_STEPS : 0) ||
    !Array.isArray(value.operations) ||
    !value.operations.length ||
    value.operations.length > MAX_PLAN_OPERATIONS
  ) {
    throw new Error('invalid_effects_scope')
  }
  const subjects = new Set<string>()
  const locations = decodeLocations(value.locations, subjects)
  const companies = decodeCompanies(value.companies, subjects)
  const catalogue = decodeCatalogue(value.catalogue, subjects)
  const changes = decodeExistingPartChanges(value.existingPartChanges)
  const expectedEffects: EffectOperation[] = [
    ...recordEffects(locations, companies),
    ...catalogueCreates(catalogue),
  ]
  for (const item of value.parts) {
    const part = record(item, ['subjectId', 'spec', 'specDigest', 'prior'])
    id(part.subjectId)
    validate('CapturePartSpec', part.spec)
    const spec = part.spec as CapturePartSpecDto
    if (
      part.specDigest !== partSpecDigest(spec) ||
      !approvedTagNamesValid(spec.tags) ||
      subjects.has(part.subjectId)
    ) {
      throw new Error('unsupported_part_spec')
    }
    subjects.add(part.subjectId)
    recordPrior(part.prior)
    expectedEffects.push(...partEffects(part as unknown as PartBinding, catalogue, companies))
  }
  checkCatalogueUse(value.parts as PartBinding[], catalogue, companies, changeDraftIds(changes))
  const named = namedSuppliers(value.parts as PartBinding[], changes)
  if (companies.some((binding) => binding.onlyForParts && !named.has(binding.draftId))) {
    throw new Error('unselected_company_effect')
  }

  const order = ordered
    ? decodeOrderShape(value.purchaseOrder, value.parts as PartBinding[])
    : undefined
  if (order) {
    const context = { parts: value.parts as PartBinding[], companies }
    expectedEffects.push(...placeholderEffects(order, context))
  }

  const operationKeys = new Set<string>()
  const contributions = new Set<string>()
  for (const item of value.operations) {
    const operation = record(item, [
      'details',
      'tags',
      'operationKey',
      'contributionKey',
      'part',
      'partOperationKey',
      'location',
      'locationOperationKey',
      'quantity',
      'barcode',
    ])
    id(operation.operationKey)
    id(operation.contributionKey)
    if (
      typeof operation.quantity !== 'string' ||
      !new RegExp(Quantity.pattern!).test(operation.quantity)
    ) {
      throw new Error('invalid_stock_quantity')
    }
    checkStockLineDetails(operation.details, operation.tags)
    if (operation.location !== null) {
      pk(operation.location)
    }
    stockLocationBinding(operation, locations)
    if (operation.part === null) {
      id(operation.partOperationKey)
      if (
        !expectedEffects.some(
          (effect) =>
            effect.kind === 'create_part' && effect.operationKey === operation.partOperationKey,
        )
      ) {
        throw new Error('part_output_missing')
      }
    } else {
      pk(operation.part)
      if (operation.partOperationKey !== null) {
        throw new Error('ambiguous_part_identity')
      }
    }
    if (
      operation.barcode !==
        contributionBarcode(value.originalSourceKey as string, operation.contributionKey) ||
      operationKeys.has(operation.operationKey) ||
      contributions.has(operation.contributionKey)
    ) {
      throw new Error('invalid_effects_stock_scope')
    }
    if (expectedEffects.some((effect) => effect.operationKey === operation.operationKey)) {
      throw new Error('duplicate_effect_operation')
    }
    operationKeys.add(operation.operationKey)
    contributions.add(operation.contributionKey)
  }
  for (const item of value.parts) {
    const part = item as PartBinding
    const key = logicalEffectKey(part.subjectId, 'create_part')
    if (
      !value.operations.some((item: unknown) => {
        const operation = item as EffectsStockOperation
        return part.prior ? operation.part === part.prior.pk : operation.partOperationKey === key
      })
    ) {
      throw new Error('unselected_part_effect')
    }
  }
  for (const binding of locations) {
    const consumed = value.operations.some((item: unknown) => {
      const operation = item as EffectsStockOperation
      return binding.prior
        ? operation.location === binding.prior.pk
        : operation.locationOperationKey === locationCreateKey(binding.draftId)
    })
    if (!consumed) {
      throw new Error('unselected_location_effect')
    }
  }
  if (
    typeof value.mediaInputsDigest !== 'string' ||
    !/^[a-f0-9]{64}$/.test(value.mediaInputsDigest)
  ) {
    throw new Error('invalid_media_digest')
  }
  if (
    !Array.isArray(value.evidence) ||
    value.evidence.length > MAX_PLAN_EVIDENCE ||
    !Array.isArray(value.attachments) ||
    value.attachments.length > MAX_PLAN_OPERATIONS * MAX_STOCK_ATTACHMENTS_PER_STOCK
  ) {
    throw new Error('invalid_effects_media')
  }
  const logos = companies.flatMap((binding) => (binding.spec.logo ? [binding.spec.logo] : []))
  if (
    value.mediaConfigured === false &&
    (value.evidence.length > 0 ||
      logos.length > 0 ||
      value.attachments.length > 0 ||
      (Array.isArray(value.partAttachments) && value.partAttachments.length > 0) ||
      (Array.isArray(value.manufacturerDatasheets) && value.manufacturerDatasheets.length > 0))
  ) {
    throw new Error('unconfigured_approved_media')
  }
  const evidence = value.evidence.map(validateEvidence)
  const versions = new Map(evidence.map((item) => [item.versionId, item]))
  if (
    versions.size !== evidence.length ||
    evidence.reduce((sum, item) => sum + BigInt(item.byteSize), 0n) > 268435456n
  ) {
    throw new Error('invalid_media_scope')
  }
  for (const item of evidence) {
    const original = versions.get(item.originalVersionId)
    if (
      !original ||
      original.kind !== 'original' ||
      original.blobDigest !== item.originalDigest ||
      original.evidenceId !== item.evidenceId
    ) {
      throw new Error('media_original_authority_missing')
    }
  }
  for (const logo of logos) {
    const retained = versions.get(logo.versionId)
    if (!retained || canonical(retained) !== canonical(logo)) {
      throw new Error('company_logo_evidence_missing')
    }
  }
  if (
    !Array.isArray(value.partAttachments) ||
    value.partAttachments.length > MAX_PLAN_PARTS * MAX_PART_FILES
  ) {
    throw new Error('invalid_part_attachment_scope')
  }
  const transferKeys = new Set<string>()
  for (const item of value.partAttachments) {
    const transfer = record(item, [
      'comment',
      'artifactKey',
      'partSubjectId',
      'destinationKey',
      'part',
      'partOperationKey',
      'version',
      'prior',
    ])
    id(transfer.artifactKey)
    id(transfer.partSubjectId)
    const version = validateEvidence(transfer.version)
    if (canonical(versions.get(version.versionId)) !== canonical(version)) {
      throw new Error('part_attachment_evidence_missing')
    }
    const binding = (value.parts as PartBinding[]).find(
      (part) => part.subjectId === transfer.partSubjectId,
    )
    if (transfer.part !== null) {
      pk(transfer.part)
    }
    if (
      binding &&
      (binding.prior
        ? transfer.part !== binding.prior.pk || transfer.partOperationKey !== null
        : transfer.part !== null ||
          transfer.partOperationKey !== logicalEffectKey(binding.subjectId, 'create_part'))
    ) {
      throw new Error('part_attachment_destination_changed')
    }
    if (transfer.part === null) {
      id(transfer.partOperationKey)
      if (
        !binding ||
        binding.prior !== null ||
        transfer.partOperationKey !== logicalEffectKey(binding.subjectId, 'create_part')
      ) {
        throw new Error('part_attachment_output_missing')
      }
    } else if (transfer.partOperationKey !== null) {
      throw new Error('ambiguous_part_attachment_identity')
    }
    if (
      transfer.destinationKey !==
      partDestinationKey(transfer.partSubjectId, transfer.part as string | null, binding)
    ) {
      throw new Error('part_attachment_destination_changed')
    }
    if (
      !value.operations.some((item) => {
        const operation = item as EffectsStockOperation
        return transfer.part !== null
          ? operation.part === transfer.part
          : operation.partOperationKey === transfer.partOperationKey
      })
    ) {
      throw new Error('unselected_part_attachment')
    }
    if (transfer.prior !== null) {
      const prior = record(transfer.prior, [
        'runId',
        'operationKey',
        'intentId',
        'pk',
        'artifactKey',
      ])
      id(prior.runId)
      id(prior.operationKey)
      id(prior.intentId)
      id(prior.artifactKey)
      pk(prior.pk)
    }
    const key = partTransferKey(transfer as unknown as PartTransfer)
    if (transferKeys.has(key) || operationKeys.has(key)) {
      throw new Error('duplicate_part_attachment')
    }
    transferKeys.add(key)
  }
  const transfers = value.partAttachments as unknown as PartTransfer[]

  const bound = (subjectId: string) =>
    (value.parts as PartBinding[]).some((part) => part.subjectId === subjectId)

  if (!transferCommentsHold(transfers, bound, versions)) {
    throw new Error('part_attachment_comment_changed')
  }
  expectedEffects.push(...partTransferEffects(transfers))
  const scope = decodeStageScope(
    { partImages: value.partImages, gapsFills: value.gapsFills },
    {
      versions,
      parts: value.parts as PartBinding[],
      operations: value.operations as EffectsStockOperation[],
    },
  )
  expectedEffects.push(...stageEffects(scope.partImages, scope.gapsFills))
  checkExistingPartChanges(changes, {
    operations: value.operations as EffectsStockOperation[],
    gapsFills: scope.gapsFills,
    catalogue,
    companies,
  })
  expectedEffects.push(...existingPartEffects(changes, catalogue, companies))
  requireRecordFiles(value.recordFiles, ordered)
  const datasheets = decodeManufacturerDatasheets(value.manufacturerDatasheets, {
    versions,
    parts: value.parts as PartBinding[],
    operations: value.operations as EffectsStockOperation[],
    changes,
  })
  expectedEffects.push(...manufacturerDatasheetEffects(datasheets))
  if (order) {
    const context = {
      originalSourceKey: value.originalSourceKey as string,
      operations: value.operations as EffectsStockOperation[],
      parts: value.parts as PartBinding[],
      companies,
    }
    checkOrderLots(order, context, expectedEffects)
    expectedEffects.push(...orderEffects(order, context))
  }
  const perStock = new Map<string, Set<string>>()
  const artifactKeys = new Set<string>()
  for (const item of value.attachments) {
    const attachment = record(item, [
      'versionId',
      'evidenceId',
      'blobDigest',
      'byteSize',
      'mediaType',
      'kind',
      'originalVersionId',
      'originalDigest',
      'recipeDigest',
      'artifactKey',
      'stockOperationKey',
      'destination',
    ])
    id(attachment.artifactKey)
    id(attachment.stockOperationKey)
    const { artifactKey, stockOperationKey, destination, ...fields } = attachment
    const version = versions.get(attachment.versionId as string)
    const onStock = perStock.get(stockOperationKey) ?? new Set<string>()
    if (
      destination !== 'stock_attachment' ||
      !operationKeys.has(stockOperationKey) ||
      !version ||
      canonical(fields) !== canonical(version) ||
      onStock.has(version.versionId) ||
      artifactKeys.has(artifactKey)
    ) {
      throw new Error('invalid_effects_attachment')
    }
    if (onStock.size >= MAX_STOCK_ATTACHMENTS_PER_STOCK) {
      throw new Error('stock_attachment_limit')
    }
    onStock.add(version.versionId)
    perStock.set(stockOperationKey, onStock)
    artifactKeys.add(artifactKey)
  }
  // Links, tags, notes and uploads derive from the stock lines and attachments checked above.
  expectedEffects.push(
    ...stockSteps(
      value.operations as EffectsStockOperation[],
      value.attachments as AttachmentOperation[],
      receivedLots(order),
    ),
  )
  if (canonical(value.effects) !== canonical(expectedEffects)) {
    throw new Error('effect_index_mismatch')
  }
  if (catalogueEffects(value as unknown as EffectsPlan).length > MAX_CATALOGUE_EFFECTS) {
    throw new Error('invalid_effects_scope')
  }
  return value as unknown as EffectsPlan
}

/** The plan's bytes, checked by the decoder approval and apply use. */
export function encodeEffectsPlan(plan: EffectsPlan) {
  const bytes = Buffer.from(canonical(plan))
  const digest = sha256(bytes)
  decodeEffectsPlan(bytes, digest)
  return { bytes, digest }
}

export const MAX_PLAN_RECORDS = 4
/** A plan's new suppliers: the batch's own, and one for each line's Part. */
export const MAX_PLAN_SUPPLIERS = MAX_PLAN_OPERATIONS + 1
const RECORD_NAME = 100
const RECORD_DESCRIPTION = 250

function recordText(value: unknown, max: number, required: boolean) {
  if (typeof value !== 'string' || value.length > max || (required && !value.trim())) {
    throw new Error('unsupported_record_spec')
  }
  return value
}

function decodeLocations(value: unknown, subjects: Set<string>): LocationBinding[] {
  if (!Array.isArray(value) || value.length > MAX_PLAN_RECORDS) {
    throw new Error('invalid_effects_scope')
  }
  return value.map((item) => {
    const binding = record(item, ['draftId', 'spec', 'specDigest', 'prior'])
    id(binding.draftId)
    const spec = record(binding.spec, ['name', 'description', 'parent'])
    recordText(spec.name, RECORD_NAME, true)
    recordText(spec.description, RECORD_DESCRIPTION, false)
    if (spec.parent !== null) {
      pk(spec.parent)
    }
    if (
      binding.specDigest !== recordSpecDigest(spec as unknown as LocationSpec) ||
      subjects.has(binding.draftId as string)
    ) {
      throw new Error('unsupported_record_spec')
    }
    subjects.add(binding.draftId as string)
    return { ...(binding as unknown as LocationBinding), prior: recordPrior(binding.prior) }
  })
}

function decodeCompanies(value: unknown, subjects: Set<string>): CompanyBinding[] {
  if (!Array.isArray(value) || value.length > MAX_PLAN_SUPPLIERS) {
    throw new Error('invalid_effects_scope')
  }
  return value.map((item) => {
    const marked = Object.hasOwn(Object(item), 'onlyForParts')
    const binding = record(item, [
      'draftId',
      'spec',
      'specDigest',
      'prior',
      ...(marked ? ['onlyForParts'] : []),
    ])
    id(binding.draftId)
    if (marked && binding.onlyForParts !== true) {
      throw new Error('unsupported_record_spec')
    }
    const spec = record(binding.spec, ['name', 'description', 'isManufacturer', 'logo'])
    recordText(spec.name, RECORD_NAME, true)
    recordText(spec.description, RECORD_DESCRIPTION, false)
    if (typeof spec.isManufacturer !== 'boolean') {
      throw new Error('unsupported_record_spec')
    }
    if (spec.logo !== null) {
      const logo = validateEvidence(spec.logo)
      if (logo.mediaType !== 'image/png' && logo.mediaType !== 'image/jpeg') {
        throw new Error('unsupported_company_logo')
      }
    }
    if (
      binding.specDigest !== recordSpecDigest(spec as unknown as CompanySpec) ||
      subjects.has(binding.draftId as string)
    ) {
      throw new Error('unsupported_record_spec')
    }
    subjects.add(binding.draftId as string)
    return { ...(binding as unknown as CompanyBinding), prior: recordPrior(binding.prior) }
  })
}

/** A stock location is an observed PK or a new location from this run, never both. */
function stockLocationBinding(operation: Record<string, unknown>, locations: LocationBinding[]) {
  if (operation.locationOperationKey === null) {
    return
  }
  id(operation.locationOperationKey)
  const binding = locations.find(
    (item) => !item.prior && locationCreateKey(item.draftId) === operation.locationOperationKey,
  )
  if (operation.location !== null) {
    throw new Error('ambiguous_location_identity')
  }
  if (!binding) {
    throw new Error('location_output_missing')
  }
}
