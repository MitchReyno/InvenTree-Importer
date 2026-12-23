import type { SealedMatchDto, SessionBriefDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { canonicalMedia } from '#/media/encoding.service.ts'
import { sha256 } from '#/digest.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { briefPages, sealBrief } from '#/processing/brief/brief-pages.service.ts'
import { sealed } from '#/processing/model.ts'
import { sessionLotInputManifest, stageInputManifest } from '#/processing/session-input.ts'
import { stagePacks } from '#/processing/stage-policy.service.ts'
import { BATCH, fakeLotGroup, GROUP, LOTS, OWNER } from './fake-lot-group.ts'
import type { Row } from './fake-tables.ts'
import { manualInputFixture } from './processing-input.ts'

export const PROFILE = 'shared-vm-agent/4' as const
/** What the lots' group was sealed with: full Research under a clear outcome. */
export const SEALED: SealedMatchDto = {
  outcome: { revision: '1', basis: { kind: 'clear' } },
  mode: { stage: 'research', mode: 'full' },
}

/** A lot's Research input, built as `prepareSessionAttempt` builds one. */
export function lotInput(lotId: string, stageInstructions?: string, match = SEALED) {
  const capture = manualInputFixture()
  capture.id = BATCH
  capture.lots[0]!.id = lotId
  capture.notes[0]!.subject_id = lotId
  const manifest = canonicalMedia({
    version: 'media-inputs/3',
    context: { groups: [], evidenceNotes: [] },
    batchId: BATCH,
    subjectIds: [lotId],
    evidence: [],
    attachments: [],
    versions: [],
  })
  const base = sessionLotInputManifest(
    capture,
    lotId,
    'research',
    { manifest, sha256: sha256(manifest).toString('hex') },
    {
      id: PROFILE,
      agent: { provider: 'claude', authentication: 'subscription', model: 'claude-opus-5' },
      settingsRevision: '1',
      web: { public_pages: false, prefer_datasheets: false },
      ...(stageInstructions ? { stageInstructions } : {}),
    },
  )
  const brief: SessionBriefDto = {
    schema_version: 'bench-intake-brief/1',
    stage: 'research',
    lot_id: lotId,
    revision: capture.revision,
    sections: [{ name: 'batch', count: 0 }],
    entries: [],
  }
  const pages = briefPages(brief)
  return sealed(
    stageInputManifest(
      base,
      stagePacks[PROFILE]!.research,
      sealBrief(brief, pages, pages.length),
      match,
    ),
  )
}

/**
 * The lot group with what queueing its lots again reads: their inputs, what they finished and
 * the batch's instructions, of which there are none.
 */
export function fakeLotWork() {
  /** The lots whose output this attempt published is still in force. */
  const finished = new Set<unknown>()
  /** The jobs whose previous group failed too, with no Start fresh since. */
  const failedBefore = new Set<unknown>()
  const bump = (row: Row, change: Row) =>
    Object.assign(row, change, { revision: String(Number(row.revision) + 1) })
  const job = (id: unknown) => fake.find('processing_job', { id })[0]
  const ended = ['superseded', 'cancelled', 'failed', 'ready']
  const fake = fakeLotGroup(
    {
      processing_input: LOTS.map(({ input, lot }) => {
        const { bytes, digest } = lotInput(lot, 'Prefer the datasheet.')
        return { id: input, manifest_bytes: bytes, manifest_digest: digest }
      }),
      processing_attempt_mode: [],
      capture_instruction: [],
      agent_settings: [],
    },
    [
      // `selectInForceLotProposal`
      {
        match: "convert_from(p.value_bytes,'UTF8')::jsonb->>'subject_id'=$2::text",
        reply: ([, lot]) => (finished.has(lot) ? [{}] : []),
      },
      // `selectPreviousMembershipFailed`
      {
        match: 'm.joined_at = (SELECT max(x.joined_at)',
        reply: ([id]) => (failedBefore.has(id) ? [{}] : []),
      },
      // `lockJobWithInput`
      {
        match: 'SELECT j.batch_id,j.subject_id,j.stage,i.manifest_bytes',
        reply: ([id, attempt, input]) =>
          fake
            .find('processing_job', { id, current_attempt_id: attempt })
            .map((row) => ({ ...row, ...fake.find('processing_input', { id: input })[0] })),
      },
      // `updateJobUnclaimed`
      {
        match: 'queue_generation=queue_generation+1, retry_match=$2',
        reply: ([id, match, step, state]) => {
          const row = job(id)!
          bump(row, {
            current_attempt_id: null,
            state,
            unclaimed_since: 'now',
            queue_generation: String(Number(row.queue_generation) + 1),
            retry_match: match,
            step_instructions: step,
          })
          return [{ generation: row.queue_generation }]
        },
      },
      // `insertUnclaimedJob`
      {
        match: 'INSERT INTO public.processing_job(id,batch_id,subject_id,stage',
        reply: ([id, batch, lot, stage, step, state, generation]) => {
          fake.tables.processing_job!.push({
            id,
            batch_id: batch,
            subject_id: lot,
            stage,
            revision: '1',
            current_attempt_id: null,
            state,
            unclaimed_since: 'now',
            queue_generation: String(generation),
            step_instructions: step,
          })
          return []
        },
      },
      // `updateJobClaimed`
      {
        match: 'SET current_attempt_id=$1, state=$4, unclaimed_since=NULL',
        reply: ([attempt, id, generation, state]) =>
          fake
            .find('processing_job', { id, state: 'unclaimed', queue_generation: generation })
            .map((row) => bump(row, { current_attempt_id: attempt, state, unclaimed_since: null })),
      },
      // `updateDetachedJobSuperseded`
      {
        match: "w.membership_state IS DISTINCT FROM 'active'",
        reply: ([id, state]) => {
          const row = job(id)!
          const active = fake.find('processing_attempt_lot', {
            job_id: id,
            attempt_id: row.current_attempt_id,
            state: 'active',
          })
          const left = !active.length && ![...ended, 'unclaimed'].includes(String(row.state))
          return left ? [bump(row, { state })] : []
        },
      },
      // `updateLeavingJobState`
      {
        match: "OR (state='failed' AND $3='ready')",
        reply: ([id, attempt, state]) =>
          fake
            .find('processing_job', { id, current_attempt_id: attempt })
            .filter(
              (row) =>
                !ended.includes(String(row.state)) || (row.state === 'failed' && state === 'ready'),
            )
            .map((row) => bump(row, { state })),
      },
      // `selectOutcomeBasis`: the second outcome has Research identify the lot
      {
        match: "::jsonb->'basis' AS basis",
        reply: ([, revision]) => (revision === '2' ? [{ basis: { kind: 'identify' } }] : []),
      },
      // `selectIsStageLineage`: a lot job's lineage reads `/7` inputs
      { match: /^SELECT .* AS stage$/s, reply: () => [{ stage: true }] },
      // `selectPendingInstructionIds` and `insertRetiredWithdrawals`: no instruction was given
      { match: "SELECT i.payload->>'instruction_id' AS id", reply: () => [] },
      { match: 'INSERT INTO public.agent_session_inbox_withdrawal', reply: () => [] },
      { match: 'from "media_group', reply: () => [] },
      // `selectSettings`: nothing is saved
      { match: 'from "agent_settings"', reply: () => [] },
    ],
  )
  const config = {
    actorId: OWNER.actor_id,
    targetId: OWNER.target_id,
    targetContextId: OWNER.target_context_id,
    channelSecret: 'c'.repeat(32),
    profileId: PROFILE,
  } as ProcessingConfig
  /** The group's session failed, and its lots' jobs with it, as `transitionAttempt` leaves them. */
  const fail = () => {
    fake.find('processing_attempt', { id: GROUP.attempt })[0]!.state = 'failed'
    for (const row of fake.tables.processing_job!) {
      row.state = 'failed'
    }
  }
  /** The lot applied a mode from a `match` item it acknowledged in this attempt. */
  const applied = (lot: string, mode: SealedMatchDto['mode']) => {
    fake.tables.processing_attempt_mode!.push({
      inbox_item_id: testId('6', 1),
      attempt_id: GROUP.attempt,
      lot_id: lot,
      outcome_revision: '2',
      generation: '2',
      identity_revision: '1',
      mode,
      binding: null,
      applied: true,
      continued: false,
      acknowledged_at: '2026-01-01 00:00:00+00',
    })
  }
  return { ...fake, applied, config, fail, failedBefore, finished, job }
}
