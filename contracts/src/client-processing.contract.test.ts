import { assert, describe, expect, test } from 'vitest'
import { processingClient } from './client-processing.ts'
import { TEST_IDS, testId } from './testing/ids.ts'
import { errorReply } from './testing/server.ts'

const { attempt, batch, job, lot } = TEST_IDS
const QUESTION = testId('6', 1)
const FAILURE = testId('f', 1)
const KEY = 'key-1'
type Client = ReturnType<typeof processingClient>

/** What one call sends to a server that is too busy to answer it. */
async function sent(call: (client: Client) => Promise<unknown>) {
  const requests: { route: string; body: unknown; key: string | null }[] = []
  const client = processingClient('http://127.0.0.1:1', 'token', async (url, init) => {
    const { pathname, search } = new URL(String(url))
    requests.push({
      route: `${init?.method} ${pathname.replace('/api/v1', '')}${search}`,
      body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
      key: new Headers(init?.headers).get('idempotency-key'),
    })
    return Response.json(errorReply('busy', 'Busy', 'wait'), { status: 503 })
  })
  await expect(call(client)).rejects.toThrow('busy')
  assert.lengthOf(requests, 1)
  return requests[0]
}

describe('client-processing', () => {
  test('each read asks its own route', async () => {
    const reads: [string, (client: Client) => Promise<unknown>][] = [
      [`/batches/${batch}/processing`, (client) => client.read(batch)],
      [`/batches/${batch}/field-questions`, (client) => client.fieldQuestions(batch)],
      [`/batches/${batch}/match`, (client) => client.match(batch)],
      [`/batches/${batch}/processing/images`, (client) => client.images(batch)],
      [
        `/batches/${batch}/processing/${job}/attempts/${attempt}/brief`,
        (client) => client.brief(batch, job, attempt),
      ],
      [`/agent-sessions/${attempt}/raw-output`, (client) => client.rawOutput(attempt)],
      [`/agent-sessions/${attempt}/raw-output/2`, (client) => client.rawOutputTurn(attempt, '2')],
      ['/processing-activity', (client) => client.activity()],
    ]

    for (const [route, call] of reads) {
      assert.deepEqual(await sent(call), { route: `GET ${route}`, body: undefined, key: null })
    }
  })

  test('a read is narrowed only by what its caller gives', async () => {
    const route = async (call: (client: Client) => Promise<unknown>) => (await sent(call)).route
    const failure = `GET /agent-sessions/${attempt}/failures/${FAILURE}`
    const activity = `GET /batches/${batch}/processing/activity`
    const history = `GET /batches/${batch}/processing/${job}/history`

    assert.strictEqual(await route((client) => client.failure(attempt, FAILURE)), failure)
    assert.strictEqual(
      await route((client) => client.failure(attempt, FAILURE, job)),
      `${failure}?job_id=${job}`,
    )
    assert.strictEqual(await route((client) => client.batchActivity(batch)), activity)
    assert.strictEqual(
      await route((client) => client.batchActivity(batch, 5)),
      `${activity}?limit=5`,
    )
    assert.strictEqual(await route((client) => client.history(batch, job)), history)
    assert.strictEqual(
      await route((client) => client.history(batch, job, '7', attempt)),
      `${history}?before=7&attempt_id=${attempt}`,
    )
  })

  test('each command sends what it is given to its own route, under the caller’s key', async () => {
    const step = { step_id: 'decision', value: { kind: 'choice' as const, option_id: 'add' } }
    const start = {
      schema_version: 'bench-intake-processing/1' as const,
      expected_capture_revision: '3',
      subject_ids: [lot],
      stages: ['research' as const],
    }
    const cancel = { expected_revision: '2', attempt_id: attempt }
    const answer = {
      schema_version: 'bench-intake-answer/2' as const,
      expected_question_revision: '1',
      expected_capture_revision: '3',
      attempt_id: attempt,
      input_sha256: 'a'.repeat(64),
      steps: [step],
    }
    const matched = { expected_question_revision: '2', steps: [step] }
    const each = { question_id: QUESTION, expected_question_revision: '2', option_id: 'add' }
    const all = { answers: [each, { ...each, question_id: testId('6', 2) }] }
    const check = { lot_ids: [lot] }
    const replacement = {
      expected_capture_revision: '3',
      expected_revision: '2',
      attempt_id: attempt,
    }
    const message = { idempotency_key: testId('9', 1), text: 'Try the label' }
    const commands: [string, unknown, (client: Client) => Promise<unknown>][] = [
      ['processing', start, (client) => client.start(batch, start, KEY)],
      [
        `processing/${job}/cancellation`,
        cancel,
        (client) => client.cancel(batch, job, cancel, KEY),
      ],
      [
        `questions/${QUESTION}/answers`,
        answer,
        (client) => client.answer(batch, QUESTION, answer, KEY),
      ],
      [
        `match/questions/${QUESTION}/answers`,
        matched,
        (client) => client.answerMatch(batch, QUESTION, matched, KEY),
      ],
      ['match/answers', all, (client) => client.answerMatches(batch, all, KEY)],
      ['match/checks', check, (client) => client.checkMatches(batch, check, KEY)],
      [`match/lots/${lot}/question`, {}, (client) => client.reopenMatch(batch, lot, KEY)],
      [
        `processing/${job}/replacement`,
        replacement,
        (client) => client.replaceSession(batch, job, replacement, KEY),
      ],
      [`processing/${job}/inbox`, message, (client) => client.chat(batch, job, message, KEY)],
    ]

    for (const [path, body, call] of commands) {
      assert.deepEqual(await sent(call), {
        route: `POST /batches/${batch}/${path}`,
        body,
        key: KEY,
      })
    }
  })

  test('a raw output read ends when its caller leaves it', async () => {
    const signals: (AbortSignal | null | undefined)[] = []
    const client = processingClient('http://127.0.0.1:1', 'token', async (_url, init) => {
      signals.push(init?.signal)
      return Response.json(errorReply('busy', 'Busy', 'wait'), { status: 503 })
    })
    const caller = new AbortController()

    await expect(client.rawOutput(attempt, caller.signal)).rejects.toThrow('busy')
    await expect(client.rawOutputTurn(attempt, '2', caller.signal)).rejects.toThrow('busy')
    assert.deepEqual(
      signals.map((signal) => signal?.aborted),
      [false, false],
    )
    caller.abort()
    assert.deepEqual(
      signals.map((signal) => signal?.aborted),
      [true, true],
    )
  })
})
