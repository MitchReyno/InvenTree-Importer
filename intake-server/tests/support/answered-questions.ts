import { assert } from 'vitest'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import type { ProcessingAnswerDto, ProcessingSnapshotDto } from '@invimport/contracts'
import { processingFixture } from '#test/support/processing.ts'
import { lotSession } from '#test/support/sessions.ts'
import { sealed } from '#/processing/model.ts'
import { transaction } from '#/db/database.ts'
import { issueSessionCapability } from '#/agents/tools/capability.service.ts'
import { startSessionToolServer } from '#/agents/tools/server.ts'

export type Fixture = Awaited<ReturnType<typeof processingFixture>>

export type Capture = Awaited<ReturnType<Fixture['seedCapture']>>

export type Session = Awaited<ReturnType<typeof lotSession>> & { token: string }

export type Question = ProcessingSnapshotDto['jobs'][number]['questions'][number]

export interface ToolResult {
  ok: boolean
  id?: string
  error?: string
  issues?: { path: string }[]
  items?: { seq: string; kind: string }[]
}

export async function call(
  url: string,
  token: string,
  name: string,
  args: Record<string, unknown>,
) {
  const client = new Client({ name: 'answered-questions-test', version: '1' })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  )
  try {
    const result = await client.callTool({ name, arguments: args })
    return result.structuredContent as unknown as ToolResult
  } finally {
    await client.close()
  }
}

export async function withSessions(
  run: (context: {
    fixture: Fixture
    capture: Capture
    url: string
    a: Session
    b: Session
  }) => Promise<void>,
) {
  const fixture = await processingFixture()
  const server = await startSessionToolServer({
    pool: fixture.runner.pool,
    config: fixture.config,
    statusIntervalMs: 60_000,
  })
  try {
    const capture = await fixture.seedCapture()
    const a = await lotSession(fixture, capture, capture.packetA)
    const b = await lotSession(fixture, capture, capture.packetB)
    const issue = (attemptId: string) =>
      transaction(fixture.runner.pool, (client) => issueSessionCapability(client, attemptId))
    await run({
      fixture,
      capture,
      url: server.url,
      a: { ...a, token: await issue(a.attempt) },
      b: { ...b, token: await issue(b.attempt) },
    })
  } finally {
    await server.close()
    await fixture.dispose()
  }
}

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

export async function snapshot(fixture: Fixture, batchId: string) {
  const read = await fixture.http(`/batches/${batchId}/processing`)
  assert.strictEqual(read.status, 200, JSON.stringify(read.value))
  return read.value as ProcessingSnapshotDto
}

export async function question(fixture: Fixture, batchId: string, questionId: string) {
  const found = (await snapshot(fixture, batchId)).jobs
    .flatMap((job) => job.questions)
    .find((item) => item.id === questionId)
  assert.ok(found, 'question in the read')
  return found
}

export async function captureRevision(fixture: Fixture, batchId: string) {
  return ((await fixture.http(`/batches/${batchId}`)).value as { revision: string }).revision
}

export async function answer(
  fixture: Fixture,
  capture: Capture,
  session: Session,
  questionId: string,
  body: Record<string, unknown>,
) {
  const answered = await fixture.http(
    `/batches/${capture.batch.id}/questions/${questionId}/answers`,
    {
      expected_question_revision: '1',
      expected_capture_revision: await captureRevision(fixture, capture.batch.id),
      attempt_id: session.attempt,
      input_sha256: sealed(session.manifest).digest.toString('hex'),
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
