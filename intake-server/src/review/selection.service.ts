import { claimsReader, type ClaimsReader } from '#/execution/claims.service.ts'
import type { PoolClient } from 'pg'
import type { ManualPrepareScopeDto, ManualScopeDto } from '@invimport/contracts'
import { fail } from '#/capture/model.ts'
import { valueNotices } from '#/processing/value-notices.service.ts'
import { issue, unresolvedWarnings, type ManualMaterial } from './model.ts'
import {
  lockedCapture,
  deploymentBinding,
  historyIssues,
  type ManualConfig,
} from './authority.service.ts'
import { stockDetailIssues } from './stock-details.ts'
import { materializeWithMedia } from './media/media-material.service.ts'

/** Idempotency scope for one manual command on a batch, or on a preparation for approval. */
export function commandScope(
  config: ManualConfig,
  action: string,
  resourceId: string,
  key: string,
) {
  return {
    actorId: config.actorId,
    action,
    resourceKey: `${config.targetId}:${config.targetContextId}:${resourceId}`,
    key,
  }
}

/** Sorts lot ids so the same selection in any order is the same command payload. */
export function normalizedScope(input: ManualScopeDto | ManualPrepareScopeDto) {
  return { ...input, selected_lot_ids: [...input.selected_lot_ids].sort() }
}

/** A warning blocks review and preparation until fixed or dismissed with a reason. */
export function warningIssues(material: ManualMaterial) {
  return unresolvedWarnings(material).map((warning) =>
    issue('warning_unresolved', warning.message, warning.lotId),
  )
}

export async function checkedSelection(
  client: PoolClient,
  config: ManualConfig,
  batchId: string,
  input: ManualScopeDto,
  claims: ClaimsReader = claimsReader(client),
) {
  const capture = await lockedCapture(client, config, batchId)
  if (capture.snapshot.revision !== input.expected_batch_revision) {
    fail('revision_conflict', 412)
  }
  // An override exposed by staleness, or that its writer missed, is told before the plan is read.
  await valueNotices(client, config, {
    capture: capture.snapshot,
    lotIds: input.selected_lot_ids,
  })
  const material = await materializeWithMedia(
    client,
    config,
    capture.snapshot,
    input.selected_lot_ids,
  )
  const binding = await deploymentBinding(client, config)
  const issues = [...material.issues, ...warningIssues(material)]
  if (!binding) {
    issues.push(
      issue('unsupported_capability', 'This target has no deployment that can add stock.'),
    )
  }
  if (binding) {
    for (const [lotId, stock] of material.stockDetails) {
      issues.push(...stockDetailIssues(lotId, stock, binding.capability))
    }
  }
  issues.push(
    ...(await historyIssues(
      client,
      config,
      capture.source,
      material,
      capture.guard.activeRunId,
      claims,
    )),
  )
  return { capture, material, binding, issues }
}
