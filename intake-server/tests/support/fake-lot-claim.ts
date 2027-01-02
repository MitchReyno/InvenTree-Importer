import type { MatchBindingDto, MatchOutcomeDto, MatchPartCandidateDto } from '@invimport/contracts'
import type { MatchRequest } from '#/processing/match/state.service.ts'
import { canonicalRecord } from '@invimport/contracts/json'
import { examineIdentity } from '@invimport/contracts/testing'
import type { Route } from '@invimport/test-kit/fake-pool'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import {
  claimLotGroups,
  lotClaimRuns,
  type LotClaimPacing,
} from '#/processing/lot-claim.service.ts'
import { MAX_PROCESSING_INPUT_BYTES } from '#/processing/limits.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'
import { sha256 } from '#/digest.ts'
import { matchResult, UNBOUND } from './match-results.ts'
import { settleFailedGroup } from '#/processing/lot-work.service.ts'
import { outcomeState, outcomeWaits } from '#/processing/match/settle.service.ts'
import {
  decisionModes,
  IDENTIFY_MODES,
  outcomeRecord,
  type MatchResult,
} from '#/processing/match/outcome.ts'
import { BATCH, GROUP, LOTS, membership } from './fake-lot-group.ts'
import { fakeLotWork, KEYS, lotInput, outcomeRow, PROFILE, SEALED } from './fake-lot-work.ts'
import {
  FAKE_BINDING,
  FAKE_STREAM,
  fakeMediaBatch,
  type FakeMediaBatch,
} from './fake-media-batch.ts'
import type { Tables } from './fake-tables.ts'

/** An identity the operator gave, which pins no proposal. */
const IDENTITY = { kind: 'operator', revision: '4' }

const decodeIdentityBytes = (bytes: unknown) => JSON.parse(String(bytes)) as { kind: string }

/** The columns a search's result is kept in. */
function found(result: MatchResult) {
  const result_bytes = Buffer.from(canonicalRecord(result))
  return { result_bytes, result_digest: sha256(result_bytes) }
}

/** A lot's search, its first unless told otherwise, which found nothing in the inventory. */
function searchRow(
  lot: string,
  identity: { kind: string } = IDENTITY,
  generation = '1',
  result: Partial<MatchResult> = {},
) {
  const sought = matchResult({ lot_id: lot, generation, ...result })
  const request = Buffer.from(
    canonicalRecord({
      schema_version: 'bench-intake-match-request/1',
      batch_id: BATCH,
      lot_id: lot,
      generation,
      keys: sought.keys,
      identity,
      reason: identity.kind,
    }),
  )
  return {
    lot_id: lot,
    generation,
    batch_id: BATCH,
    request_bytes: request,
    request_digest: sha256(request),
    requested_at: '2026-01-01 00:00:00+00',
    settlement: 'settled',
    ...found(sought),
    settled_at: '2026-01-01 00:00:00+00',
    attempts: 1,
    keys_digest: KEYS,
    retry_after: null,
  }
}

