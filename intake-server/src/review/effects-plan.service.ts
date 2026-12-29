import { plannedPartTransfers } from './part-attachments.service.ts'
import { resolvedPartPk, resolvedTarget } from './resolved-target.ts'
import {
  partTransferEffects,
  type PartTransfer,
} from '#/execution/attachments/part-attachment-plan.ts'
import { capabilityAdmits, stageEffectsAdmitted } from '#/execution/effects/effects-capability.ts'
import { isRealServerVersion } from '#/execution/effects/effects-version.ts'
import { plannedStockDetails } from './stock-details.ts'
import { stockSteps } from '#/execution/effects/stock-steps.ts'
import type { PoolClient } from 'pg'
import { claimsReader, type ClaimsReader } from '#/execution/claims.service.ts'
import { claimNameChanged, type NamedRecord } from '#/execution/effects/claimed-names.ts'
import { fail } from '#/capture/model.ts'
import {
  EFFECTS_VERSIONS,
  FIFTH_EFFECTS_VERSION,
  effectsPlanManifestDigest,
  effectsVersionFor,
  companyCreateKey,
  namedSuppliers,
  locationCreateKey,
  recordEffects,
  recordSpecDigest,
  type CompanyBinding,
  type LocationBinding,
  type RecordPrior,
  partSpecDigest,
  partEffects,
  type EffectsPlan,
  type EffectsStockOperation,
  type PartBinding,
} from '#/execution/effects/effects-plan.ts'
import type { EffectsDeployment } from '#/execution/effects/effects-source.service.ts'
import { recordUsable } from '#/execution/effects/state-rules.ts'
import {
  evidenceVersion,
  retainedEvidence,
  mediaManifestDigest,
  selectedAttachments,
} from './media/media-plan.ts'
import type { ManualMaterial } from './model.ts'
import { EMPTY_STAGE_SCOPE, type StageScope } from './stage-plan.service.ts'
import { catalogueCreates, type CatalogueBinding } from '#/execution/effects/catalogue-plan.ts'
import { stageEffects } from '#/execution/effects/stage-effects-scope.ts'
import { existingPartEffects } from '#/execution/effects/existing-part-changes.ts'
import { manufacturerDatasheetEffects } from '#/execution/effects/manufacturer-datasheets.ts'
import {
  orderEffects,
  placeholderEffects,
  receivedLots,
} from '#/execution/effects/purchase-order-plan.ts'
import type { OrderOutcome } from './purchase-order/order-planner.ts'
import { catalogueFor } from './catalogue-bindings.service.ts'

/**
 * A Part an earlier run claims is that run's, even when InvenTree no longer has it. One a settled
 * run never made is new again.
 */
export async function knownPartBindings(
  client: PoolClient,
  source: Source,
  material: ManualMaterial,
  claims: ClaimsReader = claimsReader(client),
) {
  const parts: PartBinding[] = []
  for (const part of material.parts) {
    const specDigest = partSpecDigest(part.spec)
    const chain = await claims.part(source, part.subjectId)
    const prior = chain?.live
    if (!prior) {
      if (claimNameChanged(chain, part.subjectId, { kind: 'part', spec: part.spec })) {
        fail('claim_name_changed', 409)
      }
      parts.push({ ...part, specDigest, prior: null })
      continue
    }
    if (prior.row.specDigest.toString('hex') !== specDigest) {
      fail('prior_part_spec_changed', 409)
    }
    const state = prior.state ?? undefined
    if (!recordUsable(state) || !state.createIntentId) {
      fail('prior_part_unconfirmed', 409)
    }
    parts.push({
      ...part,
      specDigest,
      prior: { runId: prior.runId, intentId: state.createIntentId, pk: state.remotePks[0] },
    })
  }
  return parts
}

export interface RecordBindings {
  locations: LocationBinding[]
  companies: CompanyBinding[]
  /** The catalogue drafts the Parts need, in creation order; only a `/5` plan holds them. */
  catalogue?: CatalogueBinding[]
}

type Source = { targetId: string; originalSourceKey: string }

interface SourceDraft {
  draftId: string
  operationKey: string
  specDigest: string
  record: NamedRecord
}

/** Why the record an earlier run made, or tried to make, from a draft can't be used. */
export type PriorRefusal =
  'prior_record_spec_changed' | 'prior_record_unconfirmed' | 'claim_name_changed'

