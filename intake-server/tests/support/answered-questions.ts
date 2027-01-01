import { assert } from 'vitest'
import type { ProcessingAnswerDto, ProcessingSnapshotDto } from '@invimport/contracts'
import { type Capture, type Session } from './session-questions.ts'
import { captureRevision, processingOf } from './batch-routes.ts'
import type { Fixture } from './lot-pipeline.ts'

export type Question = ProcessingSnapshotDto['jobs'][number]['questions'][number]

export const choiceStep = {
  id: 'labels',
  prompt: 'Are the package labels reliable?',
  assumption: 'Treat labels as provisional.',
  answer: {
    kind: 'choice',
    options: [
      { id: 'verified', label: 'Contents verified' },
      { id: 'differ', label: 'Some packages differ' },
    ],
    other: true,
  },
}

export const numberStep = {
  id: 'count',
  prompt: 'How many 1N4148 diodes are in the loose bag?',
  assumption: '200 (estimate).',
  answer: { kind: 'number' },
}

export const textStep = {
  id: 'where',
  prompt: 'Where does it go?',
  assumption: 'Drawer R4.',
  answer: { kind: 'text' },
}

export function ask(subjectId: string, steps: unknown[], extra: Record<string, unknown> = {}) {
  return {
    schema_version: 'bench-intake-question/2',
    subject_id: subjectId,
    reason: 'The bag is half full.',
    fields: ['identity', 'quantity'],
    title: 'Labels, count and place',
    steps,
    ...extra,
  }
}

export async function question(fixture: Fixture, batchId: string, questionId: string) {
  const found = (await processingOf(fixture, batchId)).jobs
    .flatMap((job) => job.questions)
    .find((item) => item.id === questionId)
  assert.ok(found, 'question in the read')
  return found
}

export async function answer(
  fixture: Fixture,
  capture: Capture,
  session: Pick<Session, 'attempt' | 'input'>,
  questionId: string,
  body: Record<string, unknown>,
) {
  const input = await fixture.db.pool.query<{ sha256: string }>(
    "SELECT encode(manifest_digest,'hex') AS sha256 FROM processing_input WHERE id=$1",
    [session.input],
  )
  const answered = await fixture.http(
    `/batches/${capture.batch.id}/questions/${questionId}/answers`,
    {
      expected_question_revision: '1',
      expected_capture_revision: await captureRevision(fixture, capture.batch.id),
      attempt_id: session.attempt,
      input_sha256: input.rows[0].sha256,
      ...body,
    } satisfies Partial<ProcessingAnswerDto>,
  )
  assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
  return answered.value as { answer_id: string }
}

/** Hints of `kind` on the batch's stream. */
export async function sessionChanges(
  fixture: Fixture,
  batchId: string,
  kind: 'session_changed' | 'processing_changed' = 'session_changed',
) {
  const rows = await fixture.db.pool.query<{ count: string }>(
    `SELECT count(*)::text FROM ui_event e JOIN ui_stream s ON s.id=e.stream_id
      WHERE s.stream_key=$1 AND e.kind=$2`,
    [`capture:${batchId}`, kind],
  )
  return Number(rows.rows[0].count)
}

export async function ackLog(fixture: Fixture, lineageId: string) {
  const rows = await fixture.db.pool.query<{ from_seq: string; to_seq: string; acked_at: Date }>(
    `SELECT from_seq::text, to_seq::text, acked_at FROM agent_session_ack
      WHERE session_lineage_id=$1 ORDER BY to_seq`,
    [lineageId],
  )
  return rows.rows
}

export function full(item: Question) {
  assert.ok(item.answer && 'values' in item.answer, JSON.stringify(item.answer))
  return item.answer
}
