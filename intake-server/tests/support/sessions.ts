import { createHash, randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import type { CaptureSnapshotDto, SealedMatchDto, SessionInputDto } from '@invimport/contracts'
import type { processingFixture } from './processing.ts'
import { processingSubjectScope, sealed } from '#/processing/model.ts'
import { transaction } from '#/db/database.ts'
import { resolveBatchMediaInputs, resolveMediaInputs } from '#/media/inputs.service.ts'
import {
  briefScope,
  sessionInputV6,
  sessionLeadInputManifest,
  sessionLotInputManifest,
  stageInputManifest,
  type SessionInputFields,
  type SessionInputProfile,
  type SessionLotStage,
} from '#/processing/session-input.ts'
import type { CaptureBinding } from '#/capture/model.ts'
import { appendSessionOutbox } from '#/agents/tools/outbox.service.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { assembleBrief } from '#/processing/brief/brief.service.ts'
import {
  briefPages,
  sealBrief,
  storeInputPages,
  type SealedBriefPage,
} from '#/processing/brief/brief-pages.service.ts'
import { triggerExamine } from '#/processing/examine-trigger.service.ts'
import { MAX_PROCESSING_SNAPSHOT_BYTES } from '#/processing/limits.ts'
import { lotStageOf, sealedMatchFor } from '#/processing/match-outcome.ts'
import type { SessionProfileId } from '#/processing/sessions/session-policy.ts'
import { stageOnlyProfile, stagePacks } from '#/processing/stage-policy.service.ts'

type ProcessingFixture = Awaited<ReturnType<typeof processingFixture>>
/** What the session helpers use, so the processing and manual fixtures both fit. */
type Fixture = Pick<ProcessingFixture, 'db' | 'identity'> & { config: CaptureBinding }
type SeededCapture = Awaited<ReturnType<ProcessingFixture['seedCapture']>>
type Capture = Pick<SeededCapture, 'batch' | 'packetA'>

type OptionalWeb<Profile> = Profile extends { web: infer Web }
  ? Omit<Profile, 'web'> & { web?: Web }
  : never

/** A session profile as a test names it: without `web`, its input seals both settings off. */
export type FixtureProfile = OptionalWeb<SessionInputProfile>

/** The profile a fixture input seals, with the web settings every session input carries. */
export function sealedProfile(profile: FixtureProfile): SessionInputProfile {
  return {
    ...profile,
    web: profile.web ?? { public_pages: false, prefer_datasheets: false },
  } as SessionInputProfile
}

/** A sealed input as a helper stores it: its manifest, canonical bytes and any stored pages. */
interface SeededInput {
  manifest: SessionInputDto
  bytes: Buffer
  digest: Buffer
  pages: readonly SealedBriefPage[]
}

/**
 * A stage-only profile's `/7` input, sealed as `sealStageInput` seals one
 * (`src/processing/sessions/session-attempts.service.ts`): its stage pack's digest and the brief
 * assembled from retained state, with as many pages inline as fit under the input cap.
 */
async function stageInput(
  client: PoolClient,
  fixture: Fixture,
  snapshot: CaptureSnapshotDto,
  base: SessionInputFields,
  match: SealedMatchDto | undefined,
): Promise<SeededInput> {
  const packs = stagePacks[base.profile_id as SessionProfileId]
  if (!packs || !('profileId' in fixture.config)) {
    throw new Error('stage_input_needs_processing_fixture')
  }
  const scope = briefScope(base)
  const brief = await assembleBrief(client, fixture.config as ProcessingConfig, snapshot, scope)
  const pages = briefPages(brief)
  for (let inline = pages.length; inline >= 0; inline -= 1) {
    const manifest = stageInputManifest(
      base,
      packs[scope.stage],
      sealBrief(brief, pages, inline),
      match,
    )
    const input = sealed(manifest)
    if (input.bytes.length <= MAX_PROCESSING_SNAPSHOT_BYTES) {
      return { manifest, ...input, pages: pages.slice(inline) }
    }
  }
  throw new Error('stage_input_too_large')
}

/**
 * A lot's sealed input. A stage-only profile's is the `/7` input `prepareSessionAttempt` seals
 * for a lot Match has never seen: no outcome and the stage's full mode (`sealedMatchFor`,
 * `src/processing/match-outcome.ts`). The claim never starts such a session (`matchGate`,
 * `src/processing/match/gate.service.ts`), so one seeded as running stands for its rows only.
 */
async function lotInput(
  client: PoolClient,
  fixture: Fixture,
  capture: Capture,
  lotId: string,
  stage: SessionLotStage,
  profile: SessionInputProfile,
): Promise<SeededInput> {
  // A lot linked to a shared Part takes the Part's media scope too.
  const media = await resolveMediaInputs(
    client,
    fixture.config,
    capture.batch.id,
    processingSubjectScope(capture.batch, lotId),
  )
  const base = sessionLotInputManifest(
    capture.batch,
    lotId,
    stage,
    { manifest: media.bytes.toString('utf8'), sha256: media.digest.toString('hex') },
    profile,
  )
  if (stageOnlyProfile(profile.id)) {
    return stageInput(client, fixture, capture.batch, base, sealedMatchFor(null, lotStageOf(stage)))
  }
  const manifest = sessionInputV6(base)
  return { manifest, ...sealed(manifest), pages: [] }
}

/** A research session for one lot, seeded as the migration owner. */
export async function lotSession(
  fixture: Fixture,
  capture: Capture,
  lot: { id: string },
  options: {
    state?: 'running' | 'queued'
    profile?: FixtureProfile
    stage?: SessionLotStage
  } = {},
) {
  const state = options.state ?? 'running'
  const stage = options.stage ?? 'research'
  const profile = sealedProfile(options.profile ?? { id: 'synthetic-session/1' })
  const ids = {
    job: randomUUID(),
    attempt: randomUUID(),
    input: randomUUID(),
    command: randomUUID(),
  }
  return transaction(fixture.db.pool, async (client) => {
    const input = await lotInput(client, fixture, capture, lot.id, stage, profile)
    const command = sealed({ fixture: 'session-tools-command', attempt_id: ids.attempt })
    await client.query(
      'INSERT INTO processing_input(id,batch_id,capture_revision,manifest_bytes,manifest_digest) VALUES($1,$2,$3,$4,$5)',
      [ids.input, capture.batch.id, capture.batch.revision, input.bytes, input.digest],
    )
    await storeInputPages(client, ids.input, input.pages)
    await client.query(
      `INSERT INTO command(id,actor_id,target_id,target_context_id,kind,handler_version,workflow_id,queue_name,payload_bytes,payload_digest)
       VALUES($1,$2,$3,$4,'process','processing/5',$5,'bench-sessions',$6,$7)`,
      [
        ids.command,
        fixture.identity.actor,
        fixture.identity.target,
        fixture.identity.context,
        `processing:${ids.attempt}`,
        command.bytes,
        command.digest,
      ],
    )
    await client.query(
      'INSERT INTO processing_job(id,batch_id,subject_id,stage,current_attempt_id,state) VALUES($1,$2,$3,$4,$5,$6)',
      [ids.job, capture.batch.id, lot.id, stage, ids.attempt, state],
    )
    await client.query(
      `INSERT INTO processing_attempt(id,batch_id,job_id,number,input_id,profile_id,command_id,channel_digest,state)
       VALUES($1,$2,$3,1,$4,$5,$6,$7,$8)`,
      [
        ids.attempt,
        capture.batch.id,
        ids.job,
        ids.input,
        profile.id,
        ids.command,
        input.digest,
        state,
      ],
    )
    await client.query(
      'INSERT INTO agent_session(attempt_id,session_state,session_lineage_id) VALUES($1,$2,$3)',
      [ids.attempt, state, ids.job],
    )
    return { ...ids, manifest: input.manifest }
  })
}

/** A ready photo whose preview has the given size, as the decoder would leave it. */
export async function seedPhoto(
  fixture: Fixture,
  batchId: string,
  size: { width: number; height: number },
  label = 'Photo',
  /** How long ago decoding finished; the Examine quiet period counts from it. */
  readySecondsAgo = 0,
  content?: { original: Buffer; preview: Buffer },
) {
  const ids = { evidence: randomUUID(), version: randomUUID(), decode: randomUUID() }
  const digest = createHash('sha256')
    .update(content?.original ?? ids.version)
    .digest()
  const previewDigest = content ? createHash('sha256').update(content.preview).digest() : digest
  await transaction(fixture.db.pool, async (client) => {
    await client.query('INSERT INTO media_batch(batch_id) VALUES($1) ON CONFLICT DO NOTHING', [
      batchId,
    ])
    await client.query(
      'INSERT INTO media_blob(digest,byte_size) VALUES($1,$2) ON CONFLICT DO NOTHING',
      [digest, content?.original.length.toString() ?? '64'],
    )
    if (content) {
      await client.query(
        'INSERT INTO media_blob(digest,byte_size) VALUES($1,$2) ON CONFLICT DO NOTHING',
        [previewDigest, content.preview.length.toString()],
      )
    }
    await client.query(
      'INSERT INTO media_evidence(id,batch_id,label,actor_id) VALUES($1,$2,$3,$4)',
      [ids.evidence, batchId, label, fixture.identity.actor],
    )
    await client.query(
      `INSERT INTO media_version(id,batch_id,evidence_id,kind,blob_digest,media_type,actor_id)
       VALUES($1,$2,$3,'original',$4,'image/png',$5)`,
      [ids.version, batchId, ids.evidence, digest, fixture.identity.actor],
    )
    await client.query(
      "INSERT INTO media_decode_command(id,batch_id,version_id,build) VALUES($1,$2,$3,'observation-fixture/1')",
      [ids.decode, batchId, ids.version],
    )
    await client.query(
      `INSERT INTO media_decode_result(command_id,state,decoder_build,created_at)
       VALUES($1,'ready','observation-fixture/1',now()-make_interval(secs => $2))`,
      [ids.decode, readySecondsAgo],
    )
    await client.query(
      `INSERT INTO media_preview(id,batch_id,version_id,command_id,page,width,height,blob_digest)
       VALUES($1,$2,$3,$4,1,$5,$6,$7)`,
      [randomUUID(), batchId, ids.version, ids.decode, size.width, size.height, previewDigest],
    )
  })
  return ids
}

/**
 * The Examine lead's sealed input. A stage-only profile's is the `/7` lead input
 * `prepareSessionAttempt` seals: the lead's own manifest over the batch's media scope, and no
 * Match state. Earlier profiles keep a lot manifest switched to the batch-level Examine scope;
 * batch-scoped media pinning is the lead job's own concern.
 */
async function leadInput(
  client: PoolClient,
  fixture: Fixture,
  capture: Capture,
  profile: SessionInputProfile,
): Promise<SeededInput> {
  if (stageOnlyProfile(profile.id)) {
    const media = await resolveBatchMediaInputs(client, fixture.config, capture.batch.id)
    const base = sessionLeadInputManifest(
      capture.batch,
      { manifest: media.bytes.toString('utf8'), sha256: media.digest.toString('hex') },
      profile,
    )
    return stageInput(client, fixture, capture.batch, base, undefined)
  }
  const media = await resolveMediaInputs(
    client,
    fixture.config,
    capture.batch.id,
    processingSubjectScope(capture.batch, capture.packetA.id),
  )
  const lot = sessionInputV6(
    sessionLotInputManifest(
      capture.batch,
      capture.packetA.id,
      'research',
      { manifest: media.bytes.toString('utf8'), sha256: media.digest.toString('hex') },
      profile,
    ),
  )
  const manifest = {
    ...lot,
    stage: 'examine',
    subject_id: null,
    subject: null,
    linked_part: null,
  } as unknown as SessionInputDto
  return { manifest, ...sealed(manifest), pages: [] }
}

/**
 * Queued `/7` Examine leads, one for each batch, sealed by the Examine trigger itself
 * (`triggerExamine`, `src/processing/examine-trigger.service.ts`) once each batch holds a ready
 * photo. It is the session a stage-only profile's batch starts with, and the only one of its
 * sessions that runs before Match has settled. The saved agent settings must resolve a provider.
 */
export async function triggeredLeads(fixture: ProcessingFixture, batchIds: readonly string[]) {
  for (const batchId of batchIds) {
    const ready = await fixture.db.pool.query(
      'SELECT 1 FROM media_version WHERE batch_id=$1 LIMIT 1',
      [batchId],
    )
    if (!ready.rowCount) {
      await seedPhoto(fixture, batchId, { width: 320, height: 240 })
    }
  }
  const swept = await triggerExamine(fixture.writer.pool, fixture.config, { quietMs: 0 })
  const leads: { job: string; attempt: string; batch: string }[] = []
  for (const batchId of batchIds) {
    const rows = await fixture.db.pool.query<{ id: string; current_attempt_id: string }>(
      "SELECT id,current_attempt_id FROM processing_job WHERE batch_id=$1 AND stage='examine'",
      [batchId],
    )
    if (!rows.rows[0]) {
      throw new Error(`examine_lead_not_sealed: ${JSON.stringify(swept)}`)
    }
    leads.push({ job: rows.rows[0].id, attempt: rows.rows[0].current_attempt_id, batch: batchId })
  }
  return leads
}

/** The batch's Examine lead session: a batch-scoped job with no subject. */
export async function leadSession(
  fixture: Fixture,
  capture: Capture,
  options: {
    state?: 'running' | 'queued'
    profile?: FixtureProfile
  } = {},
) {
  const state = options.state ?? 'running'
  const profile = sealedProfile(options.profile ?? { id: 'synthetic-session/1' })
  const ids = {
    job: randomUUID(),
    attempt: randomUUID(),
    input: randomUUID(),
    command: randomUUID(),
  }
  await transaction(fixture.db.pool, async (client) => {
    const input = await leadInput(client, fixture, capture, profile)
    const command = sealed({ fixture: 'lead-session-command', attempt_id: ids.attempt })
    await client.query(
      'INSERT INTO processing_input(id,batch_id,capture_revision,manifest_bytes,manifest_digest) VALUES($1,$2,$3,$4,$5)',
      [ids.input, capture.batch.id, capture.batch.revision, input.bytes, input.digest],
    )
    await storeInputPages(client, ids.input, input.pages)
    await client.query(
      `INSERT INTO command(id,actor_id,target_id,target_context_id,kind,handler_version,workflow_id,queue_name,payload_bytes,payload_digest)
       VALUES($1,$2,$3,$4,'process','processing/5',$5,'bench-sessions',$6,$7)`,
      [
        ids.command,
        fixture.identity.actor,
        fixture.identity.target,
        fixture.identity.context,
        `processing:${ids.attempt}`,
        command.bytes,
        command.digest,
      ],
    )
    await client.query(
      "INSERT INTO processing_job(id,batch_id,subject_id,stage,current_attempt_id,state) VALUES($1,$2,NULL,'examine',$3,$4)",
      [ids.job, capture.batch.id, ids.attempt, state],
    )
    await client.query(
      `INSERT INTO processing_attempt(id,batch_id,job_id,number,input_id,profile_id,command_id,channel_digest,state)
       VALUES($1,$2,$3,1,$4,$5,$6,$7,$8)`,
      [
        ids.attempt,
        capture.batch.id,
        ids.job,
        ids.input,
        profile.id,
        ids.command,
        input.digest,
        state,
      ],
    )
    await client.query(
      'INSERT INTO agent_session(attempt_id,session_state,session_lineage_id) VALUES($1,$2,$3)',
      [ids.attempt, state, ids.job],
    )
  })
  return ids
}

/** A one-step question in brief: a `quantity` asks for a number, a `clarification` for text. */
export interface OneStepAsk {
  kind: 'quantity' | 'clarification'
  subject_id: string | null
  prompt: string
  reason: string
  fields: string[]
  assumption: string
}

/** The one-step question the `ask` tool takes for `ask`. */
export function oneStepAsk(ask: OneStepAsk) {
  return {
    schema_version: 'bench-intake-question/2',
    subject_id: ask.subject_id,
    reason: ask.reason,
    fields: ask.fields,
    steps: [
      {
        id: 'answer',
        prompt: ask.prompt,
        assumption: ask.assumption,
        answer: { kind: ask.kind === 'quantity' ? 'number' : 'text' },
      },
    ],
  }
}

/**
 * An open one-step question of a session, stored as the `ask` handler stores it (`ask` in
 * `src/agents/tools/handlers.service.ts`): the sealed envelope, the question row and its outbox
 * item. It skips the handler's checks, so it also stores a question past the asking limits.
 */
export async function storedSessionQuestion(
  fixture: Fixture,
  session: { job: string; attempt: string; input: string; command: string },
  brief: OneStepAsk,
) {
  const ask = oneStepAsk(brief)
  return transaction(fixture.db.pool, async (client) => {
    const attempt = await client.query<{
      batch_id: string
      last_sequence: string
      manifest_digest: Buffer
    }>(
      `SELECT a.batch_id, a.last_sequence::text, i.manifest_digest FROM processing_attempt a
       JOIN processing_input i ON i.id=a.input_id WHERE a.id=$1`,
      [session.attempt],
    )
    const {
      batch_id: batchId,
      last_sequence: lastSequence,
      manifest_digest: digest,
    } = attempt.rows[0]
    const sequence = (BigInt(lastSequence) + 1n).toString()
    const envelope = sealed({
      schema_version: 'bench-intake-session/1',
      job_id: session.job,
      attempt_id: session.attempt,
      command_id: session.command,
      input_sha256: digest.toString('hex'),
      sequence,
      kind: 'question',
      payload: ask,
    })
    const messageId = randomUUID()
    await client.query(
      `INSERT INTO processing_message(id,attempt_id,sequence,envelope_bytes,envelope_digest,disposition)
       VALUES($1,$2,$3,$4,$5,'accepted')`,
      [messageId, session.attempt, sequence, envelope.bytes, envelope.digest],
    )
    await client.query('UPDATE processing_attempt SET last_sequence=$2 WHERE id=$1', [
      session.attempt,
      sequence,
    ])
    const spec = sealed(ask)
    const questionId = randomUUID()
    await client.query(
      `INSERT INTO processing_question(id,batch_id,job_id,attempt_id,message_id,input_id,state,spec_bytes,spec_digest)
       VALUES($1,$2,$3,$4,$5,$6,'open',$7,$8)`,
      [
        questionId,
        batchId,
        session.job,
        session.attempt,
        messageId,
        session.input,
        spec.bytes,
        spec.digest,
      ],
    )
    await appendSessionOutbox(client, session.attempt, {
      kind: 'question',
      payload: { question_id: questionId },
    })
    return questionId
  })
}

/** Another attempt of the job, sealed as a session attempt would be, now its current one. */
export async function nextSessionAttempt(
  fixture: Fixture,
  capture: Capture,
  session: { job: string },
  lot: { id: string },
  number: number,
  profile: FixtureProfile,
  state: 'running' | 'queued' = 'running',
  /** False for an attempt of a profile without sessions, which has no session row. */
  withSession = true,
) {
  const ids = { attempt: randomUUID(), input: randomUUID(), command: randomUUID() }
  await transaction(fixture.db.pool, async (client) => {
    const input = await lotInput(
      client,
      fixture,
      capture,
      lot.id,
      'research',
      sealedProfile(profile),
    )
    const command = sealed({ fixture: 'history-attempt', attempt_id: ids.attempt })
    await client.query(
      'INSERT INTO processing_input(id,batch_id,capture_revision,manifest_bytes,manifest_digest) VALUES($1,$2,$3,$4,$5)',
      [ids.input, capture.batch.id, capture.batch.revision, input.bytes, input.digest],
    )
    await storeInputPages(client, ids.input, input.pages)
    await client.query(
      `INSERT INTO command(id,actor_id,target_id,target_context_id,kind,handler_version,workflow_id,queue_name,payload_bytes,payload_digest)
       VALUES($1,$2,$3,$4,'process','processing/5',$5,'bench-sessions',$6,$7)`,
      [
        ids.command,
        fixture.identity.actor,
        fixture.identity.target,
        fixture.identity.context,
        `processing:${ids.attempt}`,
        command.bytes,
        command.digest,
      ],
    )
    await client.query(
      `INSERT INTO processing_attempt(id,batch_id,job_id,number,input_id,profile_id,command_id,channel_digest,state)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        ids.attempt,
        capture.batch.id,
        session.job,
        number,
        ids.input,
        profile.id,
        ids.command,
        input.digest,
        state,
      ],
    )
    if (withSession) {
      await client.query(
        'INSERT INTO agent_session(attempt_id,session_state,session_lineage_id) VALUES($1,$2,$3)',
        [ids.attempt, state, session.job],
      )
    }
    await client.query('UPDATE processing_job SET current_attempt_id=$2, state=$3 WHERE id=$1', [
      session.job,
      ids.attempt,
      state,
    ])
  })
  return ids
}
