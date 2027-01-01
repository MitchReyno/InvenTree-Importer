import type {
  MatchBindingDto,
  MatchOutcomeDto,
  SealedMatchDto,
  SessionBriefDto,
} from '@invimport/contracts'
import { canonicalRecord } from '@invimport/contracts/json'
import { testId } from '@invimport/contracts/testing'
import type { Route } from '@invimport/test-kit/fake-pool'
import { canonicalMedia } from '#/media/encoding.service.ts'
import { sha256 } from '#/digest.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { IDENTIFY_MODES, outcomeRecord } from '#/processing/match/outcome.ts'
import { briefPages, sealBrief } from '#/processing/brief/brief-pages.service.ts'
import { sealed } from '#/processing/model.ts'
import { sessionLotInputManifest, stageInputManifest } from '#/processing/session-input.ts'
import { stagePacks } from '#/processing/stage-policy.service.ts'
import { BATCH, fakeLotGroup, GROUP, LOTS, OWNER } from './fake-lot-group.ts'
import type { Row, Schema, Tables } from './fake-tables.ts'
import { storedMatch, UNBOUND } from './match-results.ts'
import { manualInputFixture } from './processing-input.ts'

export const PROFILE = 'shared-vm-agent/4' as const
/** What the lots' group was sealed with: full Research under a clear outcome. */
export const SEALED: SealedMatchDto = {
  outcome: { revision: '1', basis: { kind: 'clear' } },
  mode: { stage: 'research', mode: 'full' },
  binding: UNBOUND,
  identity_revision: '1',
}

