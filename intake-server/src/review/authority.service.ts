import { claimsReader, type ClaimsReader } from '#/execution/claims.service.ts'
import { effectsCapable } from '#/execution/effects/effects-plan.ts'
import {
  catalogueCreationAdmitted,
  existingPartChangesAdmitted,
  stageEffectsAdmitted,
  stockDetailsAdmitted,
} from '#/execution/effects/effects-capability.ts'
import { selectSubjectReviews } from './reviews.repository.ts'
import {
  effectsDeployment,
  type EffectsDeployment,
} from '#/execution/effects/effects-source.service.ts'
import type { PoolClient } from 'pg'
import type { ManualIssueDto } from '@invimport/contracts'
import type { DevConfig } from '#/config.ts'
import { captureInTransaction } from '#/capture/capture.service.ts'
import { fail } from '#/capture/model.ts'
import {
  lockStockSource,
  stockSourceHistory,
  stockDeployment,
  type StockDeployment,
} from '#/execution/source.service.ts'
import { mediaDeployment, type MediaDeployment } from '#/execution/media-source.service.ts'
import type { StockPlan } from '#/execution/plan.ts'
import { verifyBytes } from '#/db/authority.ts'
import { issue, type ManualMaterial } from './model.ts'
import { redactRuns } from './run-access.service.ts'

export interface ManualConfig extends DevConfig {
  deploymentId?: string
  readOrigin?: string
  mediaEnabled?: boolean
}
export type DeploymentBinding = StockDeployment | MediaDeployment | EffectsDeployment

export function isEffectsBinding(
  binding: DeploymentBinding | null | undefined,
): binding is EffectsDeployment {
  return effectsCapable(binding?.capability)
}

export async function deploymentBinding(
  client: PoolClient,
  config: ManualConfig,
): Promise<DeploymentBinding | null> {
  if (!config.deploymentId || !config.readOrigin) {
    return null
  }
  const input = {
    deploymentId: config.deploymentId,
    targetId: config.targetId,
    contextId: config.targetContextId,
    origin: config.readOrigin,
  }
  const stock = await stockDeployment(client, input)
  if (stock) {
    return stock
  }
  return (await mediaDeployment(client, input)) ?? (await effectsDeployment(client, input))
}

/** Whether this deployment can apply `/3`'s Part images and gaps fills, as preparation decides. */
export function stageEffectsDeployed(config: ManualConfig) {
  return async (client: PoolClient) =>
    stageEffectsAdmitted((await deploymentBinding(client, config))?.capability)
}

/** Whether this deployment adds stock with its details and tags, as preparation decides. */
export function stockDetailsDeployed(config: ManualConfig) {
  return async (client: PoolClient) =>
    stockDetailsAdmitted((await deploymentBinding(client, config))?.capability)
}

/** Whether this deployment can change what an existing Part has, as preparation decides. */
export function existingPartChangesDeployed(config: ManualConfig) {
  return async (client: PoolClient) =>
    existingPartChangesAdmitted((await deploymentBinding(client, config))?.capability)
}

/** Whether this deployment can create catalogue drafts, as preparation decides. */
export async function createsCatalogueDrafts(client: PoolClient, config: ManualConfig) {
  return catalogueCreationAdmitted((await deploymentBinding(client, config))?.capability)
}

/**
 * Whether Capture and Review offer catalogue drafts. `testSwitch` is `catalogueCreationSwitch`,
 * which only the owned test fake takes.
 */
export function catalogueDraftsDeployed(config: ManualConfig, testSwitch = false) {
  return async (client: PoolClient) => testSwitch || createsCatalogueDrafts(client, config)
}

export async function lockedCapture(client: PoolClient, config: ManualConfig, batchId: string) {
  const observed = await captureInTransaction(client, config, batchId)
  const source = {
    targetId: config.targetId,
    sourceId: observed.sourceId,
    originalSourceKey: observed.originalSourceKey,
  }
  const guard = await lockStockSource(client, source)
  const retained = await captureInTransaction(client, config, batchId, true)
  return { ...retained, source, guard }
}

/**
 * Blockers from the source's cumulative history: an unsettled earlier run, or a run that
 * claims a selected lot. Each names its run only when the operator may read it.
 */
export async function historyIssues(
  client: PoolClient,
  config: ManualConfig,
  source: Parameters<typeof stockSourceHistory>[1],
  material: ManualMaterial,
  activeRunId: string | null,
  claims: ClaimsReader = claimsReader(client),
): Promise<ManualIssueDto[]> {
  const history = await stockSourceHistory(
    client,
    source,
    material.effects.map((value) => value.contribution_key),
    claims,
  )
  const issues: ManualIssueDto[] = []
  const blocking = history.runs.find(
    (value) => value.state === 'queued' || value.state === 'recovery_required',
  )
  if (activeRunId || blocking) {
    issues.push(
      issue(
        'source_history_unsettled',
        'An earlier run holds this source. Inspect its original results before approving more stock.',
        null,
        activeRunId ?? blocking!.runId,
      ),
    )
  }
  for (const effect of material.effects) {
    const live = history.lots.get(effect.contribution_key)?.live
    if (!live) {
      continue
    }
    issues.push(
      issue(
        'original_contribution_already_approved',
        'This original contribution already has an approval. Inspect or recover that run; stock is never replenished.',
        effect.lot_id,
        live.runId,
      ),
    )
  }
  return redactRuns(client, config, issues)
}

export interface ReviewBinding {
  subjectId: string
  reviewId: string
  digest: string
}

export async function currentReviews(
  client: PoolClient,
  batchId: string,
  material: ManualMaterial,
): Promise<ReviewBinding[]> {
  const bindings: ReviewBinding[] = []
  for (const subject of material.subjects) {
    const result = await selectSubjectReviews(client, batchId, subject)
    const matching = result.find((row) => {
      verifyBytes(row.dependency_bytes, row.dependency_digest)
      return row.dependency_bytes.equals(subject.bytes)
    })
    if (matching) {
      bindings.push({
        subjectId: subject.subjectId,
        reviewId: matching.id,
        digest: subject.digest.toString('hex'),
      })
    }
  }
  return bindings
}

export function requireReviews(material: ManualMaterial, reviews: ReviewBinding[]) {
  if (reviews.length !== material.subjects.length) {
    fail('current_review_required', 409)
  }
}

export function stockPlan(
  binding: StockDeployment,
  sourceId: string,
  originalSourceKey: string,
  material: ManualMaterial,
): StockPlan {
  return {
    version: 'bench-stock-plan/1',
    deploymentId: binding.deploymentId,
    epoch: binding.epoch,
    targetId: binding.targetId,
    contextId: binding.contextId,
    continuity: binding.continuity,
    build: binding.build,
    capability: binding.capability,
    sourceId,
    originalSourceKey,
    operations: material.effects.map((value) => ({
      operationKey: value.lot_id,
      contributionKey: value.contribution_key,
      part: value.part_id ?? fail('unsupported_part_creation', 409),
      location: value.location_id,
      quantity: value.quantity,
      barcode: value.barcode,
    })),
  }
}
