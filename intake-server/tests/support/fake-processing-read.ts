import { sessionHandlerVersion } from '#/processing/sessions/session-policy.ts'
import type { ProcessingFieldDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import type { Route } from '@invimport/test-kit/fake-pool'
import { captureInTransaction } from '#/capture/capture.service.ts'
import { sealed } from '#/processing/model.ts'
import { fakeLotClaim } from './fake-lot-claim.ts'
import { BATCH, LOTS } from './fake-lot-group.ts'
import type { Row } from './fake-tables.ts'

/** Examine's identity of the lot, which what its session published rests on. */
const IDENTITY = testId('7', 99)

/** The states of a job under way that this batch's are given. */
const ACTIVE = ['queued', 'running', 'waiting_for_user', 'interrupted']

export interface FakePublished {
  id: string
  /** The lot whose session published it. */
  lot: string
  fields?: readonly ProcessingFieldDto[]
  /** An identity amendment, rather than Research's own output. */
  amends?: boolean
  /** An identity kept without the candidates its contract requires, as damaged data. */
  damaged?: boolean
  /** Which earlier session published it, rather than the one asked last. */
  session?: number
  /** The earlier output it was kept from, and the stored patch (`processing_proposal_kept`). */
  kept?: { from: string; patch: string }
}

/**
 * The first two lots at work in one session, and the third waiting for another, with what the
 * session published and asked. A read of the batch's Processing is answered from it.
 */
export async function fakeProcessingRead({
  batch,
  proposals = [],
  questions = [],
  routes = [],
}: {
  batch?: NonNullable<Parameters<typeof fakeLotClaim>[0]>['batch']
  proposals?: readonly FakePublished[]
  questions?: readonly (FakePublished & { state?: string })[]
  routes?: readonly Route[]
} = {}) {
  const state = {
    paused: false,
    /** Proposals with a stale row, on a broken basis, or under an outcome the lot has left. */
    stale: [] as string[],
    broken: [] as string[],
    moved: [] as string[],
    /** Amendments Match keeps, or has yet to decide on. */
    held: [] as string[],
    /** Lots Match holds, whose messages their group skips. */
    heldLots: [] as string[],
  }
  const jobOf = (lot: string) => LOTS.find((entry) => entry.lot === lot)!.job
  /** A lot's work, as `processing_lot_work` shows it: its attempt and its own input there. */
  const workOf = (id: string) => {
    const attempt_id = fake.job(id)!.current_attempt_id
    const [attempt] = fake.find('processing_attempt', { id: attempt_id })
    const [member] = fake.find('processing_attempt_lot', { attempt_id, job_id: id })
    const [input] = fake.find('processing_input', { id: member?.input_id })
    return attempt && input && { attempt, input, member: member! }
  }
  /** An earlier session of the job's, with its own command and an input of the same content. */
  const earlier = (job: string, session: number) => {
    const { attempt, input } = asked.get(job)!
    const own: Row = { ...input, id: testId('4', 700 + session) }
    if (!fake.find('processing_input', { id: own.id }).length) {
      fake.tables.processing_input!.push(own)
    }
    return {
      attempt: {
        ...attempt,
        id: testId('4', 900 + session),
        command_id: testId('4', 800 + session),
      },
      input: own,
    }
  }
  /** What a message of the session's is kept as (`sealSessionEnvelope`). */
  const message = (
    { id: messageId, sequence }: { id: string; sequence: number },
    { session, lot }: FakePublished,
    kind: 'proposal' | 'question',
    payload: object,
  ) => {
    const id = jobOf(lot)
    const { attempt, input } = session === undefined ? asked.get(id)! : earlier(id, session)
    const envelope = sealed({
      schema_version: 'bench-intake-session/1',
      job_id: id,
      attempt_id: attempt.id,
      command_id: attempt.command_id,
      input_sha256: (input.manifest_digest as Buffer).toString('hex'),
      sequence: String(sequence),
      kind,
      payload,
    })
    return {
      job_id: id,
      attempt_id: attempt.id,
      command_id: attempt.command_id,
      input_id: input.id,
      manifest_digest: input.manifest_digest,
      message_id: messageId,
      envelope_bytes: envelope.bytes,
      envelope_digest: envelope.digest,
      disposition: 'accepted',
    }
  }
  /** An output's own message, numbered in its session: proposals, oldest first, then questions. */
  const sent = (published: FakePublished) => {
    const order = [...proposals.toReversed(), ...questions]
    const until = order.slice(0, order.indexOf(published) + 1)
    return {
      id: testId('6', until.length),
      sequence: until.filter(({ session }) => session === published.session).length,
    }
  }
  const askOf = ({ fields = ['quantity'], lot }: FakePublished) => ({
    schema_version: 'bench-intake-question/2',
    subject_id: lot,
    reason: 'The label is torn.',
    fields,
    steps: [
      {
        id: 'count',
        prompt: 'How many are in the packet?',
        assumption: 'Treating the packet as full.',
        answer: { kind: 'number' },
      },
    ],
  })
  const valueOf = ({ amends, damaged, fields = ['identity'], lot }: FakePublished) => ({
    ...(amends
      ? { schema_version: 'research-identity/1', resolution: 'unresolved', tried: ['The label.'] }
      : { schema_version: damaged ? 'examine-identity/2' : 'research/1' }),
    subject_id: lot,
    summary: 'Found the datasheet.',
    sources: [{ kind: 'web_page', url: 'https://example.com/sheet', title: 'Datasheet' }],
    relies_on: { fields, sources: [{ kind: 'proposal', proposal_id: IDENTITY }] },
  })
  /** Each lot's identity revision when its output was published (`recordPublishedUnder`). */
  const publishedUnder = new Map<unknown, unknown>()
  /** Each job's work when the session spoke, by job: a lot may have moved on since. */
  const asked = new Map<string, NonNullable<ReturnType<typeof workOf>>>()
  const questionState = new Map(questions.map(({ id, state: kept = 'open' }) => [id, kept]))
  const questionRows = () =>
    questions.map((question) => {
      const spec = sealed(askOf(question))
      return {
        ...message(sent(question), question, 'question', askOf(question)),
        id: question.id,
        batch_id: BATCH,
        revision: '1',
        state: questionState.get(question.id)!,
        spec_bytes: spec.bytes,
        spec_digest: spec.digest,
        asked_at: new Date('2026-01-01T00:00:00.000Z'),
      }
    })
  const openNow = ({ attempt_id, job_id, state: kept }: Row) =>
    kept === 'open' && fake.job(job_id)!.current_attempt_id === attempt_id
  const among = (ids: unknown, id: unknown) => (ids as unknown[]).includes(id)

  const fake = fakeLotClaim({
    batch,
    tables: { agent_session_outbox: [], agent_slot: [], processing_answer: [] },
    routes: [
      ...routes,
      // `selectAttemptedJobs`: `jobColumns` in order, then the version and count of its first turn
      {
        match: /^select .* from "processing_job" inner join "processing_lot_work"/,
        reply: () =>
          fake.tables
            .processing_job!.map((row) => ({ row, work: workOf(String(row.id)) }))
            .flatMap(({ row, work }) =>
              work
                ? [
                    [
                      row.id,
                      row.batch_id,
                      row.subject_id,
                      row.stage,
                      row.revision,
                      row.state,
                      row.current_attempt_id,
                      work.attempt.id,
                      work.attempt.state,
                      work.attempt.command_id,
                      work.attempt.number,
                      work.input.manifest_bytes,
                      work.input.manifest_digest,
                      sessionHandlerVersion,
                      '0',
                    ],
                  ]
                : [],
            ),
      },
      // `selectPausedAmong`
      { match: 'from "agent_batch_pause"', reply: () => (state.paused ? [[BATCH]] : []) },
      // `selectEndedJobs`
      {
        match: 'WHERE j.batch_id=$1 AND j.current_attempt_id IS NULL',
        reply: ([, failed]) =>
          fake.tables
            .processing_job!.filter(
              ({ current_attempt_id: attempt, id, state: now }) =>
                attempt === null &&
                now !== 'unclaimed' &&
                ((failed && now === 'failed') ||
                  fake.find('processing_attempt_lot', { job_id: id }).length),
            )
            .map(({ id, revision, stage, state: now, subject_id }) => ({
              id,
              subject_id,
              stage,
              revision: String(revision),
              state: now,
            })),
      },
      // `selectHeldAmendments`
      {
        match: "w.kind='amendment'",
        reply: () => state.held.map((proposal_id) => ({ proposal_id })),
      },
      // `selectInputManifests`
      {
        match: 'SELECT id, manifest_bytes, manifest_digest FROM public.processing_input',
        reply: ([ids]) => fake.tables.processing_input!.filter(({ id }) => among(ids, id)),
      },
      // `selectProposalsByJob`, given newest first, and `selectQuestionsByJob`
      {
        match: 'ORDER BY member.job_id, member.joined_at DESC',
        reply: ([ids]) =>
          proposals
            .filter(({ lot }) => among(ids, jobOf(lot)))
            .map((proposal) => {
              const value = sealed(valueOf(proposal))
              return {
                ...message(sent(proposal), proposal, 'proposal', valueOf(proposal)),
                id: proposal.id,
                value_bytes: value.bytes,
                value_digest: value.digest,
                ...(proposal.kept
                  ? {
                      kept_from: proposal.kept.from,
                      kept_under: publishedUnder.get(proposal.lot),
                      patch_bytes: Buffer.from(proposal.kept.patch),
                    }
                  : {}),
              }
            }),
      },
      {
        match: 'OVER (PARTITION BY q.job_id ORDER BY q.asked_at',
        reply: ([ids]) => questionRows().filter(({ job_id }) => among(ids, job_id)),
      },
      // `selectBatchVersionBlobs`: nothing published here cites a photo
      { match: /^select "id", "evidence_id", "blob_digest" from "media_version"/, reply: () => [] },
      // `selectAttemptOpenCounts`
      {
        match: 'COUNT(*)::int AS open_count',
        reply: ([, attempts]) => {
          const open = questionRows().filter(
            (row) => row.state === 'open' && among(attempts, row.attempt_id),
          )
          return [...new Set(open.map(({ job_id }) => job_id))].map((job_id) => ({
            job_id,
            open_count: open.filter((row) => row.job_id === job_id).length,
          }))
        },
      },
      // `selectProposalCurrentnessFacts`: open questions sharing a field and the lot
      {
        match: ') AS provisional_question_ids',
        reply: ([, ids]) =>
          proposals
            .filter(({ id }) => ids === null || among(ids, id))
            .map(({ fields = ['identity'], id, lot }) => ({
              id,
              stale: state.stale.includes(id) ? 'answer_received' : null,
              provisional_question_ids: questionRows()
                .filter(openNow)
                .filter(({ job_id }) => job_id === jobOf(lot))
                .flatMap((row) => questions.filter((question) => question.id === row.id))
                .filter(({ fields: about = ['quantity'] }) =>
                  about.some((field) => fields.includes(field)),
                )
                .map((question) => question.id),
            })),
      },
      // `selectFailingProposals` and `selectProposalsMovedOnMatch`
      {
        match: /\$1::uuid.*\$2::uuid\[\]/s,
        reply: () => state.broken.map((id) => ({ root: id, id })),
      },
      {
        match: 'WITH RECURSIVE built(id)',
        reply: () => state.moved.map((id) => ({ id })),
      },
      // `selectEarlierSessionCounts`: each is in its first session
      { match: 'count(*)::text AS earlier', reply: () => [] },
      // `selectContinuationFacts` and `selectLotGroupMembers`
      {
        match: 'FROM unnest($1::uuid[], $2::uuid[]) AS v(attempt_id, job_id)',
        reply: ([attempts, jobs]) =>
          (attempts as string[]).map((attempt_id, index) => {
            const [session] = fake.find('agent_session', { attempt_id })
            const [attempt] = fake.find('processing_attempt', { id: attempt_id })
            const job_id = (jobs as string[])[index]!
            return {
              attempt_id,
              job_id,
              batch_id: BATCH,
              session_state: session!.session_state,
              turn_count: '1',
              attempt_state: attempt!.state,
              current_attempt_id: fake.job(job_id)!.current_attempt_id,
              paused: state.paused,
              archived: batch?.archived ?? false,
            }
          }),
      },
      // `selectJobsWithSessionHistory`, `selectQuestionReplacements`, `selectQuestionClosures`, `selectAnswersOfJobs` and
      // `selectAnswerDeliveries`: nothing was answered or replaced
      {
        match: 'WHERE j.id=ANY($1::uuid[]) AND j.batch_id=$2',
        reply: ([ids]) => (ids as string[]).map((id) => ({ id })),
      },
      { match: 'FROM public.processing_question_replacement', reply: () => [] },
      { match: 'FROM public.processing_question_closure', reply: () => [] },
      { match: 'FROM public.processing_answer a', reply: () => [] },
      { match: "AND i.idempotency_key LIKE 'answer:%'", reply: () => [] },
      // `selectCurrentJobs`, which Start fresh reads, and `selectJobsHoldingSlots`
      {
        match: 'SELECT j.id, j.batch_id, j.subject_id, j.stage, j.retry_match, s.session_state',
        reply: ([ids]) =>
          (ids as string[]).flatMap((id) => {
            const row = fake.job(id)!
            const work = workOf(id)
            if (!work) {
              return []
            }
            const [session] = fake.find('agent_session', { attempt_id: work.attempt.id })
            return [
              {
                ...row,
                ...work.input,
                id,
                batch_id: BATCH,
                job_state: row.state,
                attempt_id: row.current_attempt_id,
                session_state: session!.session_state,
                grouped: true,
                membership_state: work.member.state,
              },
            ]
          }),
      },
      { match: 'SELECT DISTINCT a.job_id', reply: () => [] },
      // `selectResearchOwnedLots`: every lot whose Research a session has held
      {
        match: 'SELECT DISTINCT j.subject_id AS lot_id',
        reply: () =>
          fake
            .find('processing_job', { stage: 'research' })
            .filter(({ id }) => fake.find('processing_attempt_lot', { job_id: id }).length)
            .map(({ subject_id }) => ({ lot_id: subject_id })),
      },
      // `selectQuestionFigures` and the figures of what was published: none shows any
      { match: 'SELECT f.proposal_id, f.field, f.figure_index', reply: () => [] },
      { match: 'FROM public.processing_question_figure f', reply: () => [] },
      // `selectActiveBatchIds`
      {
        match: /^select distinct .* from "processing_job" inner join "processing_attempt"/,
        reply: () =>
          fake.tables.processing_job!.some((row) => ACTIVE.includes(String(row.state)))
            ? [[BATCH]]
            : [],
      },
      // `selectCurrentMemberships`, its columns in order
      {
        match: /^select .* from "processing_job" inner join "processing_attempt" .* left join/s,
        reply: (ids) =>
          fake.tables
            .processing_job!.filter(({ id }) => ids.includes(id))
            .map((row) => ({ row, work: workOf(String(row.id)) }))
            .flatMap(({ row, work }) =>
              work
                ? [
                    [
                      true,
                      fake.find('processing_attempt_lot', {
                        attempt_id: work.attempt.id,
                        job_id: row.id,
                      })[0]!.state,
                      state.heldLots.includes(String(row.subject_id)),
                      row.subject_id,
                      work.attempt.state,
                      fake.find('agent_session', { attempt_id: work.attempt.id })[0]!.session_state,
                      row.id,
                    ],
                  ]
                : [],
            ),
      },
    ],
  })
  const waiting = fake.job(LOTS[2]!.job)!
  waiting.state = 'held'
  if ((await fake.claim()) !== 1) {
    throw new Error('the lots were not claimed')
  }
  Object.assign(waiting, { state: 'unclaimed' })
  const attempt = String(fake.job(LOTS[0]!.job)!.current_attempt_id)
  fake.find('processing_attempt', { id: attempt })[0]!.state = 'running'
  Object.assign(fake.find('agent_session', { attempt_id: attempt })[0]!, {
    session_state: 'running',
    progress: 'responding',
  })
  for (const { job } of LOTS.slice(0, 2)) {
    fake.job(job)!.state = 'running'
    asked.set(job, workOf(job)!)
  }
  const client = await fake.pool.connect()
  const { snapshot } = await captureInTransaction(client, fake.config, BATCH)
  for (const { lot_id, identity_revision } of fake.tables.processing_match!) {
    publishedUnder.set(lot_id, identity_revision)
  }
  /** Takes a lot's job from its session, as queueing it again does, then ends that wait as `state`. */
  const letGo = (id: string, state: string) => {
    for (const member of fake.find('processing_attempt_lot', { job_id: id, state: 'active' })) {
      Object.assign(member, { state: 'released', ended_at: '2026-01-02 00:00:00+00' })
    }
    Object.assign(fake.job(id)!, {
      state,
      current_attempt_id: null,
      unclaimed_since: state === 'unclaimed' ? '2026-01-02 00:00:00+00' : null,
    })
  }
  return {
    letGo,
    ...fake,
    attempt,
    client,
    facts: state,
    questionState,
    snapshot,
  }
}