/** The record an earlier run of this source created from a draft, null when none has, or why not. */
export async function findPriorRecord(
  claims: ClaimsReader,
  source: Source,
  draft: SourceDraft,
): Promise<RecordPrior | PriorRefusal | null> {
  const chain = await claims.record(source, draft.draftId)
  const retained = chain?.live
  if (!retained) {
    return claimNameChanged(chain, draft.draftId, draft.record) ? 'claim_name_changed' : null
  }
  if (
    retained.row.specDigest.toString('hex') !== draft.specDigest ||
    retained.operationKey !== draft.operationKey
  ) {
    return 'prior_record_spec_changed'
  }
  const state = retained.state ?? undefined
  if (!recordUsable(state) || !state.createIntentId) {
    return 'prior_record_unconfirmed'
  }
  return { runId: retained.runId, intentId: state.createIntentId, pk: state.remotePks[0] }
}

async function priorRecord(claims: ClaimsReader, source: Source, draft: SourceDraft) {
  const prior = await findPriorRecord(claims, source, draft)
  return typeof prior === 'string' ? fail(prior, 409) : prior
}

export interface KnownCompanies {
  companies: CompanyBinding[]
  /** Those whose earlier record can't be used, and why. They count as new in `companies`. */
  refused: { binding: CompanyBinding; code: PriorRefusal }[]
}

/**
 * The new suppliers this plan is to have, each with the record an earlier run of this source made.
 * One that only Parts an earlier run made still name is left out.
 */
export async function knownCompanies(
  client: PoolClient,
  source: Source,
  material: Pick<ManualMaterial, 'companies' | 'partChanges'>,
  parts: readonly PartBinding[],
  claims: ClaimsReader = claimsReader(client),
): Promise<KnownCompanies> {
  const named = new Set([
    ...namedSuppliers(parts, []),
    ...[...material.partChanges.values()].flatMap((changes) =>
      changes.companies.flatMap(({ company }) => ('draft_id' in company ? [company.draft_id] : [])),
    ),
  ])
  const refused: KnownCompanies['refused'] = []
  // TODO(#1378): a supplier InvenTree already has as a company is only refused when it is sent.
  const companies: CompanyBinding[] = []
  for (const {
    draftId,
    onlyForParts,
    logoVersions: versions = [],
    ...company
  } of material.companies) {
    if (onlyForParts && !named.has(draftId)) {
      continue
    }
    const spec = {
      ...company.spec,
      logo: versions.length ? evidenceVersion(versions[0], versions) : null,
    }
    const specDigest = recordSpecDigest(spec)
    const prior = await findPriorRecord(claims, source, {
      draftId,
      operationKey: companyCreateKey(draftId),
      specDigest,
      record: { kind: 'company', spec },
    })
    const binding: CompanyBinding = {
      draftId,
      spec,
      specDigest,
      prior: typeof prior === 'string' ? null : prior,
      ...(onlyForParts ? { onlyForParts } : {}),
    }
    if (typeof prior === 'string') {
      refused.push({ binding, code: prior })
    }
    companies.push(binding)
  }
  return { companies, refused }
}

/** A draft already created by an earlier run of this source reuses that exact confirmed output. */
export async function knownRecordBindings(
  client: PoolClient,
  source: Source,
  material: ManualMaterial,
  parts: readonly PartBinding[],
  claims: ClaimsReader = claimsReader(client),
): Promise<RecordBindings> {
  const locations: LocationBinding[] = []
  for (const location of material.locations) {
    const specDigest = recordSpecDigest(location.spec)
    locations.push({
      draftId: location.draftId,
      spec: location.spec,
      specDigest,
      prior: await priorRecord(claims, source, {
        draftId: location.draftId,
        operationKey: locationCreateKey(location.draftId),
        specDigest,
        record: { kind: 'location', spec: location.spec },
      }),
    })
  }
  const { companies, refused } = await knownCompanies(client, source, material, parts, claims)
  return refused.length ? fail(refused[0]!.code, 409) : { locations, companies }
}

type Drafted = Pick<RecordBindings, 'locations'>

/** The stock lines of a plan, each with its Part and location as the plan has them. */
export function plannedOperations(
  capability: EffectsDeployment['capability'],
  { effects }: Pick<ManualMaterial, 'effects'>,
  parts: PartBinding[],
  { locations }: Drafted,
): EffectsStockOperation[] {
  const recordPlan = capabilityAdmits(capability, 'create_location')
  const fifth = effectsVersionFor(capability) === FIFTH_EFFECTS_VERSION
  return effects.map((effect) => {
    const target = resolvedTarget(effect, parts)
    const draft = locations.find(
      (location) => locationCreateKey(location.draftId) === effect.location_operation_key,
    )
    return {
      operationKey: effect.lot_id,
      contributionKey: effect.contribution_key,
      part: resolvedPartPk(target),
      partOperationKey:
        target.kind === 'new' && 'part_operation_key' in effect ? effect.part_operation_key : null,
      location: effect.location_id ?? draft?.prior?.pk ?? null,
      ...(recordPlan
        ? { locationOperationKey: draft && !draft.prior ? effect.location_operation_key! : null }
        : {}),
      quantity: effect.quantity,
      barcode: effect.barcode,
      ...(fifth ? plannedStockDetails(effect.stock_details) : {}),
    }
  })
}

