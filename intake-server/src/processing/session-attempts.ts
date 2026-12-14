import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import type { SealedMatchDto, AgentSettingsDto, CaptureSnapshotDto } from '@invimport/contracts'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { commands, outbox } from '#/db/schema.ts'
import { agentSessions } from '#/agents/schema.ts'
import { readAgentSettings, stepInstructionsFor } from '#/agents/settings.ts'
import { resolveSelection } from '#/agents/resolve-selection.ts'
import type { LockedMediaInputs } from '#/media/locked-inputs.service.ts'
import { channelToken, processingChannelConfigured, type ProcessingConfig } from './attempts.ts'
import { MAX_PROCESSING_SNAPSHOT_BYTES } from './limits.ts'
import { fail, sealed, type Stage } from './model.ts'
import { processingAttempts, processingInputs } from './schema.ts'
import { assembleBrief } from './brief.ts'
import { claimLotWork } from './lot-work.ts'
import { withdrawRetiredInstructions } from '#/agents/instructions.ts'
import { drainFenced } from '#/agents/vm-drain.ts'
import { briefPages, sealBrief, storeInputPages, type SealedBriefPage } from './brief-pages.ts'
import {
  configuredInputVersion,
  stageOnlyProfile,
  stagePacks,
  type SessionInputVersion,
} from './stage-policy.ts'
import { lotStageOf, sealedMatchFor } from './match-outcome.ts'
import {
  briefScope,
  stageInputManifest,
  sessionLeadInputManifest,
  sessionLotInputManifest,
  type SessionInputFields,
  type SessionInputProfile,
  type SessionLotStage,
  type SealedLotGroup,
} from './session-input.ts'
import {
  sessionCommandQueue,
  sessionHandlerVersion,
  type SessionProfileId,
  webAccess,
} from './session-policy.ts'

const LOT_STAGES: readonly Stage[] = ['research', 'images', 'inventory']
const WEB_OFF = { public_pages: false, prefer_datasheets: false }

interface SessionAttemptOptions {
  /** The Examine trigger reads the saved selection without locking the settings row. */
  lockSettings?: boolean
  /** Settings already read in this transaction, so several attempts seal the same read. */
  settings?: AgentSettingsDto
  /** The identity proposals a per-lot successor starts from; revisions arrive as inbox items. */
  pinnedProposalIds?: readonly string[]
  /** The input `prepareSessionAttempt` already sealed, so a caller can check before writing. */
  prepared?: SealedSessionInput
  /** The version the batch's pipeline follows (`batchInputVersion`); `/6` when omitted. */
  inputVersion?: SessionInputVersion
  /** The caller supersedes the job's attempts after sealing, so the brief shows that state. */
  superseding?: boolean
  /** A `/7` lot's Match outcome and stage mode; the stage's full mode with no outcome if omitted. */
  match?: SealedMatchDto
  /** The lot group a `/7` lot's input is sealed for at claim. */
  group?: SealedLotGroup
  /**
   * A claimed lot's step instructions as captured when it was queued (null for none), sealed
   * instead of the settings' text at claim.
   */
  queuedStep?: { text: string | null }
}

/**
 * A sealed session input: its canonical bytes and their digest, and for `/7` the brief pages
 * kept outside the manifest, which are written with it.
 */
export interface SealedSessionInput {
  bytes: Buffer
  digest: Buffer
  pages: readonly SealedBriefPage[]
  version: SessionInputVersion
}

type SessionJob = { id: string; subject_id: string | null; stage: Stage | 'examine' }

/**
 * Every decision a new session attempt makes before its first write: the profile, the stage, the
 * resolved selection, the sealed input and its size, and the runner channel. Start fresh's
 * preflight calls it too, so both refuse the same way in the same order.
 */
