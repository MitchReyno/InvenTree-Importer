import { valueRef, type ProcessingAnswerDto, type SessionAskArgsV2Dto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { lockCaptureForEdit } from '#/capture/capture.service.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { sealed } from '#/processing/model.ts'
import { answerQuestion } from '#/processing/questions/answers.service.ts'
import { RUN, STOCK_PLAN } from './fake-executor.ts'
import { inboxRoutes, noticeRow } from './fake-inbox.ts'
import { lotInput } from './fake-lot-work.ts'
import { fakeManualBatch } from './fake-manual-batch.ts'
import { BATCH, PART, STREAM } from './fake-manual-run.ts'
import type { Row } from './fake-tables.ts'
import { stageLeadInputFixture } from './processing-input.ts'

export const QUESTION = testId('5', 1)
/** The session that asked, and another whose published work relies on the answered fields. */
export const [ASKER, RELYING] = [testId('2', 1), testId('2', 2)]
export const ATTEMPT = testId('a', 1)
const [COMMAND, INPUT, MESSAGE] = [testId('4', 1), testId('3', 1), testId('6', 1)]
export const RELIED_ON = testId('7', 9)
/** The lead's identities of that work's lot, which the work cites, and of the lot it cites in turn. */
const [OWN_IDENTITY, CITED_IDENTITY] = [testId('7', 7), testId('7', 8)]
const AT = '2026-01-01 00:00:00+00'
const AGENT = {
  provider: 'claude',
  authentication: 'subscription',
  model: 'claude-opus-5',
} as const

type Step = SessionAskArgsV2Dto['steps'][number]
const COUNT: Step = {
  id: 'count',
  prompt: 'How many are in the packet?',
  assumption: 'Treating the packet as full.',
  answer: { kind: 'number' },
}
const WHERE: Step = {
  id: 'where',
  prompt: 'Where is it kept?',
  assumption: 'In the drawer.',
  answer: { kind: 'text' },
}

export const COUNTED = {
  step_id: 'count',
  value: { kind: 'number', value: '12', basis: 'counted' },
} as const
export const PLACED = { step_id: 'where', value: { kind: 'text', text: 'Drawer R4' } } as const

/**
 * An operator's batch where a session asked how many of `about` there are and where it is kept:
 * a lot's own session when `asker` is that lot, the lead session when it is null.
 */
export function fakeQuestion({ about, asker }: { about: string | null; asker: string | null }) {
  const state = {
    /** The answer's size as PostgreSQL's jsonb text. */
    bytes: 200,
    /** The subject whose fields the other session's work relies on. */
    relied: null as string | null,
    /** The session whose work that is. */
    owner: RELYING,
    /** The quantity of that subject the work names, if it names it. */
    named: null as string | null,
    /** Whether it relies on the quantity by its fields too. */
    byField: true,
    /** A lot whose identity, resting on its markings, the identity of that subject cites. */
    cites: null as string | null,
  }
  const manifest = asker
    ? lotInput(asker)
    : sealed(stageLeadInputFixture(AGENT, 'shared-vm-agent/4', BATCH))
  const input_sha256 = manifest.digest.toString('hex')
  const ask: SessionAskArgsV2Dto = {
    schema_version: 'bench-intake-question/2',
    subject_id: about,
    reason: 'The label is torn.',
    fields: about === PART ? ['quantity', 'markings'] : ['quantity'],
    // `question-checks.ts` refuses a number step about anything but a lot
    steps: about === PART ? [{ ...COUNT, answer: { kind: 'text' } }, WHERE] : [COUNT, WHERE],
  }
  // As `sealSessionEnvelope` and the `ask` handler seal them
  const spec = sealed(ask)
  const envelope = sealed({
    schema_version: 'bench-intake-session/1',
    job_id: ASKER,
    attempt_id: ATTEMPT,
    command_id: COMMAND,
    input_sha256,
    sequence: '1',
    kind: 'question',
    payload: ask,
  })
  const owner = {
    actor_id: RUN.actorId,
    target_id: STOCK_PLAN.targetId,
    target_context_id: STOCK_PLAN.contextId,
  }
  /** Each subject whose fields the answer was said to change, in order. */
  const superseded: { subject: unknown; fields: unknown; countsFacts: boolean }[] = []
  /** The proposals the answer made stale. */
  const staled: string[] = []
  const fake = fakeManualBatch({
    tables: {
      processing_job: [
        {
          id: ASKER,
          batch_id: BATCH,
          subject_id: asker,
          stage: asker ? 'research' : 'examine',
          revision: '1',
          state: 'running',
          current_attempt_id: ATTEMPT,
        },
      ],
      processing_attempt: [
        {
          id: ATTEMPT,
          batch_id: BATCH,
          job_id: ASKER,
          number: '1',
          input_id: INPUT,
          command_id: COMMAND,
          profile_id: 'shared-vm-agent/4',
          channel_digest: Buffer.alloc(32),
          state: 'running',
          last_sequence: '1',
        },
      ],
      processing_attempt_lot: [{ attempt_id: ATTEMPT, job_id: ASKER, input_id: INPUT }],
      processing_input: [
        {
          id: INPUT,
          batch_id: BATCH,
          manifest_bytes: manifest.bytes,
          manifest_digest: manifest.digest,
          // The fixtures' own
          capture_revision: '12',
        },
      ],
      processing_message: [
        {
          id: MESSAGE,
          attempt_id: ATTEMPT,
          sequence: '1',
          envelope_bytes: envelope.bytes,
          envelope_digest: envelope.digest,
          disposition: 'accepted',
        },
      ],
      processing_question: [
        {
          id: QUESTION,
          batch_id: BATCH,
          job_id: ASKER,
          attempt_id: ATTEMPT,
          message_id: MESSAGE,
          input_id: INPUT,
          revision: '1',
          state: 'open',
          blocks_approval: false,
          spec_bytes: spec.bytes,
          spec_digest: spec.digest,
          asked_at: AT,
        },
      ],
      processing_answer: [],
      agent_session_inbox: [],
      capture_edit_publication: [],
    },
    routes: [
      ...inboxRoutes({
        batch: () => ({
          batch_id: BATCH,
          stream_id: STREAM,
          ...owner,
          archived: fake.tables.capture_batch![0]!.archived,
        }),
        append: (notice) => fake.tables.agent_session_inbox!.push(noticeRow(notice)),
      }),
      // `selectJsonTextBytes`
      { match: 'octet_length($1::jsonb::text)', reply: () => [{ bytes: state.bytes }] },
      // `selectLatestLotFacts`: the lead has counted no lot; the operator did
      { match: 'SELECT DISTINCT ON (v.subject_id)', reply: () => [] },
      // `selectLeadInput`: the lead's own, where it is the lead that asked
      {
        match: "WHERE j.batch_id=$1 AND j.stage='examine'",
        reply: () =>
          asker ? [] : [{ manifest_bytes: manifest.bytes, manifest_digest: manifest.digest }],
      },
      // What `fieldsSuperseded` asks: the other session's proposal rests on one subject's fields
      { match: 'has_table_privilege', reply: () => [{ visible: true, match: false }] },
      {
        // `selectProposalsOnFields`: work naming each value that changed isn't found by the field
        match: 'WITH direct AS',
        reply: ([, subject, fields, changed], text) => {
          superseded.push({ subject, fields, countsFacts: !text.includes("- 'quantity'") })
          const named = state.named !== null && changed !== '[]'
          const rests =
            subject === state.relied && state.byField && !named && !staled.includes(RELIED_ON)
          if (subject === state.cites && (fields as string[]).includes('markings')) {
            return [{ id: CITED_IDENTITY, lineage: ASKER }]
          }
          return rests ? [{ id: RELIED_ON, lineage: state.owner }] : []
        },
      },
      {
        // `selectReliedValues`
        match: "jsonb_to_recordset(p.relies_on->'values')",
        reply: ([, lots]) =>
          state.named !== null &&
          (lots as unknown[]).includes(state.relied) &&
          !staled.includes(RELIED_ON)
            ? [
                {
                  id: RELIED_ON,
                  lineage: state.owner,
                  lot_id: state.relied,
                  field: 'quantity',
                  ref: valueRef(state.relied!, 'quantity', state.named),
                },
              ]
            : [],
      },
      {
        match: 'INSERT INTO public.processing_proposal_stale',
        reply: ([ids]) => {
          staled.push(...(ids as string[]))
          return []
        },
      },
      {
        // `selectProposalsCitingProposals`
        match: 'unnest($2::uuid[]) AS stale(id)',
        reply: ([, ids]) => {
          const citing = [
            { of: CITED_IDENTITY, id: OWN_IDENTITY, lineage: ASKER },
            { of: OWN_IDENTITY, id: RELIED_ON, lineage: state.owner },
          ]
          return citing
            .filter(({ id, of }) => (ids as string[]).includes(of) && !staled.includes(id))
            .map(({ id, lineage }) => ({ id, lineage, fields: ['identity'] }))
        },
      },
      {
        // `selectLineagesPinningProposals`: that work's session was started from its lot's identity
        match: "'pinned_proposal_ids') ?| $2::text[]",
        reply: ([, ids]) =>
          (ids as string[]).includes(OWN_IDENTITY)
            ? [{ lineage: state.owner, pinned: [OWN_IDENTITY] }]
            : [],
      },
      {
        match: "'schema_version' AS kind",
        reply: ([ids]) =>
          (ids as string[]).map((id) => ({
            id,
            kind: id === RELIED_ON ? 'research/1' : 'examine-identity/2',
          })),
      },
      {
        match: 'SELECT b.actor_id,b.target_id,b.target_context_id',
        reply: () => [owner],
      },
    ],
  })
  const config = {
    ...fake.config,
    channelSecret: 'c'.repeat(32),
    profileId: 'shared-vm-agent/4',
  } as unknown as ProcessingConfig
  const revision = () => String(fake.tables.capture_batch![0]!.revision)
  /** The answer the page sends, for the question and capture as they are now. */
  const answerOf = (steps: ProcessingAnswerDto['steps']): ProcessingAnswerDto => ({
    schema_version: 'bench-intake-answer/2',
    expected_question_revision: '1',
    expected_capture_revision: revision(),
    attempt_id: ATTEMPT,
    input_sha256,
    steps,
  })
  const answer = (
    steps: ProcessingAnswerDto['steps'],
    change: Partial<ProcessingAnswerDto> = {},
    key = 'answer',
  ) =>
    answerQuestion(fake.pool, config, lockCaptureForEdit, BATCH, QUESTION, key, {
      ...answerOf(steps),
      ...change,
    }) as Promise<{
      answer_id: string
      question_id: string
      attempt_id: string
      capture_revision: string
    }>
  /** What a session was told: its inbox items' payloads. */
  const told = (lineage: string) =>
    fake.tables
      .agent_session_inbox!.filter((row) => row.session_lineage_id === lineage)
      .map(({ payload }) => (typeof payload === 'string' ? JSON.parse(payload) : payload) as Row)
  return { ...fake, answer, revision, staled, state, superseded, told }
}