/** The purchase order a round makes or adds to, and the made-up supplier parts its lines need. */
export type PlannedOrder = Pick<OrderOutcome, 'order' | 'additions'>

export function supportedPlan(
  binding: EffectsDeployment,
  sourceId: string,
  originalSourceKey: string,
  material: ManualMaterial,
  parts: PartBinding[],
  transfers: PartTransfer[],
  records: RecordBindings = { locations: [], companies: [] },
  /** A `/3` plan's Part images, gaps fills and stock images, built from its lots. */
  stage: StageScope = EMPTY_STAGE_SCOPE,
  /** Only a deployment that can make an order has one. */
  { order, additions }: PlannedOrder = { order: null, additions: [] },
): EffectsPlan {
  // A `/3` deployment prepares `/3` bytes; Part images and gaps fills come from lots only.
  const partAttachments = plannedPartTransfers(transfers, stage.gapsFills)
  const stagePlan = stageEffectsAdmitted(binding.capability)
  const recordPlan = capabilityAdmits(binding.capability, 'create_location')
  const version = effectsVersionFor(binding.capability)
  const fifth = version === FIFTH_EFFECTS_VERSION
  const changes = fifth ? [...stage.existingPartChanges, ...additions] : []
  const suppliers = namedSuppliers(parts, changes)
  const companies = records.companies.filter(
    ({ draftId, onlyForParts }) => !onlyForParts || suppliers.has(draftId),
  )
  const logos = material.companies.filter(({ draftId }) =>
    companies.some((company) => company.draftId === draftId),
  )
  const evidence = retainedEvidence(material.mediaInputs ?? new Map(), [
    ...(recordPlan ? logos : []).flatMap((company) => company.logoVersions ?? []),
    ...(stagePlan ? stage.versions : []),
  ])
  const datasheets = fifth ? stage.manufacturerDatasheets : []
  // A draft only a change InvenTree already holds named has no use in the plan.
  const catalogue = fifth ? catalogueFor(records.catalogue ?? [], parts, changes) : []
  const operations = plannedOperations(binding.capability, material, parts, records)
  const attachments = [
    ...selectedAttachments(material, evidence),
    ...(stagePlan ? stage.attachments : []),
  ].sort((left, right) => left.artifactKey.localeCompare(right.artifactKey))
  const effects = [
    ...(recordPlan ? recordEffects(records.locations, companies) : []),
    ...catalogueCreates(catalogue),
    ...parts.flatMap((part) => partEffects(part, catalogue, companies)),
    ...(order ? placeholderEffects(order, { parts, companies }) : []),
    ...partTransferEffects(partAttachments),
    ...(stagePlan ? stageEffects(stage.partImages, stage.gapsFills) : []),
    ...existingPartEffects(changes, catalogue, companies),
    ...manufacturerDatasheetEffects(datasheets),
    ...(order ? orderEffects(order, { originalSourceKey, operations, parts, companies }) : []),
    ...(isRealServerVersion(version)
      ? stockSteps(operations, attachments, receivedLots(order ?? undefined))
      : []),
  ]
  return {
    version,
    build: EFFECTS_VERSIONS[version].build,
    capability: binding.capability,
    deploymentId: binding.deploymentId,
    targetId: binding.targetId,
    contextId: binding.contextId,
    epoch: binding.epoch,
    continuity: binding.continuity,
    sourceId,
    originalSourceKey,
    mediaConfigured: material.mediaConfigured === true,
    manifestDigest: effectsPlanManifestDigest(version, binding.capability),
    parts,
    partAttachments,
    effects,
    operations,
    ...(recordPlan ? { locations: records.locations, companies } : {}),
    ...(fifth
      ? { catalogue, existingPartChanges: changes, manufacturerDatasheets: datasheets }
      : {}),
    // Left out rather than null: a plan without an order says nothing of one.
    ...(order ? { purchaseOrder: order } : {}),
    ...(stagePlan ? { partImages: stage.partImages, gapsFills: stage.gapsFills } : {}),
    evidence,
    attachments,
    mediaInputsDigest: mediaManifestDigest(material.mediaInputs ?? new Map()),
  }
}
