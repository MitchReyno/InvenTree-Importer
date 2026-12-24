import {
  insertRecoveryDispatch,
  insertStartDispatch,
  lockRunDispatchDecision,
  selectCommandDispatch,
} from './dispatches.repository.ts'
import { insertCommand } from '#/db/command.repository.ts'
import { insertOutbox } from '#/db/outbox.repository.ts'
import { sha256 } from '#/digest.ts'
import { RECOVERY_KIND, DISPATCH_QUEUE, recoveryWorkflowId } from './recovery-command.ts'
import { selectSupportedRecovery } from '#/execution/effects/effects-recovery.service.ts'
import { isStepChoice } from '#/execution/effects/step-recovery.ts'
import { publishManualRun } from './events.service.ts'
import { randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
import { canonical } from '@invimport/contracts/json'
import type { ManualRunDto } from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import { idempotent } from '#/db/authority.ts'
import { fail } from '#/capture/model.ts'
import { selectAttachmentRecovery } from '#/execution/attachments/attachment-recovery.service.ts'
import { cancelRun, loadRun, lockRun, selectRecovery } from '#/execution/authority.service.ts'
import { lockedCapture, type ManualConfig } from './authority.service.ts'
import { manualRunSnapshot, runIdentity } from './runs.service.ts'

export async function runCommand(
  pool: Pool,
  config: ManualConfig,
  runId: string,
  key: string,
  input: {
    expected_run_revision: string
    operation_keys?: string[]
    attachment_keys?: string[]
    effect_keys?: string[]
    assessment_keys?: string[]
  },
  action: 'start' | 'cancel' | 'recover',
  /** Refuses unless the operator's access was just checked. It asks InvenTree, so it runs first. */
  requireFreshAccess?: () => Promise<void>,
) {
  const payload = {
    ...input,
    ...(input.effect_keys ? { effect_keys: [...input.effect_keys].sort() } : {}),
    ...(input.assessment_keys ? { assessment_keys: [...input.assessment_keys].sort() } : {}),
    ...(input.operation_keys ? { operation_keys: [...input.operation_keys].sort() } : {}),
    ...(input.attachment_keys ? { attachment_keys: [...input.attachment_keys].sort() } : {}),
  }
  const needsCheck = requireFreshAccess && action !== 'cancel'
  if (needsCheck && !(action === 'start' && (await startAccepted(pool, config, runId)))) {
    // This server checks only read permissions, but another could still run what is queued here.
    if (!config.deploymentId) {
      fail('run_writes_unavailable', 409)
    }
    await requireFreshAccess()
  }
  return transaction(pool, (client) =>
    idempotent(
      client,
      {
        actorId: config.actorId,
        action: `manual_${action}`,
        resourceKey: `${config.targetId}:${config.targetContextId}:${runId}`,
        key,
      },
      payload,
      async () => {
        const identity = await runIdentity(client, config, runId)
        // First, as the runner takes it: a cancellation or a new recovery lands wholly before or
        // after the runner decides a dispatch of this run, which may lock the target meanwhile.
        await lockRunDispatchDecision(client, runId)
        await lockedCapture(client, config, identity.row.batch_id)
        const authority = await lockRun(client, runId)
        const current = await manualRunSnapshot(client, config, runId)
        if (current.revision !== input.expected_run_revision) {
          fail('revision_conflict', 412)
        }
        const accepted = {
          run_id: runId,
          approval_id: current.approval_id,
          preparation_id: current.preparation_id,
        }
        if (action === 'cancel') {
          // TODO(#1173): a waiting inspection of a completed run returns here and is never revoked.
          if (current.state === 'settled_complete') {
            return accepted
          }
          await cancelRun(client, runId, config.actorId)
          await publishManualRun(client, runId)
          return accepted
        }
        if (action === 'start') {
          const existing = await selectCommandDispatch(client, authority)
          if (existing[0] || current.state === 'settled_complete') {
            return accepted
          }
          if (current.state !== 'queued') {
            fail('original_recovery_required', 409)
          }
          const bytes = Buffer.from(canonical([]))
          await insertStartDispatch(client, randomUUID(), runId, config, authority, bytes)
          await publishManualRun(client, runId)
          return accepted
        }
        const selectedEffects = payload.effect_keys ?? []
        const selectedAssessments = payload.assessment_keys ?? []
        const selected = payload.operation_keys ?? []
        const selectedAttachments = payload.attachment_keys ?? []
        if (
          (!selected.length &&
            !selectedAttachments.length &&
            !selectedEffects.length &&
            !selectedAssessments.length) ||
          [selected, selectedAttachments, selectedEffects, selectedAssessments].filter(
            (keys) => keys.length,
          ).length !== 1 ||
          selectedEffects.some((key) => !resumableAction(current, key)) ||
          selectedAssessments.some(
            (key) =>
              current.supported_effects?.find((effect) => effect.operation_key === key)
                ?.recovery_action !== 'verify_effect',
          ) ||
          selectedAttachments.some(
            (artifactKey) =>
              !current.attachments?.find((attachment) => attachment.artifact_key === artifactKey)
                ?.recovery_action,
          ) ||
          selected.some(
            (operationKey) =>
              !current.operations.find((value) => value.operation_key === operationKey)
                ?.recovery_allowed,
          )
        ) {
          fail('create_not_recoverable', 409)
        }
        const recoveryIds: string[] = []
        for (const effectKey of selectedEffects) {
          recoveryIds.push(
            await selectSupportedRecovery(
              client,
              runId,
              effectKey,
              config.actorId,
              requireResumableAction(current, effectKey),
            ),
          )
        }
        for (const effectKey of selectedAssessments) {
          recoveryIds.push(
            await selectSupportedRecovery(
              client,
              runId,
              effectKey,
              config.actorId,
              'verify_effect',
            ),
          )
        }
        for (const operationKey of selected) {
          recoveryIds.push(await selectRecovery(client, runId, operationKey, config.actorId))
        }
        for (const artifactKey of selectedAttachments) {
          recoveryIds.push(
            await selectAttachmentRecovery(client, runId, artifactKey, config.actorId),
          )
        }
        const dispatchId = randomUUID()
        const commandId = randomUUID()
        const bytes = Buffer.from(
          canonical({
            runId,
            approvalId: authority.approvalId,
            planDigest: identity.preparation.preview.plan_sha256,
            dispatchId,
            recoveryIds,
          }),
        )
        await insertCommand(client, {
          id: commandId,
          actorId: config.actorId,
          targetId: config.targetId,
          targetContextId: config.targetContextId,
          kind: RECOVERY_KIND,
          handlerVersion: authority.plan.build,
          workflowId: recoveryWorkflowId(dispatchId),
          queueName: DISPATCH_QUEUE,
          payloadBytes: bytes,
          payloadDigest: sha256(bytes),
        })
        await insertOutbox(client, { commandId })
        const recoveryBytes = Buffer.from(canonical(recoveryIds))
        await insertRecoveryDispatch(client, dispatchId, runId, config, commandId, recoveryBytes)
        await publishManualRun(client, runId)
        return accepted
      },
    ),
  )
}

/** Whether this run was started already, so starting it again only returns the first result. */
function startAccepted(pool: Pool, config: ManualConfig, runId: string) {
  return transaction(pool, async (client) => {
    await runIdentity(client, config, runId)
    const dispatches = await selectCommandDispatch(client, await loadRun(client, runId))
    return dispatches.length > 0
  })
}

/** The action a validated `effect_keys` entry selects; the check above already refused others. */
function requireResumableAction(current: ManualRunDto, key: string) {
  const action = resumableAction(current, key)
  if (!action) {
    fail('create_not_recoverable', 409)
  }
  return action
}

function resumableAction(current: ManualRunDto, key: string) {
  const action = current.supported_effects?.find(
    (effect) => effect.operation_key === key,
  )?.recovery_action
  return action === 'resume_effect' || isStepChoice(action) ? action : null
}
