import { plannedPartTransfers } from './part-attachments.service.ts'
import { resolvedPartPk, resolvedTarget } from './resolved-target.ts'
import { isEffectsPlan } from '#/execution/effects/effects-plan.ts'
import {
  partTransferEffects,
  type PartTransfer,
} from '#/execution/attachments/part-attachment-plan.ts'
import { capabilityAdmits, stageEffectsAdmitted } from '#/execution/effects/effects-capability.ts'
import { isRealServerVersion } from '#/execution/effects/effects-version.ts'
import { plannedStockDetails } from './stock-details.ts'
import { stockSteps } from '#/execution/effects/stock-steps.ts'
import type { PoolClient } from 'pg'
import {
  selectSourcePartIdentity,
  selectSourceRecordIdentity,
} from '#/execution/effects/identities.service.ts'
import { fail } from '#/capture/model.ts'
import {
  EFFECTS_VERSIONS,
  FIFTH_EFFECTS_VERSION,
  effectsPlanManifestDigest,
  effectsVersionFor,
  companyCreateKey,
  locationCreateKey,
  recordEffects,
  recordSpecDigest,
  type CompanyBinding,
  type LocationBinding,
  type RecordPrior,
  partSpecDigest,
  partEffects,
  type EffectsPlan,
  type PartBinding,
} from '#/execution/effects/effects-plan.ts'
import type { EffectsDeployment } from '#/execution/effects/effects-source.service.ts'
import { supportedStates } from '#/execution/effects/effects-state.service.ts'
import { recordUsable } from '#/execution/effects/state-rules.ts'
import { loadRun } from '#/execution/authority.service.ts'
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
import { catalogueFor } from './catalogue-bindings.service.ts'

