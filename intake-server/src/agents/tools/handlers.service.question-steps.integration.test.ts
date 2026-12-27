import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import type { ProcessingSnapshotDto } from '@invimport/contracts'
import { strictJson } from '@invimport/contracts/json'
import { processingFixture } from '#test/support/processing.ts'
import { leadSession, storedSessionQuestion } from '#test/support/sessions.ts'
import { transaction } from '#/db/database.ts'
import { issueSessionCapability } from '#/agents/tools/capability.service.ts'
import { startSessionToolServer } from '#/agents/tools/server.ts'
import { MAX_PROCESSING_SNAPSHOT_BYTES } from '#/processing/limits.ts'
import { openingText, STATUS_GUIDANCE } from '#/agents/session/session-runner.service.ts'
import { ASK_GUIDANCE } from '#/agents/tools/ask-guidance.ts'
import {
  type Fixture,
  connect,
  call,
  withSessions,
  choiceStep,
  numberStep,
  placeStep,
  stepped,
  snapshot,
} from '#test/support/session-questions.ts'

useSystemClock()

describe('asking a stepped question', () => {
  async function questionCount(fixture: Fixture, jobId: string) {
    const rows = await fixture.db.pool.query<{ questions: string; messages: string }>(
      `SELECT (SELECT count(*) FROM processing_question WHERE job_id=$1) AS questions,
      (SELECT count(*) FROM processing_message m JOIN processing_attempt a ON a.id=m.attempt_id
        WHERE a.job_id=$1) AS messages`,
      [jobId],
    )
    return rows.rows[0]
  }

  test('ask stores a valid stepped question, and the snapshot reads it once in its version', async () => {
    await withSessions(async ({ fixture, capture, url, a }) => {
      const asked = await call(url, a.token, 'ask', stepped(capture.packetA.id))
      assert.strictEqual(asked.ok, true, JSON.stringify(asked))
      const job = (await snapshot(fixture, capture.batch.id)).jobs.find(
        (item) => item.id === a.job,
      )!
      assert.strictEqual(job.state, 'running')
      const question = job.questions[0]
      assert.ok('steps' in question)
      assert.strictEqual(question.schema_version, 'bench-intake-question/2')
      assert.strictEqual(question.subject_id, capture.packetA.id)
      assert.strictEqual(question.title, 'Same Part, how many left and where it goes')
      assert.deepEqual(
        question.steps.map((step) => [step.id, step.answer.kind, step.assumption]),
        [
          ['same_part', 'choice', 'Treating them as the same Part.'],
          ['left', 'number', 'An estimated 380.'],
          ['place', 'choice', 'Drawer R4.'],
        ],
      )
      assert.strictEqual('spec' in question, false)
      const message = await fixture.db.pool.query<{ envelope_bytes: Buffer }>(
        'SELECT envelope_bytes FROM processing_message WHERE attempt_id=$1',
        [a.attempt],
      )
      const envelope = strictJson(message.rows[0].envelope_bytes.toString('utf8')) as {
        kind: string
        payload: { schema_version: string }
      }
      assert.deepEqual(
        [envelope.kind, envelope.payload.schema_version],
        ['question', 'bench-intake-question/2'],
      )
    })
  })

  test('ask refuses duplicate IDs, misplaced number steps and oversized questions, naming the step', async () => {
    await withSessions(async ({ fixture, capture, url, a }) => {
      const lot = capture.packetA.id
      const refusals: [string, unknown, string | RegExp, string][] = [
        [
          'duplicate step IDs',
          stepped(lot, [choiceStep, { ...placeStep, id: 'same_part' }]),
          /Step 2 \(same_part\)/,
          '/steps/1/id',
        ],
        [
          'duplicate option IDs',
          stepped(lot, [
            {
              ...placeStep,
              answer: {
                ...placeStep.answer,
                options: [placeStep.answer.options[0], { id: 'drawer_r4', label: 'Another' }],
              },
            },
          ]),
          /Step 1 \(place\).*drawer_r4/,
          '/steps/0/answer/options/1/id',
        ],
        [
          'two number steps',
          stepped(lot, [numberStep, choiceStep, { ...numberStep, id: 'more' }]),
          /Step 3 \(more\)/,
          '/steps/2/answer/kind',
        ],
        [
          'a number step without quantity in its fields',
          { ...stepped(lot, [numberStep]), fields: ['identity'] },
          /Step 1 \(left\)/,
          '/fields',
        ],
      ]
      for (const [label, ask, message, path] of refusals) {
        const result = await call(url, a.token, 'ask', ask as Record<string, unknown>)
        assert.strictEqual(result.error, 'validation_failed', label)
        assert.match(result.message ?? '', message as RegExp, label)
        assert.ok(
          result.issues?.some((issue) => issue.path === path),
          `${label}: ${JSON.stringify(result.issues)}`,
        )
      }
      // Schema refusals name the steps or the step's options.
      const five = await call(
        url,
        a.token,
        'ask',
        stepped(
          lot,
          [1, 2, 3, 4, 5].map((n) => ({ ...placeStep, id: `s${n}` })),
        ),
      )
      assert.strictEqual(five.error, 'validation_failed')
      assert.ok(five.issues?.some((issue) => issue.path === '/steps'))
      const oneOption = await call(
        url,
        a.token,
        'ask',
        stepped(lot, [
          { ...placeStep, answer: { ...placeStep.answer, options: [placeStep.answer.options[0]] } },
        ]),
      )
      assert.strictEqual(oneOption.error, 'validation_failed')
      assert.ok(oneOption.issues?.some((issue) => issue.path === '/steps/0/answer/options'))
      // A missing assumption, missing affected fields or an over-long option label is correctable.
      const { assumption: _assumption, ...noAssumption } = placeStep
      const { fields: _fields, ...noFields } = stepped(lot, [placeStep])
      const longLabel = {
        ...placeStep,
        answer: {
          ...placeStep.answer,
          options: [placeStep.answer.options[0], { id: 'long', label: 'L'.repeat(81) }],
        },
      }
      const schemaRefusals: [string, Record<string, unknown>, string][] = [
        ['no assumption', stepped(lot, [noAssumption]), '/steps/0/assumption'],
        ['no affected fields', noFields, '/fields'],
        ['an 81-character label', stepped(lot, [longLabel]), '/steps/0/answer/options/1/label'],
      ]
      for (const [label, ask, path] of schemaRefusals) {
        const result = await call(url, a.token, 'ask', ask)
        assert.strictEqual(result.error, 'validation_failed', label)
        assert.ok(
          result.issues?.some((issue) => issue.path === path),
          `${label}: ${JSON.stringify(result.issues)}`,
        )
      }
      // A blank assumption is no assumption.
      const blank = await call(
        url,
        a.token,
        'ask',
        stepped(lot, [{ ...placeStep, assumption: ' ' }]),
      )
      assert.strictEqual(blank.error, 'validation_failed')
      assert.ok(blank.issues?.some((issue) => issue.path === '/steps/0/assumption'))
      // Within every field limit, but escaped control characters outgrow the stored envelope.
      const escaped = `A${'\u0001'.repeat(2047)}`
      const oversized = await call(
        url,
        a.token,
        'ask',
        stepped(
          lot,
          [1, 2, 3, 4].map((n) => ({ ...placeStep, id: `s${n}`, assumption: escaped })),
        ),
      )
      assert.strictEqual(oversized.error, 'validation_failed')
      assert.match(oversized.message ?? '', /32768-byte limit/)
      assert.deepEqual(await questionCount(fixture, a.job), { questions: '0', messages: '0' })
    })
  })

  test('the lead session cannot ask for a number about the whole batch', async () => {
    const fixture = await processingFixture()
    const server = await startSessionToolServer({
      pool: fixture.runner.pool,
      config: fixture.config,
      statusIntervalMs: 60_000,
    })
    try {
      const capture = await fixture.seedCapture()
      const lead = await leadSession(fixture, capture)
      const token = await transaction(fixture.runner.pool, (client) =>
        issueSessionCapability(client, lead.attempt),
      )
      const result = await call(server.url, token, 'ask', stepped(null, [choiceStep, numberStep]))
      assert.strictEqual(result.error, 'validation_failed')
      assert.match(result.message ?? '', /Step 2 \(left\).*not about one live lot/)
      assert.ok(result.issues?.some((issue) => issue.path === '/steps/1/answer/kind'))
      assert.strictEqual(
        (await call(server.url, token, 'ask', stepped(null, [choiceStep]))).ok,
        true,
        'a choice about the whole batch is fine',
      )
    } finally {
      await server.close()
      await fixture.dispose()
    }
  })

  test('a batch near the snapshot limit still reads, each question carried once', async () => {
    await withSessions(async ({ fixture, capture, url, a, b }) => {
      for (const n of [1, 2, 3]) {
        await storedSessionQuestion(fixture, b, {
          kind: 'clarification',
          subject_id: capture.packetB.id,
          prompt: `Retained question ${n}?`,
          reason: 'Stored on the other session.',
          fields: ['identity'],
          assumption: 'Continuing as before.',
        })
      }
      const long = 'x'.repeat(2000)
      let accepted = 0
      for (let n = 0; n < 100; n += 1) {
        const result = await call(
          url,
          a.token,
          'ask',
          stepped(
            capture.packetA.id,
            [1, 2, 3, 4].map((step) => ({ ...placeStep, id: `s${step}`, assumption: long })),
          ),
        )
        if (!result.ok) {
          assert.strictEqual(result.error, 'capacity_reached')
          break
        }
        accepted += 1
      }
      assert.ok(accepted > 5, `accepted ${accepted}`)
      const read = await fixture.http(`/batches/${capture.batch.id}/processing`)
      assert.strictEqual(read.status, 200)
      assert.ok(JSON.stringify(read.value).length < MAX_PROCESSING_SNAPSHOT_BYTES)
      const questions = (read.value as ProcessingSnapshotDto).jobs.flatMap((job) => job.questions)
      assert.strictEqual(questions.length, accepted + 3)
      assert.strictEqual(new Set(questions.map((question) => question.id)).size, questions.length)
    })
  })

  test('the ask schema has steps, and the tool and opening carry the one-question guidance', async () => {
    await withSessions(async ({ url, a }) => {
      const client = await connect(url, a.token)
      try {
        const tool = (await client.listTools()).tools.find((item) => item.name === 'ask')!
        assert.match(tool.description ?? '', /^Ask the operator one question\./)
        assert.match(tool.description ?? '', /split unrelated questions/)
        assert.match(tool.description ?? '', /Offer 2–6 options/)
        const properties = (tool.inputSchema as { properties: Record<string, unknown> }).properties
        assert.ok('steps' in properties && 'schema_version' in properties)
        assert.strictEqual('prompt' in properties, false)
      } finally {
        await client.close()
      }
      // Claude and Codex sessions both open with the same instructions.
      const opening = JSON.parse(openingText(a.manifest, 0, false)) as { instructions: string }
      assert.ok(opening.instructions.includes(ASK_GUIDANCE))
      // Status lines read as plain words about the item, never internal IDs.
      assert.ok(opening.instructions.includes(STATUS_GUIDANCE))
      assert.match(STATUS_GUIDANCE, /plain words/)
      assert.match(STATUS_GUIDANCE, /without internal IDs/)
    })
  })

  test('ask refuses unstorable text and a subject outside the session, naming the field', async () => {
    await withSessions(async ({ fixture, capture, url, a }) => {
      const nul = await call(
        url,
        a.token,
        'ask',
        stepped(capture.packetA.id, [choiceStep, { ...numberStep, assumption: 'About\u0000380' }]),
      )
      assert.strictEqual(nul.error, 'validation_failed')
      assert.ok(nul.issues?.some((issue) => issue.path === '/steps/1/assumption'))
      const surrogate = await call(url, a.token, 'ask', {
        ...stepped(capture.packetA.id, [choiceStep]),
        reason: 'Half a pair \ud800 here.',
      })
      assert.ok(surrogate.issues?.some((issue) => issue.path === '/reason'))
      // A number about another lot: refused at the subject, naming the number step.
      const elsewhere = await call(url, a.token, 'ask', stepped(randomUUID(), [numberStep]))
      assert.strictEqual(elsewhere.error, 'validation_failed')
      assert.match(elsewhere.message ?? '', /Step 1 \(left\) asks for a number/)
      assert.ok(elsewhere.issues?.some((issue) => issue.path === '/subject_id'))
      assert.deepEqual(await questionCount(fixture, a.job), { questions: '0', messages: '0' })
    })
  })

  test('Unclear quantity: the lead asks one number step, its estimate is provisional and Research goes on', async () => {
    await withSessions(async ({ fixture, capture, url, a, issue }) => {
      const lead = await leadSession(fixture, capture)
      const leadToken = await issue(lead.attempt)
      const note = a.manifest.notes.find((item) => item.subject_id === capture.packetA.id)!
      const noteSource = {
        kind: 'note',
        note_id: note.id,
        text_sha256: createHash('sha256').update(note.text, 'utf8').digest('hex'),
      }
      const propose = (token: string, summary: string, extra: Record<string, unknown>) =>
        call(url, token, 'propose', {
          proposal: {
            schema_version: 'bench-intake-proposal/5',
            subject_id: capture.packetA.id,
            summary,
            sources: [noteSource],
            ...extra,
          },
        })
      const estimate = await propose(leadToken, 'Estimated 10 parts.', {
        quantity: { value: '10', status: 'estimated' },
        relies_on: { fields: ['quantity'], sources: [noteSource] },
      })
      assert.strictEqual(estimate.ok, true, JSON.stringify(estimate))
      const identity = await propose(leadToken, 'Identity from the label.', {
        relies_on: { fields: ['identity'], sources: [noteSource] },
      })
      assert.strictEqual(identity.ok, true, JSON.stringify(identity))

      const asked = await call(url, leadToken, 'ask', {
        schema_version: 'bench-intake-question/2',
        subject_id: capture.packetA.id,
        reason: 'The reel label is torn across the count.',
        fields: ['quantity'],
        steps: [
          {
            id: 'count',
            prompt: 'Does the reel hold 10 or 12 parts?',
            assumption: 'An estimated 10.',
            answer: { kind: 'number' },
          },
        ],
      })
      assert.strictEqual(asked.ok, true, JSON.stringify(asked))

      // The estimate is provisional on the open question; the identity stays current.
      const leadJob = (await snapshot(fixture, capture.batch.id)).jobs.find(
        (job) => job.id === lead.job,
      )!
      const currentness = (summary: string) =>
        leadJob.proposals.find((proposal) => proposal.value.summary === summary)?.currentness?.state
      assert.strictEqual(currentness('Estimated 10 parts.'), 'provisional')
      assert.strictEqual(currentness('Identity from the label.'), 'current')
      // Research is not held by the lead's question.
      const research = await propose(a.token, 'Research goes on.', {
        relies_on: { fields: ['identity'], sources: [noteSource] },
      })
      assert.strictEqual(research.ok, true, JSON.stringify(research))
      // The attention read's number row for this question is checked in attention.integration.test.ts.
    })
  })
})
