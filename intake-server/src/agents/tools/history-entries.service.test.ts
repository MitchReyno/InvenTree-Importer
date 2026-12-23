import { assert, describe, test } from 'vitest'
import { validate, type SessionAskArgsV2Dto, type SessionInboxItemDto } from '@invimport/contracts'
import { fakePool } from '@invimport/test-kit/fake-pool'
import type { HistoryJob } from '#/agents/model.ts'
import { sealed } from '#/processing/model.ts'
import { manualInputFixture } from '#test/support/processing-input.ts'
import {
  resolveHistoryEntries,
  type HistoryContext,
  type HistoryRow,
} from './history-entries.service.ts'

describe('history entries', () => {
  const id = (n: number) => `4d8a1f60-27ce-4b39-a5d4-${n.toString(16).padStart(12, '0')}`
  const QUESTION = id(1)
  const ANSWER = id(2)
  const ATTEMPT = id(3)
  const COMMAND = id(4)
  const ACTOR = id(5)
  const MANIFEST_DIGEST = Buffer.alloc(32, 7)

  const capture = manualInputFixture()
  const lot = capture.lots[0]
  const job: HistoryJob = {
    id: id(6),
    batchId: capture.id,
    stage: 'examine',
    subjectId: lot.id,
    currentAttemptId: ATTEMPT,
  }

  const ask: SessionAskArgsV2Dto = {
    schema_version: 'bench-intake-question/2',
    subject_id: lot.id,
    reason: 'Two packets look alike.',
    fields: ['identity', 'quantity'],
    title: 'Packet A',
    steps: [
      {
        id: 'same',
        prompt: 'Same Part?',
        assumption: 'Same.',
        answer: {
          kind: 'choice',
          options: [
            { id: 'yes', label: 'Yes, same Part' },
            { id: 'no', label: 'No' },
          ],
          other: true,
        },
      },
      { id: 'left', prompt: 'How many?', assumption: '380.', answer: { kind: 'number' } },
      { id: 'where', prompt: 'Where?', assumption: 'R4.', answer: { kind: 'text' } },
    ],
  }

  /**
   * The question's row as `selectBatchQuestionsById` returns it, its message and spec sealed as
   * the `ask` tool seals them (`sealSessionEnvelope` in `session-messages.service.ts` and the
   * `ask` handler in `handlers.service.ts`). The job has not been restarted, so the question stays answered.
   */
  function questionRow() {
    validate('SessionAskArgsV2', ask)
    const envelope = sealed({
      schema_version: 'bench-intake-session/1',
      job_id: job.id,
      attempt_id: ATTEMPT,
      command_id: COMMAND,
      input_sha256: MANIFEST_DIGEST.toString('hex'),
      sequence: '1',
      kind: 'question',
      payload: ask,
    })
    const spec = sealed(ask)
    return {
      id: QUESTION,
      attempt_id: ATTEMPT,
      job_id: job.id,
      job_subject_id: job.subjectId,
      job_current_attempt_id: ATTEMPT,
      command_id: COMMAND,
      state: 'answered',
      manifest_digest: MANIFEST_DIGEST,
      spec_bytes: spec.bytes,
      spec_digest: spec.digest,
      envelope_bytes: envelope.bytes,
      envelope_digest: envelope.digest,
      disposition: 'accepted',
    }
  }

  /** A batch with no evidence and the given questions; any other statement fails the read. */
  function batchRows(questions: readonly unknown[]) {
    return fakePool([
      { match: 'FROM public.media_version v JOIN public.media_evidence e', reply: () => [] },
      { match: /from "media_evidence_removal"/i, reply: () => [] },
      { match: 'FROM public.processing_question q', reply: () => questions },
    ])
  }

  type AnswerItem = Extract<SessionInboxItemDto, { kind: 'answer' }>

  function answerRow(steps: AnswerItem['payload']['steps']) {
    const item: AnswerItem = {
      id: id(7),
      seq: '2',
      created_at: '2026-11-24T02:08:00.000Z',
      kind: 'answer',
      payload: { question_id: QUESTION, answer_id: ANSWER, steps },
    }
    validate('SessionInboxItem', item)
    const row: HistoryRow = {
      stream: 'inbox',
      jobId: job.id,
      item,
      actorId: ACTOR,
      idempotencyKey: `answer:${ANSWER}`,
    }
    return { row, answer: item.payload }
  }

  async function entriesOf(rows: readonly HistoryRow[], questions: readonly unknown[]) {
    const context: HistoryContext = {
      batchId: capture.id,
      jobs: new Map([[job.id, job]]),
      capture,
      ackedSeq: new Map([[job.id, 2n]]),
    }
    const batch = batchRows(questions)
    const client = await batch.pool.connect()
    const entries = await resolveHistoryEntries(client, context, rows)
    assert.deepEqual(batch.unknown, [])
    return entries
  }

  test("an answer reads as each step's value, links its question and lot, and names its effects", async () => {
    const { row, answer } = answerRow([
      { step_id: 'same', value: { kind: 'choice', option_id: 'yes', label: 'Yes, same Part' } },
      { step_id: 'left', value: { kind: 'number', value: '186', basis: 'counted' } },
      { step_id: 'where', value: { kind: 'text', text: 'Drawer R4' } },
    ])

    const entries = await entriesOf([row], [questionRow()])

    assert.deepEqual(entries, [
      {
        id: 'inbox:2',
        at: '2026-11-24T02:08:00.000Z',
        read: true,
        who: 'operator',
        summary: 'You answered: Yes, same Part · 186 counted · Drawer R4',
        links: [
          { kind: 'question', question_id: QUESTION, label: 'Packet A' },
          { kind: 'lot', lot_id: lot.id, label: 'Packet A' },
          { kind: 'map', lot_id: lot.id },
        ],
        details: {
          kind: 'answer',
          answer,
          effects: [
            { kind: 'quantity', lot_id: lot.id, value: '186', basis: 'counted' },
            { kind: 'note', subject_id: lot.id },
          ],
        },
      },
    ])
  })

  test('a typed "something else" reads as its words and adds a note, with no quantity', async () => {
    const { row, answer } = answerRow([
      { step_id: 'same', value: { kind: 'choice', other: 'A close variant' } },
    ])

    const [entry] = await entriesOf([row], [questionRow()])

    assert.strictEqual(entry.summary, 'You answered: A close variant')
    assert.deepEqual(entry.details, {
      kind: 'answer',
      answer,
      effects: [{ kind: 'note', subject_id: lot.id }],
    })
  })

  type RevisionItem = Extract<SessionInboxItemDto, { kind: 'revision' }>

  async function revisionDetails(payload: RevisionItem['payload']) {
    const item: RevisionItem = {
      id: id(8),
      seq: '1',
      created_at: '2026-12-22T02:08:00.000Z',
      kind: 'revision',
      payload,
    }
    validate('SessionInboxItem', item)
    const row: HistoryRow = {
      stream: 'inbox',
      jobId: job.id,
      item,
      actorId: null,
      idempotencyKey: 'match:1',
    }
    const [entry] = await entriesOf([row], [])
    const activity = { job_id: job.id, stage: job.stage, subject_id: lot.id, agent_note: null }
    validate('BatchActivity', { entries: [{ ...activity, entry }] })
    assert.strictEqual(entry.who, 'app')
    return entry.details
  }

  const notice = { fields: ['identity' as const], reason: 'Match settled the lot.' }

  test('a revision names its source, and each kind of change once in order', async () => {
    const moved = { kind: 'observation' as const, lot_from: lot.id, lot_to: null }
    const changes = [
      { kind: 'match' as const, lot_id: lot.id, from: null, to: '1' },
      { ...moved, observation_id: id(9) },
      { ...moved, observation_id: id(10) },
    ]
    for (const source of [
      { kind: 'operator' as const, actor_id: ACTOR },
      { kind: 'session' as const, stage: 'examine' as const, attempt_id: ATTEMPT },
      { kind: 'match' as const },
      { kind: 'app' as const },
    ]) {
      assert.deepEqual(
        await revisionDetails({
          schema_version: 'bench-intake-revision/2',
          ...notice,
          changes,
          source,
          brief_revision: '4',
        }),
        {
          kind: 'revision',
          ...notice,
          revision_source: source,
          change_kinds: ['match', 'observation'],
        },
      )
    }
  })

  test('a revision whose payload names no source leaves it out', async () => {
    assert.deepEqual(await revisionDetails(notice), { kind: 'revision', ...notice })
  })
})
