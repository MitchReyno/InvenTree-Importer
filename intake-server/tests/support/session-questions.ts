import { assert } from 'vitest'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import type { ProcessingSnapshotDto } from '@invimport/contracts'
import { processingFixture } from './processing.ts'
import { lotSession } from './sessions.ts'
import { transaction } from '#/db/database.ts'
import { issueSessionCapability } from '#/agents/tools/capability.service.ts'
import { startSessionToolServer } from '#/agents/tools/server.ts'

export type Fixture = Awaited<ReturnType<typeof processingFixture>>

export type Capture = Awaited<ReturnType<Fixture['seedCapture']>>

export type Session = Awaited<ReturnType<typeof lotSession>> & { token: string }

export interface ToolResult {
  ok: boolean
  id?: string
  error?: string
  message?: string
  issues?: { path: string; rule: string }[]
  items?: { id: string; seq: string; kind: string; payload: Record<string, unknown> }[]
}

export async function connect(url: string, token: string) {
  const client = new Client({ name: 'session-questions-test', version: '1' })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  )
  return client
}

export async function call(
  url: string,
  token: string,
  name: string,
  args: Record<string, unknown>,
) {
  const client = await connect(url, token)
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
    issue: (attemptId: string) => Promise<string>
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
      issue,
    })
  } finally {
    await server.close()
    await fixture.dispose()
  }
}

export const choiceStep = {
  id: 'same_part',
  prompt: 'Are both packets the same Part?',
  assumption: 'Treating them as the same Part.',
  answer: {
    kind: 'choice',
    options: [
      { id: 'same', label: 'Yes, same Part' },
      { id: 'different', label: 'No, different Parts', detail: 'Each packet gets its own lot.' },
    ],
    other: false,
  },
}

export const numberStep = {
  id: 'left',
  prompt: 'How many are left?',
  assumption: 'An estimated 380.',
  answer: { kind: 'number' },
}

export const placeStep = {
  id: 'place',
  prompt: 'Where does it go?',
  assumption: 'Drawer R4.',
  answer: {
    kind: 'choice',
    options: [
      { id: 'drawer_r4', label: 'Drawer R4' },
      { id: 'reel_rack', label: 'Reel rack' },
    ],
    other: true,
  },
}

export function stepped(
  subjectId: string | null,
  steps: unknown[] = [choiceStep, numberStep, placeStep],
) {
  return {
    schema_version: 'bench-intake-question/2',
    subject_id: subjectId,
    reason: 'The two packets look alike and the count is unclear.',
    fields: ['identity', 'quantity'],
    title: 'Same Part, how many left and where it goes',
    steps,
  }
}

export async function snapshot(fixture: Fixture, batchId: string) {
  const read = await fixture.http(`/batches/${batchId}/processing`)
  assert.strictEqual(read.status, 200, JSON.stringify(read.value))
  return read.value as ProcessingSnapshotDto
}

export async function captureRevision(fixture: Fixture, batchId: string) {
  return ((await fixture.http(`/batches/${batchId}`)).value as { revision: string }).revision
}