/** A lot's Research input, built as `prepareSessionAttempt` builds one. */
export function lotInput(
  lotId: string,
  stageInstructions?: string,
  match = SEALED,
  pins: readonly string[] = [],
  capture = manualInputFixture(),
) {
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
    pins,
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

/** Examine's identity of a lot. */
export const EXAMINED = testId('7', 1)
/** The digest of the keys each lot's search and outcome share. */
export const KEYS = sha256('keys')

/** The row an outcome is kept as, decided by the lot's first search. */
export function outcomeRow(outcome: MatchOutcomeDto): Row {
  const bytes = Buffer.from(canonicalRecord(outcome))
  return {
    lot_id: outcome.lot_id,
    revision: outcome.revision,
    generation: '1',
    outcome_bytes: bytes,
    outcome_digest: sha256(bytes),
    target_part_pk: null,
    covered_bytes: Buffer.from('{}'),
    question_id: null,
    identity_revision: '1',
    keys_digest: KEYS,
    recorded_at: '2026-01-01 00:00:00+00',
  }
}

/** What `fakeLotWork`'s lots start from. */
export interface FakeLotWorkOptions {
  /** The identities, and the Match state, every lot's input was sealed with. */
  pins?: readonly string[]
  sealed?: SealedMatchDto
  /** How many turns the group's session has run. */
  turns?: string
  /** Rows, and statements answered first, that a test needs besides. */
  tables?: Tables
  routes?: readonly Route[]
  fallback?: readonly Route[]
  written?: Schema['written']
}

/**
 * The lot group with what queueing its lots again reads: their inputs, what they finished and
 * the batch's instructions, of which there are none.
 */
export function fakeLotWork({
  pins = [],
  sealed: match = SEALED,
  turns = '1',
  tables = {},
  routes = [],
  // No photo group in a batch without media
  fallback = [{ match: 'from "media_group', reply: () => [] }],
  written,
}: FakeLotWorkOptions = {}) {
  /** The lots whose output this attempt published is still in force. */
  const finished = new Set<unknown>()
  /** The jobs whose previous group failed before finishing them, with no Start fresh since. */
  const failedBefore = new Set<unknown>()
  /** Each lot's outputs its session must decide on. */
  const undecided = new Map<unknown, readonly { id: string; kind: string; reason: string }[]>()
  /** What Capture binds a lot to now, where it is not what Match last saw. */
  const rebound = new Map<unknown, MatchBindingDto>()
  const bump = (row: Row, change: Row) =>
    Object.assign(row, change, { revision: String(Number(row.revision) + 1) })
  const job = (id: unknown) => fake.find('processing_job', { id })[0]
  const moved = (lineage: unknown, generation: unknown) =>
    fake.find('agent_session_inbox_handover', {
      session_lineage_id: lineage,
      queue_generation: generation,
      to_attempt_id: null,
    })
  const ended = ['superseded', 'cancelled', 'failed', 'ready']
  const fake = fakeLotGroup(
    {
      processing_input: LOTS.map(({ input, lot }) => {
        const { bytes, digest } = lotInput(lot, 'Prefer the datasheet.', match, pins)
        return { id: input, manifest_bytes: bytes, manifest_digest: digest }
      }),
      processing_attempt_mode: [],
      processing_match_outcome: [],
      processing_match: LOTS.map(({ lot }) =>
        storedMatch(lot, { kind: 'examine', proposal_id: EXAMINED }, { batch_id: BATCH }),
      ),
      capture_instruction: [],
      agent_settings: [],
      agent_session_inbox_handover: [],
      ...tables,
    },
    [
      ...routes,
      // `selectInForceLotProposal`
      {
        match: "convert_from(p.value_bytes,'UTF8')::jsonb->>'subject_id'=($2::uuid)::text",
        reply: ([, lot]) => (finished.has(lot) ? [{}] : []),
      },
      // `selectOtherLotIdentities`, `selectOtherLotFacts` and `selectStableLotIdentity`: the lead has
      // published nothing else for a lot
      {
        match: "convert_from(p.value_bytes,'UTF8')::jsonb->>'subject_id'=$2::text",
        reply: () => [],
      },
      // `selectPreviousGroupFailed`, whether or not it asks about finished lots too
      {
        match: 'm.joined_at = (SELECT max(x.joined_at)',
        reply: ([id]) => (failedBefore.has(id) ? [{}] : []),
      },
      // `lockStageJob`: a lot that left its attempt has no live work there
      {
        match: 'AS grouped,',
        reply: ([, lot, stage]) =>
          fake.find('processing_job', { subject_id: lot, stage }).map((row) => {
            const id = row.current_attempt_id
            const [member] = fake.find('processing_attempt_lot', { attempt_id: id, job_id: row.id })
            const [input] = fake.find('processing_input', { id: member?.input_id })
            const live = member?.state === 'active'
            return {
              job_id: row.id,
              job_state: row.state,
              attempt_id: id,
              grouped: fake.find('processing_lot_group', { attempt_id: id }).length > 0,
              attempt_state: live ? fake.stateOf('processing_attempt', id) : 'superseded',
              manifest_bytes: input?.manifest_bytes ?? null,
              manifest_digest: input?.manifest_digest ?? null,
              turn_count: id ? turns : null,
            }
          }),
      },
      // `selectOpenLotQuestions` and `selectLineageFlags`: no session has asked or raised anything
      { match: 'j.current_attempt_id=q.attempt_id', reply: () => [] },
      {
        match: "FROM public.processing_lot_flag\n     WHERE job_id=$1 AND state='open'",
        reply: () => [],
      },
      // `selectHeldLots`, `selectOutputsToDecide` and `selectRevisionGeneration`
      {
        match: 'g.lineage_id AS group_lineage',
        reply: ([batch, lot]) =>
          fake.find('processing_attempt_lot', { state: 'active' }).flatMap((member) => {
            const row = job(member.job_id)
            const [group] = fake.find('processing_lot_group', { attempt_id: member.attempt_id })
            const [input] = fake.find('processing_input', { id: member.input_id })
            const asked = batch ? row?.batch_id === batch : row?.subject_id === lot
            return row && group && input && asked
              ? [
                  {
                    lot_id: row.subject_id,
                    job_id: row.id,
                    attempt_id: member.attempt_id,
                    group_lineage: group.lineage_id,
                    manifest_bytes: input.manifest_bytes,
                    manifest_digest: input.manifest_digest,
                    started: turns !== '0',
                  },
                ]
              : []
          }),
      },
      { match: 'WITH outputs AS (', reply: ([, lot]) => undecided.get(lot) ?? [] },
      {
        match: 'SELECT max(generation)::text AS generation FROM public.processing_match_outcome',
        reply: ([lot_id, identity_revision]) => {
          const settled = fake
            .find('processing_match_outcome', { lot_id, identity_revision })
            .map(({ generation }) => Number(generation))
          return [{ generation: settled.length ? String(Math.max(...settled)) : null }]
        },
      },
      // `selectMergedRevisions`: no lot's session amended its identity
      { match: "AND s.outcome='merged'", reply: () => [] },
      // What `matchGate` asks of an identity with no amendments or doubts
      {
        match: 'FROM public.processing_identity_work w',
        reply: () => [{ pending: false }],
      },
      { match: /\$1::uuid.*\$2::uuid\[\]/s, reply: () => [] },
      { match: "bool_or(value.v ? 'undetermined')", reply: () => [] },
      {
        match: 'SELECT keys_digest FROM public.processing_match_search',
        reply: () => [{ keys_digest: KEYS }],
      },
      // `selectBinding`
      {
        match: 'SELECT public.processing_match_binding($1)',
        reply: ([lot]) => [
          {
            binding:
              rebound.get(lot) ??
              fake.find('processing_match', { lot_id: lot })[0]?.binding ??
              UNBOUND,
          },
        ],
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
      // `updateFinishedJobFailed`
      {
        match: "WHERE id=$1 AND current_attempt_id=$2 AND state='ready'",
        reply: ([id, attempt, state]) =>
          fake
            .find('processing_job', { id, current_attempt_id: attempt, state: 'ready' })
            .map((row) => bump(row, { state })),
      },
      // `selectLotReaders`, of which only the queue entry a lot waits in is read here
      {
        match: 'j.queue_generation::text END AS waiting',
        reply: ([ids]) =>
          (ids as string[]).flatMap((id) =>
            fake.find('processing_job', { id }).map((row) => ({
              job_id: id,
              waiting: row.state === 'unclaimed' ? row.queue_generation : null,
              reader: null,
            })),
          ),
      },
      // `insertHandovers`: the inbox here holds system notices alone, which name no session
      { match: 'INSERT INTO public.agent_session_inbox_handover(', reply: () => [] },
      // `updateHandoverGeneration` and `updateHandoverAttempt`: messages Start fresh moved, kept
      // here with their lineage
      {
        match: 'inbox_handover h SET queue_generation=$2::bigint',
        reply: ([lineage, generation]) =>
          moved(lineage, String(Number(generation) - 1)).map((row) =>
            Object.assign(row, { queue_generation: generation }),
          ),
      },
      {
        match: 'inbox_handover h SET to_attempt_id=$3',
        reply: ([lineage, generation, attempt]) =>
          moved(lineage, generation).map((row) => Object.assign(row, { to_attempt_id: attempt })),
      },
      // `selectOutcomeBasis`
      {
        match: "::jsonb->'basis' AS basis",
        reply: ([lot_id, revision]) =>
          fake.find('processing_match_outcome', { lot_id, revision }).map(({ outcome_bytes }) => ({
            basis: (JSON.parse(String(outcome_bytes)) as MatchOutcomeDto).basis,
          })),
      },
      // `selectPendingInstructionIds` and `insertRetiredWithdrawals`: no instruction was given
      { match: "SELECT i.payload->>'instruction_id' AS id", reply: () => [] },
      { match: 'INSERT INTO public.agent_session_inbox_withdrawal', reply: () => [] },
      // `selectSettings`: nothing is saved
      { match: 'from "agent_settings"', reply: () => [] },
    ],
    { fallback, written },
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
  /** The lot, identified again, applied the mode of a second outcome it acknowledged. */
  const applied = (lot: string, mode: SealedMatchDto['mode']) => {
    fake.tables.processing_match_outcome!.push({
      ...outcomeRow(outcomeRecord(lot, 2n, { kind: 'identify' }, IDENTIFY_MODES)),
      generation: '2',
      identity_revision: '2',
    })
    Object.assign(fake.find('processing_match', { lot_id: lot })[0]!, {
      search_generation: '2',
      settled_generation: '2',
      outcome_revision: '2',
      identity_revision: '2',
      state: 'identifying',
      waits: ['images'],
    })
    fake.tables.processing_attempt_mode!.push({
      inbox_item_id: testId('6', 1),
      attempt_id: GROUP.attempt,
      lot_id: lot,
      outcome_revision: '2',
      generation: '2',
      identity_revision: '2',
      mode,
      binding: UNBOUND,
      applied: true,
      continued: false,
      acknowledged_at: '2026-01-01 00:00:00+00',
    })
  }
  return { ...fake, applied, config, fail, failedBefore, finished, job, rebound, undecided }
}