/** Retained source/subject identity is authoritative even when the remote Part has disappeared. */
export async function knownPartBindings(
  client: PoolClient,
  source: Source,
  material: ManualMaterial,
) {
  const parts: PartBinding[] = []
  for (const part of material.parts) {
    const specDigest = partSpecDigest(part.spec)
    const retained = await selectSourcePartIdentity(client, source, part)
    const prior = retained[0]
    if (!prior) {
      parts.push({ ...part, specDigest, prior: null })
      continue
    }
    if (prior.specDigest.toString('hex') !== specDigest) {
      fail('prior_part_spec_changed', 409)
    }
    const authority = await loadRun(client, prior.runId)
    if (!isEffectsPlan(authority.plan)) {
      fail('prior_part_authority_invalid', 409)
    }
    const state = (await supportedStates(client, prior.runId, authority.plan)).find(
      (item) => item.operationKey === prior.operationKey,
    )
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
}

/** Why the record an earlier run made, or tried to make, from a draft can't be used. */
export type PriorRefusal = 'prior_record_spec_changed' | 'prior_record_unconfirmed'

/** The record an earlier run of this source created from a draft, null when none has, or why not. */
export async function findPriorRecord(
  client: PoolClient,
  source: Source,
  draft: SourceDraft,
): Promise<RecordPrior | PriorRefusal | null> {
  const retained = (await selectSourceRecordIdentity(client, source, draft.draftId))[0]
  if (!retained) {
    return null
  }
  if (
    retained.specDigest.toString('hex') !== draft.specDigest ||
    retained.operationKey !== draft.operationKey
  ) {
    return 'prior_record_spec_changed'
  }
  const authority = await loadRun(client, retained.runId)
  if (!isEffectsPlan(authority.plan)) {
    fail('prior_record_authority_invalid', 409)
  }
  const state = (await supportedStates(client, retained.runId, authority.plan)).find(
    (item) => item.operationKey === draft.operationKey,
  )
  if (!recordUsable(state) || !state.createIntentId) {
    return 'prior_record_unconfirmed'
  }
  return { runId: retained.runId, intentId: state.createIntentId, pk: state.remotePks[0] }
}

async function priorRecord(client: PoolClient, source: Source, draft: SourceDraft) {
  const prior = await findPriorRecord(client, source, draft)
  return typeof prior === 'string' ? fail(prior, 409) : prior
}

/** A draft already created by an earlier run of this source reuses that exact confirmed output. */
export async function knownRecordBindings(
  client: PoolClient,
  source: Source,
  material: ManualMaterial,
): Promise<RecordBindings> {
  const locations: LocationBinding[] = []
  for (const location of material.locations) {
    const specDigest = recordSpecDigest(location.spec)
    locations.push({
      draftId: location.draftId,
      spec: location.spec,
      specDigest,
      prior: await priorRecord(client, source, {
        draftId: location.draftId,
        operationKey: locationCreateKey(location.draftId),
        specDigest,
      }),
    })
  }
  // TODO(#1378): a supplier InvenTree already has as a company is only refused when it is sent.
  const companies: CompanyBinding[] = []
  for (const company of material.companies) {
    const versions = company.logoVersions ?? []
    const spec = {
      ...company.spec,
      logo: versions.length ? evidenceVersion(versions[0], versions) : null,
    }
    const specDigest = recordSpecDigest(spec)
    companies.push({
      draftId: company.draftId,
      spec,
      specDigest,
      prior: await priorRecord(client, source, {
        draftId: company.draftId,
        operationKey: companyCreateKey(company.draftId),
        specDigest,
      }),
    })
  }
  return { locations, companies }
}

export function supportedPlan(
  binding: EffectsDeployment,
  sourceId: string,
  originalSourceKey: string,
  material: ManualMaterial,
  parts: PartBinding[],
  transfers: PartTransfer[],
  records: RecordBindings = { locations: [], companies: [] },
  /** A `/3` plan's Part images, gaps fills and stock images, built from its `/7` lots. */
  stage: StageScope = EMPTY_STAGE_SCOPE,
): EffectsPlan {
  // A `/3` deployment prepares `/3` bytes; Part images and gaps fills come from `/7` lots only.
  const partAttachments = plannedPartTransfers(transfers, stage.gapsFills)
  const stagePlan = stageEffectsAdmitted(binding.capability)
  const recordPlan = capabilityAdmits(binding.capability, 'create_location')
  const version = effectsVersionFor(binding.capability)
  const evidence = retainedEvidence(material.mediaInputs ?? new Map(), [
    ...(recordPlan ? material.companies : []).flatMap((company) => company.logoVersions ?? []),
    ...(stagePlan ? stage.versions : []),
  ])
  const fifth = version === FIFTH_EFFECTS_VERSION
  const changes = fifth ? stage.existingPartChanges : []
  const datasheets = fifth ? stage.manufacturerDatasheets : []
  // A draft only a change InvenTree already holds named has no use in the plan.
  const catalogue = fifth ? catalogueFor(records.catalogue ?? [], parts, changes) : []
  const operations = material.effects.map((effect) => {
    const target = resolvedTarget(effect, parts)
    const draft = records.locations.find(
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
  const attachments = [
    ...selectedAttachments(material, evidence),
    ...(stagePlan ? stage.attachments : []),
  ].sort((left, right) => left.artifactKey.localeCompare(right.artifactKey))
  const effects = [
    ...(recordPlan ? recordEffects(records.locations, records.companies) : []),
    ...catalogueCreates(catalogue),
    ...parts.flatMap((part) => partEffects(part, catalogue)),
    ...partTransferEffects(partAttachments),
    ...(stagePlan ? stageEffects(stage.partImages, stage.gapsFills) : []),
    ...existingPartEffects(changes, catalogue),
    ...manufacturerDatasheetEffects(datasheets),
    ...(isRealServerVersion(version) ? stockSteps(operations, attachments) : []),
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
    ...(recordPlan ? { locations: records.locations, companies: records.companies } : {}),
    ...(fifth
      ? { catalogue, existingPartChanges: changes, manufacturerDatasheets: datasheets }
      : {}),
    ...(stagePlan ? { partImages: stage.partImages, gapsFills: stage.gapsFills } : {}),
    evidence,
    attachments,
    mediaInputsDigest: mediaManifestDigest(material.mediaInputs ?? new Map()),
  }
}