export async function prepareSessionAttempt(
  client: PoolClient,
  config: ProcessingConfig,
  profileId: SessionProfileId,
  snapshot: CaptureSnapshotDto,
  job: SessionJob,
  media: { manifest: string; manifestDigest: string },
  {
    lockSettings = true,
    pinnedProposalIds = [],
    settings: given,
    inputVersion = 'bench-intake-input/6',
    superseding = false,
    match,
    group,
    queuedStep,
  }: SessionAttemptOptions = {},
): Promise<SealedSessionInput> {
  // `shared-vm-agent/2` is retired: no new attempt is sealed for it.
  if (profileId === 'shared-vm-agent/2') {
    fail('agent_profile_retired', 409)
  }
  const lead = job.stage === 'examine' && job.subject_id === null
  // Reading and identifying are replaced by the batch-level Examine session.
  if (!lead && (job.subject_id === null || !LOT_STAGES.includes(job.stage as Stage))) {
    fail('unsupported_processing_stage', 422)
  }
  // Checked before provider settings: no saved setting makes an incompatible profile seal `/7`,
  // and a stage-only profile seals nothing else.
  if (inputVersion === 'bench-intake-input/7') {
    requireStageInputs(config, profileId)
  } else if (stageOnlyProfile(profileId)) {
    fail('unsupported_processing_profile', 422)
  }
  const descriptor = { manifest: media.manifest, sha256: media.manifestDigest }
  let profile: SessionInputProfile = { id: 'synthetic-session/1' }
  if (profileId !== 'synthetic-session/1') {
    const settings = given ?? (await readAgentSettings(client, config, lockSettings))
    const agent = resolveSelection(settings, job.stage)
    if (!agent) {
      fail('agent_settings_required', 409)
    }
    profile = {
      id: profileId,
      agent,
      settingsRevision: settings.revision,
      partDescriptionStyle: settings.part_description_style || undefined,
      stageInstructions: queuedStep
        ? (queuedStep.text ?? undefined)
        : stepInstructionsFor(settings, job.stage),
      // Only profiles with web access seal the saved values; every other profile seals both off.
      web: webAccess(profileId) === 'available' ? { ...settings.web } : WEB_OFF,
    }
  }
  const base = lead
    ? sessionLeadInputManifest(snapshot, descriptor, profile)
    : sessionLotInputManifest(
        snapshot,
        job.subject_id!,
        job.stage as SessionLotStage,
        descriptor,
        profile,
        pinnedProposalIds,
      )
  const manifest =
    inputVersion === 'bench-intake-input/7'
      ? await sealStageInput(client, config, snapshot, base, profileId, {
          supersedingJobId: superseding ? job.id : undefined,
          match: lead ? undefined : (match ?? sealedMatchFor(null, lotStageOf(job.stage))),
          group: lead ? undefined : group,
        })
      : { ...sealed(base), pages: [], version: 'bench-intake-input/6' as const }
  if (manifest.bytes.length > MAX_PROCESSING_SNAPSHOT_BYTES) {
    fail('processing_input_capacity', 422)
  }
  // Checked before any write, so a missing secret never leaves a half-made attempt to roll back.
  if (!processingChannelConfigured(config)) {
    fail('processing_channel_unconfigured', 503)
  }
  return manifest
}

/**
 * The configured profile's stage packs. Only a configuration that seals `/7` may write one, even
 * for a batch whose lead is `/7`: without it, the configured route can't run that pipeline.
 */
function requireStageInputs(config: ProcessingConfig, profileId: SessionProfileId) {
  const packs = stagePacks[profileId]
  if (!packs || configuredInputVersion(config) !== 'bench-intake-input/7') {
    return fail('unsupported_processing_profile', 422)
  }
  return packs
}

/**
 * A `/7` input: the `/6` manifest with its stage pack's digest and the brief, assembled now from
 * retained state. As many brief pages as fit stay in the manifest under the retained-input cap;
 * the rest go to the input's page store.
 */
async function sealStageInput(
  client: PoolClient,
  config: ProcessingConfig,
  snapshot: CaptureSnapshotDto,
  base: SessionInputFields,
  profileId: SessionProfileId,
  {
    supersedingJobId,
    match,
    group,
  }: {
    supersedingJobId: string | undefined
    match: SealedMatchDto | undefined
    group?: SealedLotGroup
  },
): Promise<SealedSessionInput> {
  const packs = requireStageInputs(config, profileId)
  const scope = { ...briefScope(base), supersedingJobId }
  const brief = await assembleBrief(client, config, snapshot, scope)
  const pages = briefPages(brief)
  for (let inline = pages.length; inline >= 0; inline -= 1) {
    const manifest = sealed(
      stageInputManifest(base, packs[scope.stage], sealBrief(brief, pages, inline), match, group),
    )
    if (manifest.bytes.length <= MAX_PROCESSING_SNAPSHOT_BYTES) {
      return { ...manifest, pages: pages.slice(inline), version: 'bench-intake-input/7' }
    }
  }
  return fail('processing_input_capacity', 422)
}

