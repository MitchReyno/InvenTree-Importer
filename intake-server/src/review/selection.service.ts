import { claimsReader, type ClaimsReader } from '#/execution/claims.service.ts'
import { capabilityAdmits } from '#/execution/effects/effects-capability.ts'
import type { PoolClient } from 'pg'
import { cutoverWriterRefusal } from '#/execution/cutover-policy.service.ts'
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
      issue(
        'unsupported_capability',
        'Stock execution is available only for a separately configured owned fake target.',
      ),
    )
  }
  const writerRefusal = binding ? await cutoverWriterRefusal(client, binding) : null
  if (writerRefusal === 'cutover_not_switched') {
    issues.push(
      issue(
        'effects_cutover_pending',
        'This target still writes through its earlier deployment. Prepare with it until the switch to the new one is recorded.',
      ),
    )
  }
  const capability = binding?.capability
  if (binding) {
    for (const [lotId, stock] of material.stockDetails) {
      issues.push(...stockDetailIssues(lotId, stock, capability))
    }
  }
  const locationRefused =
    Boolean(material.locations.length) && !capabilityAdmits(capability, 'create_location')
  const companyRefused =
    Boolean(material.companies.length) && !capabilityAdmits(capability, 'create_company')
  if (locationRefused || companyRefused) {
    issues.push(
      issue(
        'record_creation_unavailable',
        'Creating a new location or supplier is not available for this target. Choose an existing record, or keep the draft for later.',
      ),
    )
  }
  if (material.parts.length && !capabilityAdmits(capability, 'create_part')) {
    issues.push(
      issue(
        'unsupported_part_creation',
        'This deployment does not support explicit Part creation.',
      ),
    )
  }
  // Retained media is carried as a stock or Part attachment.
  const mediaAdmitted =
    capabilityAdmits(capability, 'stock_attachment') ||
    capabilityAdmits(capability, 'part_attachment')
  if (material.mediaInputs?.size && !mediaAdmitted) {
    issues.push(
      issue(
        'unsupported_media_capability',
        'This retained media scope needs the separately qualified owned fake media capability.',
      ),
    )
  }
  const partAttachmentSelected = [...(material.mediaInputs?.values() ?? [])].some((inputs) =>
    inputs.attachments.some((selection) => selection.destination === 'part_attachment'),
  )
  if (partAttachmentSelected && !capabilityAdmits(capability, 'part_attachment')) {
    issues.push(
      issue(
        'unsupported_part_attachment',
        'This deployment does not support Part attachments. Decline the Part attachment or use the owned fake effects capability.',
      ),
    )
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