/** Three lots Match has cleared, each waiting for a group, oldest first. */
export function fakeLotClaim({
  cap = 5,
  batch = {},
  tables = {},
  routes = [],
}: {
  /** Lots per session, for either stage. */
  cap?: number
  /** What the lots' batch holds, where it is not a photo for each. */
  batch?: FakeMediaBatch
  /** Rows, and statements answered first, that a test needs besides. */
  tables?: Tables
  routes?: readonly Route[]
} = {}) {
  const state = {
    /** Another pass holds the batch stage's claim. */
    taken: false,
    provider: true,
    /** The step instructions saved now, by step. */
    instructions: {} as Record<string, string>,
    /** A lot joined the queue within the quiet period. */
    recent: false,
    /** How long each lot has waited, by its job. */
    waited: new Map<unknown, number>(),
    slots: 1,
    /** How many groups a pass has slots for. */
    perPass: Infinity,
    /** Examine's identities that went stale. */
    stale: [] as unknown[],
    /** Jobs with an unread notice that would wake a session. */
    noticed: new Set<unknown>(),
  }
  /** The identities Examine gave, by proposal. */
  const examined = new Map<unknown, Buffer>()
  const media = fakeMediaBatch({
    photos: LOTS.map(({ lot }, index) => ({ n: index + 1, lots: [lot] })),
    lots: LOTS.map(({ lot }) => lot),
    ...batch,
  })
  const join = (attempt: unknown, job: unknown, input: unknown) => {
    const order = work.tables.processing_attempt_lot!.length
    work.tables.processing_attempt_lot!.push(
      membership(String(attempt), String(job), String(input), order),
    )
    return []
  }
  const work = fakeLotWork({
    // The trigger that gives a new attempt its first lot
    written: (table, row) => {
      if (table === 'processing_attempt') {
        join(row.id, row.job_id, row.input_id)
      }
    },
    tables: {
      capture_batch: [{ id: BATCH, revision: '2', archived: false }],
      processing_match_search: LOTS.map(({ lot }) => searchRow(lot)),
      processing_match_question: [],
      processing_match_answer: [],
      command: [],
      outbox: [],
      agent_session_lineage: [],
      ui_stream: [{ id: FAKE_STREAM, head: '7' }],
      ui_event: [],
      media_command_pin: [],
      idempotency_record: [],
      processing_lane: [],
      ...tables,
      processing_match_outcome: LOTS.map(({ lot }) =>
        outcomeRow(outcomeRecord(lot, 1n, { kind: 'clear' }, decisionModes('new_part', undefined))),
      ),
    },
    routes: [
      ...routes,
      // `selectSearchedAmendments`: Research never amended these lots
      { match: 'SELECT m.lot_id, merged.id FROM public.processing_match m', reply: () => [] },
      // `searchedForExamine`
      {
        match: 'SELECT 1 FROM public.processing_match_search',
        reply: ([lot_id]) =>
          work.find('processing_match_search', { lot_id }).filter(({ request_bytes }) => {
            const { identity } = JSON.parse(String(request_bytes)) as MatchRequest
            return identity.kind === 'examine'
          }),
      },
      // `selectLeadJobOfBatch`
      {
        match: "SELECT id FROM public.processing_job WHERE batch_id=$1 AND stage='examine' LIMIT 1",
        reply: ([batch]) => work.find('processing_job', { batch_id: batch, stage: 'examine' }),
      },
      { match: "SELECT change->>'proposal_id' AS id", reply: () => [] },
      // `selectUnclaimedBatchStages`
      {
        match: 'SELECT j.batch_id, j.stage FROM public.processing_job j',
        reply: () =>
          work.find('processing_job', { state: 'unclaimed' }).length
            ? [{ batch_id: BATCH, stage: 'research' }]
            : [],
      },
      // `selectFailedGroups`
      {
        match: 'SELECT DISTINCT a.id AS attempt_id, a.batch_id',
        reply: () =>
          work
            .find('processing_attempt', { state: 'failed' })
            .filter(({ id }) =>
              work
                .find('processing_attempt_lot', { attempt_id: id, state: 'active' })
                .some(({ job_id }) => work.job(job_id)!.current_attempt_id === id),
            )
            .map(({ id }) => ({ attempt_id: id, batch_id: BATCH })),
      },
      // `selectNoticedFinishedLots`: `finished` holds the lots whose output is in force
      {
        match: "WHERE j.state='ready' AND j.stage IN ('research','images')",
        reply: ([only]) =>
          LOTS.filter(
            ({ job, lot }) =>
              state.noticed.has(job) && !work.finished.has(lot) && (!only || only === job),
          ).flatMap(({ job, lot }) => {
            const attempt_id = work.job(job)!.current_attempt_id
            const [member] = work.find('processing_attempt_lot', { attempt_id, job_id: job })
            const failed = work.stateOf('processing_attempt', attempt_id) === 'failed'
            return failed && work.job(job)!.state === 'ready' && member?.state === 'finished'
              ? [
                  {
                    job_id: job,
                    batch_id: BATCH,
                    stream_id: FAKE_STREAM,
                    lot_id: lot,
                    stage: 'research',
                    attempt_id,
                    input_id: member.input_id,
                  },
                ]
              : []
          }),
      },
      // `streamHeads`
      {
        match: 'SELECT id, head::text AS head, now()::text AS at',
        reply: ([ids]) =>
          (ids as unknown[])
            .flatMap((id) => work.find('ui_stream', { id }))
            .map((row) => ({ ...row, at: 'now' })),
      },
      // `selectInputManifest`
      {
        match: 'SELECT manifest_bytes,manifest_digest FROM processing_input WHERE id=$1',
        reply: ([id]) => work.find('processing_input', { id }),
      },
      // `tryLockLotClaim`
      { match: 'pg_try_advisory_xact_lock', reply: () => [{ free: !state.taken }] },
      // `selectAnyUnclaimedJob` and `selectRecentlyUnclaimedJob`
      {
        match: "WHERE batch_id=$1 AND stage=$2 AND state='unclaimed' LIMIT 1",
        reply: () => work.find('processing_job', { state: 'unclaimed' }),
      },
      { match: 'AND unclaimed_since > now()', reply: () => (state.recent ? [{}] : []) },
      // Processing's roles, in a deployment that has it
      {
        match: 'has_table_privilege',
        reply: () => [{ match: true, processing: true, visible: true }],
      },
      // `selectFailingProposals`, `selectProposalValueBytes` and `selectProposalsWithStale`
      {
        match: /\$1::uuid.*\$2::uuid\[\]/s,
        reply: ([, ids]) =>
          (ids as unknown[])
            .filter((id) => state.stale.includes(id))
            .map((id) => ({ root: id, id })),
      },
      {
        match: 'SELECT value_bytes FROM public.processing_proposal WHERE id=$1',
        reply: ([id]) => (examined.has(id) ? [{ value_bytes: examined.get(id) }] : []),
      },
      {
        match: 'SELECT p.id,p.value_bytes,p.value_digest',
        reply: ([ids]) =>
          (ids as unknown[]).map((id) => {
            const value_bytes = examined.get(id)!
            return {
              id,
              value_bytes,
              value_digest: sha256(value_bytes),
              stale: state.stale.includes(id),
            }
          }),
      },
      // `upsertMatchSearching`, for a lot Match knows
      {
        match: 'INSERT INTO public.processing_match\n',
        reply: ([lot_id, , identity, revision, digest]) => {
          const row = work.find('processing_match', { lot_id })[0]!
          const generation = String(Number(row.search_generation) + 1)
          Object.assign(row, {
            search_generation: generation,
            identity_bytes: identity,
            identity_revision: revision,
            identity_content_digest: digest,
            binding: work.rebound.get(lot_id) ?? row.binding,
          })
          return [{ generation }]
        },
      },
      // `selectKeysDigest`
      {
        match: 'SELECT keys_digest FROM public.processing_match_search',
        reply: ([lot_id, generation]) =>
          // The code writes a generation as a bigint, and asks for it as text
          work
            .find('processing_match_search', { lot_id })
            .filter((row) => String(row.generation) === String(generation)),
      },
      // `selectRequestOf`, `selectRequestBytes` and `selectSearchResult`
      {
        match: "(request.value->'identity')-'notes'-'amendments'=$2::jsonb",
        reply: ([lot_id, identity]) =>
          work
            .find('processing_match_search', { lot_id })
            .filter(({ request_bytes }) => {
              const request = JSON.parse(String(request_bytes)) as MatchRequest
              const { notes: _notes, amendments, ...searched } = request.identity
              return (
                (!amendments || request.operator_keys !== undefined) &&
                canonicalRecord(searched) === canonicalRecord(JSON.parse(String(identity)))
              )
            })
            .slice(-1),
      },
      {
        match:
          /^SELECT (request_bytes|result_bytes,result_digest) FROM public\.processing_match_search/,
        reply: ([lot_id, generation]) =>
          work
            .find('processing_match_search', { lot_id })
            .filter((row) => String(row.generation) === generation),
      },
      // `selectLeadInput`: the batch has no lead, so Start asks whether Examine has yet to run
      { match: "WHERE j.batch_id=$1 AND j.stage='examine'", reply: () => [] },
      // `selectClaimableJobs`
      {
        match: 'AS waited_ms',
        reply: () =>
          work
            .find('processing_job', { state: 'unclaimed' })
            .map((row) => ({
              ...row,
              generation: row.queue_generation,
              waited_ms: state.waited.get(row.id) ?? 0,
            }))
            .sort((a, b) => b.waited_ms - a.waited_ms),
      },
      // `selectSettings`: Claude is on for every step
      {
        match: 'FROM agent_provider_settings p',
        reply: () => [
          [
            FAKE_BINDING.actorId,
            FAKE_BINDING.targetId,
            FAKE_BINDING.targetContextId,
            '1',
            3,
            cap,
            cap,
            state.provider ? 'claude' : null,
            {},
            state.instructions,
            '',
            '',
            false,
            'provisional',
            ['quantity'],
            false,
            false,
            '0',
            [
              {
                provider: 'claude',
                enabled: state.provider,
                authentication: 'subscription',
                default_model: 'claude-opus-5',
                default_effort: null,
              },
            ],
          ],
        ],
      },
      // `selectLatestMemberInput`
      {
        match: 'SELECT m.input_id FROM public.processing_attempt_lot m',
        reply: ([job]) =>
          work
            .find('processing_attempt_lot', { job_id: job })
            .sort((a, b) => (String(a.joined_at) > String(b.joined_at) ? -1 : 1))
            .slice(0, 1),
      },
      // `lockUnclaimedJobs` and `selectNextAttemptNumber`
      { match: /state='unclaimed'\s+ORDER BY id FOR UPDATE/, reply: () => [] },
      {
        match: 'SELECT (coalesce(max(number),0)+1)::text AS next',
        reply: ([job]) => [
          { next: String(work.find('processing_attempt', { job_id: job }).length + 1) },
        ],
      },
      { match: 'SAVEPOINT group_inputs', reply: () => [] },
      { match: 'INSERT INTO public.processing_input_page', reply: () => [] },
      // The brief: nothing was asked, corrected or flagged in this batch
      { match: 'FROM public.processing_question q', reply: () => [] },
      {
        match: 'SELECT id,label FROM public.media_evidence',
        reply: ([, ids]) => (ids as string[]).map((id) => ({ id, label: 'Photo' })),
      },
      // `selectAttemptedJobs`, which the brief reads only to date the batch's questions
      { match: 'inner join "processing_lot_work"', reply: () => [] },
      // `selectOwnedCommand`, and its media binding and pins, which are new
      {
        match: 'SELECT 1 FROM public.command WHERE id=$1',
        reply: ([id, actor_id, target_id, target_context_id]) =>
          work.find('command', { id, actor_id, target_id, target_context_id }),
      },
      { match: /FROM public\.media_command_(binding|pin)/, reply: () => [] },
      { match: /INSERT INTO public\.media_command_(binding|pin)/, reply: () => [] },
      // `insertAttemptLot`, `insertSessionLineage` and `insertLotGroup`
      {
        match: 'INSERT INTO public.processing_attempt_lot(attempt_id,job_id,input_id)',
        reply: ([attempt, job, input]) => join(attempt, job, input),
      },
      { match: 'INSERT INTO public.agent_session_lineage', reply: () => [] },
      {
        match: 'INSERT INTO public.processing_lot_group(',
        reply: ([attempt_id, lineage_id, stage, lots_per_session]) => {
          work.tables.processing_lot_group!.push({
            attempt_id,
            lineage_id,
            stage,
            lots_per_session,
          })
          return []
        },
      },
      // The media locks, all held by the one transaction this fake has
      {
        match: 'pg_current_xact_id()',
        reply: () => [{ transaction_id: '1', backend_pid: 1 }],
      },
      {
        match: 'FROM unnest($1::oid[],$2::oid[]) expected(class_id,object_id)',
        reply: ([ids]) => [{ held: String((ids as string[]).length) }],
      },
      { match: 'SELECT 1 FROM pg_catalog.pg_locks', reply: () => [{}] },
      { match: 'pg_advisory_xact_lock', reply: () => [] },
    ],
    // Last, since they answer any other read of the capture tables with nothing
    fallback: media.reads,
  })
  /** The lot's earlier input, as sealed while Capture bound the lot this way. */
  const sealUnder = (lot: unknown, binding: MatchBindingDto) => {
    const { input } = LOTS.find((known) => known.lot === lot)!
    const { bytes, digest } = lotInput(String(lot), undefined, { ...SEALED, binding })
    Object.assign(work.find('processing_input', { id: input })[0]!, {
      manifest_bytes: bytes,
      manifest_digest: digest,
    })
  }
  for (const row of work.tables.processing_match!) {
    const part = batch.lotParts?.[String(row.lot_id)]
    if (part) {
      // The media batch's lots are all the operator's
      row.binding = { ...UNBOUND, operator: true, part_subject_id: part }
      sealUnder(row.lot_id, row.binding as MatchBindingDto)
    }
    row.identity_bytes = Buffer.from(canonicalRecord(IDENTITY))
  }
  for (const { job } of LOTS) {
    work.leave(job, 'released')
    Object.assign(work.job(job)!, {
      state: 'unclaimed',
      current_attempt_id: null,
      unclaimed_since: 'now',
      retry_match: null,
      step_instructions: null,
    })
  }
  const config = {
    ...FAKE_BINDING,
    channelSecret: 'c'.repeat(32),
    profileId: PROFILE,
  } as ProcessingConfig
  const runs = lotClaimRuns()
  let made = 0
  const pacing: LotClaimPacing = {
    quietMs: 20_000,
    maxWaitMs: 60_000,
    slotsToSpare: async () => (groups().length - made < state.perPass ? state.slots : 0),
  }
  /** One pass, with how many groups it made. */
  const claim = (change: Partial<ProcessingConfig> = {}) => {
    made = groups().length
    return claimLotGroups(work.pool, { ...config, ...change }, runs, pacing)
  }
  /** The groups made since, each with its lots' sealed inputs in order. */
  const groups = () =>
    work.tables
      .processing_lot_group!.filter(({ attempt_id }) => attempt_id !== GROUP.attempt)
      .map(({ attempt_id }) =>
        work.find('processing_attempt_lot', { attempt_id }).map(({ input_id }) => {
          const [input] = work.find('processing_input', { id: input_id })
          return decodeSessionInput(
            input!.manifest_bytes as Buffer,
            input!.manifest_digest as Buffer,
          )
        }),
      )
  /**
   * The lot was searched again, for its identity and keys now, but InvenTree could not be read:
   * the last outcome stays, with both stages waiting, until `conclude`.
   */
  const searchAgain = (lot_id: string, change: { identity_revision?: string; keys?: Buffer }) => {
    const [row] = work.find('processing_match', { lot_id })
    const generation = String(work.find('processing_match_search', { lot_id }).length + 1)
    // The operator's identity takes the capture revision it was given at
    const identity = change.identity_revision ? { ...IDENTITY, revision: '5' } : IDENTITY
    work.tables.processing_match_search!.push({
      ...searchRow(lot_id, identity, generation),
      ...found(matchResult({ lot_id, generation, searched: 'unavailable' })),
      settlement: 'unavailable',
      keys_digest: change.keys ?? KEYS,
    })
    Object.assign(row!, {
      search_generation: generation,
      settled_generation: generation,
      state: 'unavailable',
      waits: ['research', 'images'],
      identity_bytes: Buffer.from(canonicalRecord(identity)),
      identity_revision: change.identity_revision ?? row!.identity_revision,
    })
  }
  /** The lot was searched once more, for the same thing, and that led to this outcome, its next. */
  const conclude = (outcome: MatchOutcomeDto, part?: MatchPartCandidateDto) => {
    const { lot_id } = outcome
    const [row] = work.find('processing_match', { lot_id })
    const last = work.find('processing_match_search', { lot_id }).at(-1)!
    const generation = String(Number(last.generation) + 1)
    const candidates = part ? [part] : []
    const search = {
      ...searchRow(lot_id, decodeIdentityBytes(row!.identity_bytes), generation),
      ...found(matchResult({ lot_id, generation, candidates, verdict: part ? 'exact' : 'none' })),
      keys_digest: last.keys_digest,
    }
    work.tables.processing_match_search!.push(search)
    work.tables.processing_match_outcome!.push({
      ...outcomeRow(outcome),
      generation,
      identity_revision: row!.identity_revision,
      keys_digest: search.keys_digest,
      target_part_pk: part?.part.pk ?? null,
    })
    Object.assign(row!, {
      search_generation: generation,
      settled_generation: generation,
      outcome_revision: outcome.revision,
      state: outcomeState(outcome),
      waits: outcomeWaits(outcome),
    })
  }
  /** Examine, not the operator, said what the lot is, in this proposal: a 1N4148, or Yageo's MPN. */
  const examine = (lot: string, proposal_id: string, mpn?: string) => {
    const { relies_on, candidates } = examineIdentity()
    // An identity cites its own lot's observations (`agents/tools/handlers.service.ts`).
    const sources = relies_on.sources.map((source) =>
      source.kind === 'observation_set' ? { ...source, lot_id: lot } : source,
    )
    const given = examineIdentity({
      subject_id: lot,
      relies_on: { ...relies_on, sources },
      candidates: candidates.map((item) => (mpn ? { ...item, mpn, manufacturer: 'Yageo' } : item)),
    })
    examined.set(proposal_id, Buffer.from(canonicalRecord(given)))
    const identity = { kind: 'examine', proposal_id }
    work.find('processing_match', { lot_id: lot })[0]!.identity_bytes = Buffer.from(
      canonicalRecord(identity),
    )
    const [search] = work.find('processing_match_search', { lot_id: lot })
    Object.assign(search!, searchRow(lot, identity))
  }
  /**
   * Examine gave the lot an MPN without its maker in this proposal, which `matchSearch` looks for
   * locally only. Research identifies the lot first (`nextStep`).
   */
  const identifying = (lot_id: string, proposal_id: string) => {
    examine(lot_id, proposal_id)
    const [search] = work.find('processing_match_search', { lot_id })
    const identity = { kind: 'examine', proposal_id }
    const local = searchRow(lot_id, identity, '1', {
      searched: 'local_only',
      keys: [{ kind: 'mpn', mpn: '1N4148' }],
    })
    Object.assign(search!, local)
    const outcome = outcomeRecord(lot_id, 1n, { kind: 'identify' }, IDENTIFY_MODES)
    Object.assign(work.find('processing_match_outcome', { lot_id })[0]!, outcomeRow(outcome))
    Object.assign(work.find('processing_match', { lot_id })[0]!, {
      state: outcomeState(outcome),
      waits: outcomeWaits(outcome),
    })
  }
  const states = () => LOTS.map(({ job }) => work.job(job)!.state)
  /**
   * The session of a lot claimed alone fails, and recovery ends its part: Done if it had finished
   * the lot, or Failed as the second session in a row that hadn't.
   */
  const failSession = async (job_id: string, ended: 'finished' | 'failed') => {
    const { current_attempt_id: attempt_id, subject_id } = work.job(job_id)!
    work.find('agent_session', { attempt_id })[0]!.session_state = 'failed'
    work.find('processing_attempt', { id: attempt_id })[0]!.state = 'failed'
    work.job(job_id)!.state = 'failed'
    if (ended === 'finished') {
      work.finished.add(subject_id)
    } else {
      work.failedBefore.add(job_id)
    }

    await settleFailedGroup(await work.pool.connect(), config, String(attempt_id))
  }

  return {
    ...work,
    claim,
    conclude,
    config,
    examine,
    failSession,
    groups,
    identifying,
    sealUnder,
    searchAgain,
    state,
    states,
  }
}

/** 15 noted photos of the lot from the `from`th, the first's note `last` characters long. */
export function notedPhotos(lot: string, from: number, last: number) {
  return Array.from({ length: 15 }, (_, index) => ({
    n: from + index,
    lots: [lot],
    note: 'n'.repeat(index ? 8000 : last),
  }))
}

/** The longest `last` with which those photos' lot still fits a session alone, measured once. */
export function longestAlone() {
  longest ??= measureLongest()
  return longest
}

let longest: Promise<number> | undefined

async function measureLongest() {
  const [{ lot }] = LOTS as [(typeof LOTS)[0]]
  const alone = fakeLotClaim({ cap: 1, batch: { photos: notedPhotos(lot, 10, 1) } })
  await alone.claim()
  const sizes = alone.tables.processing_input!.map((row) => (row.manifest_bytes as Buffer).length)
  // The input holds a note twice.
  return 1 + Math.floor((MAX_PROCESSING_INPUT_BYTES - Math.max(...sizes)) / 2)
}