/**
 * A session attempt: `/6` input, `/5` command on the session queue, and its session. The batch's
 * Examine lead job has no subject and batch-scoped media; every other stage is per lot.
 */
/** Refuses new work for a drained profile, before the command's first write. */
export async function refuseWhileDraining(client: PoolClient, config: ProcessingConfig) {
  if (config.profileId && (await drainFenced(client, config.actorId, config.profileId))) {
    fail('vm_agent_draining', 409)
  }
}

export async function createSessionAttempt(
  client: PoolClient,
  config: ProcessingConfig,
  profileId: SessionProfileId,
  snapshot: CaptureSnapshotDto,
  job: SessionJob,
  number: string,
  media: LockedMediaInputs,
  parentId: string | null,
  options: SessionAttemptOptions = {},
) {
  // The last check: every boundary above refuses or skips first.
  if (await drainFenced(client, config.actorId, profileId)) {
    fail('vm_agent_draining', 409)
  }
  const manifest =
    options.prepared ??
    (await prepareSessionAttempt(client, config, profileId, snapshot, job, media, options))
  const attemptId = randomUUID()
  const inputId = randomUUID()
  const commandId = randomUUID()
  const db = queryDatabase(client)
  await executeDatabaseQuery(
    db.insert(processingInputs).values({
      id: inputId,
      batchId: snapshot.id,
      parentId,
      captureRevision: BigInt(snapshot.revision),
      manifestBytes: manifest.bytes,
      manifestDigest: manifest.digest,
    }),
  )
  await storeInputPages(client, inputId, manifest.pages)
  const payload = sealed({
    schema_version: 'bench-intake-processing-command/5',
    job_id: job.id,
    attempt_id: attemptId,
    input_id: inputId,
    input_sha256: manifest.digest.toString('hex'),
    profile_id: profileId,
    handler_version: sessionHandlerVersion,
    command_id: commandId,
  })
  await executeDatabaseQuery(
    db.insert(commands).values({
      id: commandId,
      actorId: config.actorId,
      targetId: config.targetId,
      targetContextId: config.targetContextId,
      kind: 'process',
      handlerVersion: sessionHandlerVersion,
      workflowId: `processing:${attemptId}`,
      queueName: sessionCommandQueue,
      payloadBytes: payload.bytes,
      payloadDigest: payload.digest,
    }),
  )
  await media.pinCommand(commandId)
  const channel = sealed(channelToken(config, attemptId))
  await executeDatabaseQuery(
    db.insert(processingAttempts).values({
      id: attemptId,
      batchId: snapshot.id,
      jobId: job.id,
      number: BigInt(number),
      inputId,
      profileId,
      commandId,
      channelDigest: channel.digest,
      state: 'queued',
    }),
  )
  await executeDatabaseQuery(
    db
      .insert(agentSessions)
      .values({ attemptId, sessionState: 'queued', sessionLineageId: job.id }),
  )
  await executeDatabaseQuery(db.insert(outbox).values({ commandId }))
  // A `/7` attempt isn't given what an earlier attempt left pending for a group since retired.
  if (manifest.version === 'bench-intake-input/7') {
    await withdrawRetiredInstructions(client, job.id)
  }
  return { attemptId, inputId, commandId }
}

/** One lot a group claim takes: its job, the media it locked and the input sealed for it. */
export interface GroupMemberInput {
  job: { id: string; subject_id: string; stage: 'research' | 'images' }
  media: LockedMediaInputs
  prepared: SealedSessionInput
  /** The lot's input before this one, for the input chain. */
  parentInputId: string | null
}

