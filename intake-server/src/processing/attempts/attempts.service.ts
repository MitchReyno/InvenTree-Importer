import { processingProfiles } from '#/processing/policy.ts'
import { createSessionAttempt } from '#/processing/sessions/session-attempts.service.ts'
import { isSessionProfile } from '#/processing/sessions/session-policy.ts'
import type { SessionInputVersion } from '#/processing/stage-policy.service.ts'
import type { AgentSettingsDto, ProcessingInputDto, SealedMatchDto } from '@invimport/contracts'
import { readAgentSettings } from '#/agents/settings.service.ts'
import { resolveSelection } from '#/agents/resolve-selection.ts'
import { nativeProfileId } from '#/agents/policy.ts'
import { randomUUID, createHmac } from 'node:crypto'
import type { PoolClient } from 'pg'
import { validate, type CaptureSnapshotDto } from '@invimport/contracts'
import type { CaptureBinding } from '#/capture/model.ts'
import { MIN_CHANNEL_SECRET_BYTES, MAX_PROCESSING_SNAPSHOT_BYTES } from '#/processing/limits.ts'
import {
  fail,
  mediaInputManifest,
  nativeInputManifest,
  mediaProfileId,
  researchProfileId,
  researchInputManifest,
  sealed,
  type Stage,
  type SelectedProcessingProfile,
} from '#/processing/model.ts'
import type { LockedMediaInputs } from '#/media/locked-inputs.service.ts'
import { insertInput } from '#/processing/inputs.repository.ts'
import { insertCommand } from '#/db/command.repository.ts'
import { insertAttempt } from './attempts.repository.ts'
import { createSession } from '#/agents/writes.service.ts'
import { insertDependency } from '#/processing/lanes.repository.ts'
import { insertOutbox } from '#/db/outbox.repository.ts'

export interface ProcessingConfig extends CaptureBinding {
  /** Separate private runner-channel root, never a target/provider credential or DTO. */
  channelSecret: string
  profileId?: SelectedProcessingProfile
  /** The shared API and worker route for the synthetic session profile. */
  syntheticRoute?: 'local' | 'bridge'
  approvedSourceUrls?: readonly string[]
  sourceProtectedOrigins?: readonly string[]
}

/** Whether a private runner channel secret is configured; attempts can't be sealed without one. */
export function processingChannelConfigured(config: Pick<ProcessingConfig, 'channelSecret'>) {
  return Buffer.byteLength(config.channelSecret) >= MIN_CHANNEL_SECRET_BYTES
}

export function channelToken(config: ProcessingConfig, attemptId: string): string {
  if (!processingChannelConfigured(config)) {
    fail('processing_channel_unconfigured', 503)
  }
  return createHmac('sha256', config.channelSecret)
    .update(`processing-channel/1:${attemptId}`)
    .digest('hex')
}

export async function createAttempt(
  client: PoolClient,
  config: ProcessingConfig,
  snapshot: CaptureSnapshotDto,
  job: { id: string; subject_id: string; stage: Stage },
  number: string,
  dependencies: string[],
  media: LockedMediaInputs,
  parentId: string | null = null,
  answerId: string | null = null,
  pinnedProposalIds: readonly string[] = [],
  {
    lockSettings = true,
    settings,
    inputVersion,
    match,
  }: {
    lockSettings?: boolean
    /** Settings already read in this transaction, so several attempts seal the same read. */
    settings?: AgentSettingsDto
    /** A session attempt's input version: the batch's lead's, or the configuration's. */
    inputVersion?: SessionInputVersion
    /** A `/7` lot's Match outcome and stage mode. */
    match?: SealedMatchDto
  } = {},
) {
  const selectedProfile = config.profileId ?? mediaProfileId
  if (isSessionProfile(selectedProfile)) {
    if (dependencies.length || answerId) {
      fail('unsupported_processing_input')
    }
    return createSessionAttempt(
      client,
      config,
      selectedProfile,
      snapshot,
      job,
      number,
      media,
      parentId,
      { pinnedProposalIds, lockSettings, settings, inputVersion, match },
    )
  }
  const attemptId = randomUUID()
  const inputId = randomUUID()
  const commandId = randomUUID()
  const restricted = selectedProfile === researchProfileId
  const native = selectedProfile === nativeProfileId
  const profile = processingProfiles[selectedProfile]
  const actualHandlerVersion = profile.handlerVersion
  const mediaDescriptor = { manifest: media.manifest, sha256: media.manifestDigest }
  const argumentsForInput = [
    snapshot,
    job.subject_id,
    job.stage,
    dependencies,
    answerId,
    mediaDescriptor,
  ] as const
  let manifestValue: ProcessingInputDto
  if (native) {
    const settings = await readAgentSettings(client, config, true)
    manifestValue = nativeInputManifest(...argumentsForInput, {
      revision: settings.revision,
      selection: resolveSelection(settings, job.stage),
    })
  } else if (restricted) {
    manifestValue = researchInputManifest(...argumentsForInput, config.approvedSourceUrls ?? [])
  } else {
    manifestValue = mediaInputManifest(...argumentsForInput, { allowCreate: true })
  }
  validate('ProcessingInput', manifestValue)
  const manifest = sealed(manifestValue)
  if (manifest.bytes.length > MAX_PROCESSING_SNAPSHOT_BYTES) {
    fail('processing_input_capacity', 422)
  }
  await insertInput(client, {
    id: inputId,
    batchId: snapshot.id,
    parentId,
    captureRevision: BigInt(snapshot.revision),
    manifestBytes: manifest.bytes,
    manifestDigest: manifest.digest,
  })
  const payload = sealed({
    schema_version: profile.commandSchemaVersion,
    job_id: job.id,
    attempt_id: attemptId,
    input_id: inputId,
    input_sha256: manifest.digest.toString('hex'),
    profile_id: selectedProfile,
    handler_version: actualHandlerVersion,
    command_id: commandId,
  })
  await insertCommand(client, {
    id: commandId,
    actorId: config.actorId,
    targetId: config.targetId,
    targetContextId: config.targetContextId,
    kind: answerId ? 'continue' : 'process',
    handlerVersion: actualHandlerVersion,
    workflowId: `processing:${attemptId}`,
    queueName: 'bench-research',
    payloadBytes: payload.bytes,
    payloadDigest: payload.digest,
  })
  await media.pinCommand(commandId)
  const channel = sealed(channelToken(config, attemptId))
  await insertAttempt(client, {
    id: attemptId,
    batchId: snapshot.id,
    jobId: job.id,
    number: BigInt(number),
    inputId,
    profileId: selectedProfile,
    commandId,
    channelDigest: channel.digest,
    state: 'queued',
  })
  if (native) {
    await createSession(client, attemptId)
  }
  for (const dependency of dependencies) {
    await insertDependency(client, {
      batchId: snapshot.id,
      attemptId,
      dependencyAttemptId: dependency,
    })
  }
  await insertOutbox(client, { commandId })
  return { attemptId, inputId, commandId }
}
