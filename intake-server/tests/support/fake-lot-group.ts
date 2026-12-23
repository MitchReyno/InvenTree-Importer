import { testId } from '@invimport/contracts/testing'
import type { Route } from '@invimport/test-kit/fake-pool'
import { FAKE_BATCH, FAKE_BINDING, FAKE_STREAM } from './fake-media-batch.ts'
import { fakeTables, type Row, type Schema, type Tables } from './fake-tables.ts'

export const BATCH = FAKE_BATCH
export const GROUP = { attempt: testId('a', 1), lineage: testId('e', 1) }
/** Three lots' Research jobs, held by one group in this order. */
export const LOTS = [1, 2, 3].map((n) => ({
  lot: testId('1', n),
  job: testId('2', n),
  input: testId('3', n),
}))

const LIVE = 'active'

/**
 * A lot group running Research for three lots, over the Processing tables. The statements the
 * table store cannot run are answered from the same rows.
 */
export function fakeLotGroup(
  added: Tables = {},
  routes: readonly Route[] = [],
  {
    fallback = [],
    written,
  }: {
    /** Statements answered after the group's own, before its tables. */
    fallback?: readonly Route[]
    written?: Schema['written']
  } = {},
) {
  const tables: Tables = {
    capture_batch: [{ id: BATCH, revision: '7', archived: false }],
    processing_job: LOTS.map(({ job, lot }) => ({
      id: job,
      batch_id: BATCH,
      subject_id: lot,
      stage: 'research',
      revision: '1',
      current_attempt_id: GROUP.attempt,
      state: 'running',
      queue_generation: '1',
      unclaimed_since: null,
    })),
    processing_attempt: [attempt(GROUP.attempt, LOTS[0]!.job, { input_id: LOTS[0]!.input })],
    processing_attempt_lot: LOTS.map(({ job, input }, index) =>
      membership(GROUP.attempt, job, input, index),
    ),
    processing_lot_group: [
      {
        attempt_id: GROUP.attempt,
        lineage_id: GROUP.lineage,
        stage: 'research',
        lots_per_session: 3,
      },
    ],
    processing_question: [],
    processing_proposal_stale: [],
    agent_session: [
      {
        id: testId('f', 1),
        attempt_id: GROUP.attempt,
        session_lineage_id: GROUP.lineage,
        session_state: 'running',
      },
    ],
    agent_session_inbox: [],
    ...added,
  }
  const find = (table: string, change: Row) =>
    tables[table]!.filter((row) =>
      Object.entries(change).every(([key, value]) => row[key] === value),
    )
  const groupOf = (id: unknown) => find('processing_lot_group', { attempt_id: id })
  const batch = () => tables.capture_batch![0]!
  const live = (states: unknown, row: Row) => (states as unknown[]).includes(row.state)
  const known: Route[] = [
    // `selectLotGroup`
    {
      match: 'SELECT lineage_id, stage, lots_per_session FROM public.processing_lot_group',
      reply: ([id]) => groupOf(id),
    },
    // `selectLineageGroupAttempt`
    {
      match: 'SELECT attempt_id FROM public.processing_lot_group WHERE lineage_id=$1',
      reply: ([id]) => find('processing_lot_group', { lineage_id: id }),
    },
    // `selectHoldingGroupAttempt` and `selectActiveGroupMembership`: migration 0062's view, which
    // joins a job to its current attempt only
    {
      match: 'SELECT w.attempt_id FROM public.processing_lot_work w',
      reply: ([job]) => held(job).filter((row) => groupOf(row.attempt_id).length > 0),
    },
    {
      match: 'SELECT 1 FROM public.processing_lot_work WHERE job_id=$1 AND attempt_id=$2',
      reply: ([job, id]) =>
        held(job).filter((row) => row.attempt_id === id && groupOf(id).length > 0),
    },
    // `selectAttemptMembers`: the anchor first, then as they joined
    {
      match: 'SELECT m.job_id, j.subject_id AS lot_id, m.input_id, m.state',
      reply: ([id, all]) => {
        const anchor = find('processing_attempt', { id })[0]?.job_id
        const order = (row: Row) =>
          `${row.job_id === anchor ? 0 : 1} ${String(row.joined_at)} ${String(row.job_id)}`
        return find('processing_attempt_lot', { attempt_id: id })
          .filter((row) => all || row.state === LIVE)
          .sort((a, b) => (order(a) < order(b) ? -1 : 1))
          .map((row) => ({
            ...row,
            lot_id: find('processing_job', { id: row.job_id })[0]!.subject_id,
          }))
      },
    },
    // `countActivePeers`
    {
      match: 'SELECT count(*)::int AS peers FROM public.processing_attempt_lot',
      reply: ([id, job]) => [
        {
          peers: find('processing_attempt_lot', { attempt_id: id, state: LIVE }).filter(
            (row) => row.job_id !== job,
          ).length,
        },
      ],
    },
    // `updateMembershipEnded`
    {
      match: 'UPDATE public.processing_attempt_lot m SET state=$3',
      reply: ([id, job, why]) =>
        find('processing_attempt_lot', { attempt_id: id, job_id: job, state: LIVE }).map((row) => {
          Object.assign(row, { state: why, ended_at: 'now' })
          return { lot_id: find('processing_job', { id: job })[0]!.subject_id }
        }),
    },
    // `updateMembershipsReleased`
    {
      match: 'UPDATE public.processing_attempt_lot SET state=$2',
      reply: ([ids, state]) =>
        find('processing_attempt_lot', { state: LIVE })
          .filter((row) => (ids as unknown[]).includes(row.attempt_id))
          .map((row) => Object.assign(row, { state, ended_at: 'now' })),
    },
    // `updateMemberOpenQuestions`
    {
      match: 'UPDATE public.processing_question SET state=$3',
      reply: ([job, id, state]) =>
        find('processing_question', { job_id: job, attempt_id: id, state: 'open' }).map((row) =>
          Object.assign(row, { state, revision: String(Number(row.revision) + 1) }),
        ),
    },
    // `updateActivePeerJobsState`
    {
      match: 'UPDATE public.processing_job j SET state=$2',
      reply: ([id, state, job]) =>
        find('processing_attempt_lot', { attempt_id: id, state: LIVE })
          .flatMap((row) => find('processing_job', { id: row.job_id, current_attempt_id: id }))
          .filter((row) => row.id !== job)
          .map((row) => Object.assign(row, { state, revision: String(Number(row.revision) + 1) })),
    },
    // `selectEndedGroupMember`
    {
      match:
        /JOIN public\.processing_lot_group g ON g\.attempt_id=m\.attempt_id\s+WHERE m\.attempt_id=\$1/,
      reply: ([id, job]) => ended(id, job),
    },
    // `selectJobLiveAttempts`
    {
      match: 'SELECT DISTINCT a.id AS attempt_id',
      reply: ([job, states]) =>
        tables
          .processing_attempt!.filter((row) => {
            const member = find('processing_attempt_lot', {
              attempt_id: row.id,
              job_id: job,
              state: LIVE,
            }).length
            return (
              (row.job_id === job && live(states, row)) ||
              (member > 0 && (live(states, row) || groupOf(row.id).length > 0))
            )
          })
          .sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1))
          .map((row) => ({ attempt_id: row.id, live: live(states, row) })),
    },
    // `selectLotSuccessorJobs`
    {
      match: "j.stage IN ('research','images') AND NOT b.archived",
      reply: ([lot]) =>
        batch().archived
          ? []
          : find('processing_job', { subject_id: lot }).filter((row) =>
              ['research', 'images'].includes(String(row.stage)),
            ),
    },
    // `selectUnclaimedLotJobs` and `updateUnclaimedJobEnded`
    {
      match: 'SELECT id FROM public.processing_job WHERE subject_id=$1',
      reply: ([lot, stages]) =>
        find('processing_job', { subject_id: lot, state: 'unclaimed' }).filter((row) =>
          (stages as unknown[]).includes(row.stage),
        ),
    },
    {
      match: 'UPDATE public.processing_job SET state=$2, unclaimed_since=NULL',
      reply: ([id, state, generation]) =>
        find('processing_job', { id, state: 'unclaimed' })
          .filter((row) => generation === null || row.queue_generation === generation)
          .map((row) =>
            Object.assign(row, {
              state,
              unclaimed_since: null,
              revision: String(Number(row.revision) + 1),
            }),
          ),
    },
    // `selectLineageBatchRevision`
    {
      match: 'SELECT b.revision::text AS revision FROM public.agent_session_lineage l',
      reply: () => [batch()],
    },
    // `selectLineageFacts`: every session here reads a `/7` input
    {
      match: 'SELECT b.actor_id,b.target_id,b.target_context_id',
      reply: () => [{ ...OWNER, input_version: 'bench-intake-input/7' }],
    },
    // The inbox append: `selectLineageBatchId`, `selectLineageBatch`, its locks,
    // `selectLineageLive` and `insertRawInboxItem`
    {
      match: 'SELECT batch_id FROM public.agent_session_lineage WHERE id=$1',
      reply: () => [{ batch_id: BATCH }],
    },
    { match: /^SELECT 1 FROM public\.\S+( l)? WHERE (l\.)?id=\$1.*FOR UPDATE$/, reply: () => [] },
    {
      match: 'SELECT b.id AS batch_id, b.stream_id',
      reply: () => [
        { batch_id: BATCH, stream_id: FAKE_STREAM, ...OWNER, archived: batch().archived },
      ],
    },
    {
      match: 'SELECT 1 FROM public.agent_session s WHERE s.session_lineage_id=$1',
      reply: ([id]) => [
        ...find('agent_session', { session_lineage_id: id }),
        ...find('processing_job', { id }).filter(
          (row) =>
            row.state === 'unclaimed' ||
            find('processing_attempt_lot', { job_id: id }).some(
              (member) => groupOf(member.attempt_id).length > 0,
            ),
        ),
      ],
    },
    {
      match: /INSERT INTO (public\.)?agent_session_inbox/,
      reply: ([id, lineage, seq, kind, payload, key]) => {
        const value = typeof payload === 'string' ? (JSON.parse(payload) as unknown) : payload
        tables.agent_session_inbox!.push({
          id,
          session_lineage_id: lineage,
          seq,
          kind,
          payload: value,
          idempotency_key: key,
          actor_id: null,
          created_at: '2026-01-01 00:00:00+00',
        })
        return []
      },
    },
  ]
  const held = (job: unknown) => {
    const current = find('processing_job', { id: job })[0]?.current_attempt_id
    return find('processing_attempt_lot', { attempt_id: current, job_id: job, state: LIVE })
  }
  const ended = (id: unknown, job: unknown) =>
    groupOf(id).length
      ? find('processing_attempt_lot', { attempt_id: id, job_id: job }).filter(
          (row) => row.state !== LIVE,
        )
      : []
  const fake = fakeTables(tables, [...routes, ...known, ...fallback], {
    ...(written ? { written } : {}),
    keys: {
      processing_attempt_lot: ['attempt_id', 'job_id'],
      processing_lot_group: ['attempt_id'],
      processing_proposal_stale: ['proposal_id'],
      processing_lane: ['actor_id'],
      agent_session: ['attempt_id'],
      processing_match_search: ['lot_id', 'generation'],
      processing_identity_work: ['proposal_id'],
      processing_identity_work_settlement: ['proposal_id'],
      outbox: ['command_id'],
      idempotency_record: ['actor_id', 'action', 'resource_key', 'key'],
      ui_event: ['stream_id', 'sequence'],
    },
  })
  /** What each session was told, in order. */
  const told = () =>
    tables.agent_session_inbox!.map((row) => ({
      lineage: row.session_lineage_id,
      ...(row.payload as { reason: string; changes: Row[]; brief_revision: string }),
    }))
  /** Ends a lot's part in the group, as the constraint on `ended_at` requires. */
  const leave = (job: string, state: string) =>
    Object.assign(find('processing_attempt_lot', { attempt_id: GROUP.attempt, job_id: job })[0]!, {
      state,
      ended_at: 'now',
    })
  const stateOf = (table: string, id: unknown) => find(table, { id })[0]?.state
  const members = () => tables.processing_attempt_lot!.map((row) => row.state)
  return { ...fake, tables, find, leave, told, stateOf, members }
}

export const OWNER = {
  actor_id: FAKE_BINDING.actorId,
  target_id: FAKE_BINDING.targetId,
  target_context_id: FAKE_BINDING.targetContextId,
}

/** An attempt of `job`, whose session is running unless `change` says otherwise. */
export function attempt(id: string, job: string, change: Row = {}): Row {
  return {
    id,
    batch_id: BATCH,
    job_id: job,
    number: '1',
    input_id: LOTS.find((lot) => lot.job === job)!.input,
    command_id: id.replace(/^./, '4'),
    state: 'running',
    last_sequence: '0',
    ...change,
  }
}

/** A lot's active part in an attempt; `order` is when it joined. */
export function membership(id: string, job: string, input: string, order = 0): Row {
  return {
    attempt_id: id,
    job_id: job,
    input_id: input,
    state: LIVE,
    joined_at: `2026-01-01 00:00:0${order}+00`,
    ended_at: null,
  }
}