/**
 * A lot group's attempt, in the claim's transaction on the `agent_writer` connection: each lot's
 * own sealed input (named by its membership), one attempt on the first lot's job (the anchor,
 * which only satisfies the earlier one-job constraints), its command and outbox entry, the
 * group's own session lineage and its session, and every lot job pointing at the attempt.
 */
export async function createLotGroupAttempt(
  client: PoolClient,
  config: ProcessingConfig,
  profileId: SessionProfileId,
  snapshot: CaptureSnapshotDto,
  stage: 'research' | 'images',
  lotsPerSession: number,
  members: readonly GroupMemberInput[],
  /** The group's whole media scope, pinned to its command. */
  groupMedia: LockedMediaInputs,
  /** The queue entries the claim read, which the attempt takes by their generations. */
  entries: readonly { jobId: string; generation: string }[],
) {
  const db = queryDatabase(client)
  const anchor = members[0]
  const attemptId = randomUUID()
  const commandId = randomUUID()
  const lineageId = randomUUID()
  const inputIds: string[] = []
  for (const member of members) {
    const inputId = randomUUID()
    inputIds.push(inputId)
    await executeDatabaseQuery(
      db.insert(processingInputs).values({
        id: inputId,
        batchId: snapshot.id,
        parentId: member.parentInputId,
        captureRevision: BigInt(snapshot.revision),
        manifestBytes: member.prepared.bytes,
        manifestDigest: member.prepared.digest,
      }),
    )
    await storeInputPages(client, inputId, member.prepared.pages)
  }
  const numbers = await client.query<{ next: string }>(
    'SELECT (coalesce(max(number),0)+1)::text AS next FROM public.processing_attempt WHERE job_id=$1',
    [anchor.job.id],
  )
  const payload = sealed({
    schema_version: 'bench-intake-processing-command/5',
    job_id: anchor.job.id,
    attempt_id: attemptId,
    input_id: inputIds[0],
    input_sha256: anchor.prepared.digest.toString('hex'),
    profile_id: profileId,
    handler_version: sessionHandlerVersion,
    command_id: commandId,
  })
  await executeDatabaseQuery(
    db.insert(commands).values({
      id: commandId,
      actorId: config.actorId,
      targetId: config.targetId,
      targetContextId: config.targetContextId,
      kind: 'process',
      handlerVersion: sessionHandlerVersion,
      workflowId: `processing:${attemptId}`,
      queueName: sessionCommandQueue,
      payloadBytes: payload.bytes,
      payloadDigest: payload.digest,
    }),
  )
  await groupMedia.pinCommand(commandId)
  const channel = sealed(channelToken(config, attemptId))
  await executeDatabaseQuery(
    db.insert(processingAttempts).values({
      id: attemptId,
      batchId: snapshot.id,
      jobId: anchor.job.id,
      number: BigInt(numbers.rows[0].next),
      inputId: inputIds[0],
      profileId,
      commandId,
      channelDigest: channel.digest,
      state: 'queued',
    }),
  )
  // The anchor's membership comes from the attempt's insert; every other lot's names its input.
  for (const [index, member] of members.entries()) {
    if (index > 0) {
      await client.query(
        `INSERT INTO public.processing_attempt_lot(attempt_id,job_id,input_id) VALUES($1,$2,$3)`,
        [attemptId, member.job.id, inputIds[index]],
      )
    }
  }
  await client.query(
    `INSERT INTO public.agent_session_lineage(id,batch_id,kind,stage) VALUES($1,$2,'group',$3)`,
    [lineageId, snapshot.id, stage],
  )
  await client.query(
    `INSERT INTO public.processing_lot_group(attempt_id,lineage_id,stage,lots_per_session)
     VALUES($1,$2,$3,$4)`,
    [attemptId, lineageId, stage, lotsPerSession],
  )
  await executeDatabaseQuery(
    db
      .insert(agentSessions)
      .values({ attemptId, sessionState: 'queued', sessionLineageId: lineageId }),
  )
  await executeDatabaseQuery(db.insert(outbox).values({ commandId }))
  await claimLotWork(client, attemptId, entries)
  // Each lot's new conversation isn't given what an earlier one left pending for a retired group.
  for (const member of members) {
    await withdrawRetiredInstructions(client, member.job.id)
  }
  return { attemptId, lineageId, commandId, inputIds }
}
