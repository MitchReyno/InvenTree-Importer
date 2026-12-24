import { randomUUID } from 'node:crypto'
import { assert, describe, test } from 'vitest'
import type { SessionAskArgsV2Dto } from '@invimport/contracts'
import { sha256Hex } from '@invimport/test-kit'
import { fakePool, type Route } from '@invimport/test-kit/fake-pool'
import { sessionPrincipal } from '#test/support/session-principals.ts'
import { ToolRefusal } from './refusal.ts'
import { requireReplaceable, requireRoom, sealSessionEnvelope } from './session-messages.service.ts'

describe('session messages', () => {
  async function client(routes: readonly Route[]) {
    const fake = fakePool(routes)
    return { client: await fake.pool.connect(), queries: fake.queries }
  }

  async function refusal(work: Promise<unknown>) {
    const error = await work.then(
      () => undefined,
      (thrown: unknown) => thrown,
    )
    assert.instanceOf(error, ToolRefusal)
    return { code: error.code, message: error.message, issues: error.listIssues() }
  }

  describe('room for a result', () => {
    const principal = sessionPrincipal()

    /** What the job and batch retain; a statement's own table says which limit it counts for. */
    function retained({ proposals = 0, questions = 0, flags = 0, bytes = 0 }) {
      return client([
        { match: 'FROM public.processing_question_figure', reply: () => [{ bytes: `${bytes}` }] },
        { match: 'FROM public.processing_lot_flag', reply: () => [{ count: flags }] },
        { match: 'from "processing_proposal"', reply: () => [[proposals]] },
        { match: 'from "processing_question"', reply: () => [[questions]] },
      ])
    }

    test('a session publishes at most 100 proposals and 100 questions, counted apart', async () => {
      const { client: last } = await retained({ proposals: 99, questions: 100 })
      const { client: full } = await retained({ proposals: 100, questions: 99 })

      await requireRoom(last, principal, 'proposals', 1)
      await requireRoom(full, principal, 'questions', 1)
      assert.deepEqual(await refusal(requireRoom(full, principal, 'proposals', 1)), {
        code: 'capacity_reached',
        message: 'This session has published its limit of 100 proposals.',
        issues: undefined,
      })
      assert.deepEqual(await refusal(requireRoom(last, principal, 'questions', 1)), {
        code: 'capacity_reached',
        message: 'This session has published its limit of 100 questions.',
        issues: undefined,
      })
    })

    test('a lineage raises at most 100 flags, counted apart from its questions', async () => {
      const { client: last } = await retained({ flags: 99, questions: 100 })
      const { client: full } = await retained({ flags: 100 })
      await requireRoom(last, principal, 'flags', 1)
      assert.deepEqual(await refusal(requireRoom(full, principal, 'flags', 1)), {
        code: 'capacity_reached',
        message: 'This session has published its limit of 100 flags.',
        issues: undefined,
      })
    })

    test('proposals count per attempt, questions per job and bytes per batch', async () => {
      const { client: db, queries } = await retained({})
      await requireRoom(db, principal, 'proposals', 1)
      await requireRoom(db, principal, 'questions', 1)
      assert.deepEqual(
        queries.map((query) => query.values),
        [[principal.attemptId], [principal.batchId], [principal.jobId], [principal.batchId]],
      )
    })

    // The batch keeps 393,216 bytes. A result also takes 512 for its projection, a question
    // 1,024 more for its answer's summary, and each figure 384.
    for (const { label, figures, retainedBytes } of [
      { label: 'proposals', figures: 0, retainedBytes: 392_604 },
      { label: 'flags', figures: 0, retainedBytes: 392_604 },
      { label: 'questions', figures: 0, retainedBytes: 391_580 },
      { label: 'questions', figures: 2, retainedBytes: 390_812 },
    ] as const) {
      test(`the batch's last bytes hold ${label} with ${figures} figures exactly`, async () => {
        const { client: db } = await retained({ bytes: retainedBytes })

        await requireRoom(db, principal, label, 100, figures)
        assert.deepEqual(await refusal(requireRoom(db, principal, label, 101, figures)), {
          code: 'capacity_reached',
          message: 'This batch has reached the size limit for retained results.',
          issues: undefined,
        })
      })
    }
  })

  describe('a question an ask replaces', () => {
    type Stored = { state: string; replaced: boolean; attempt_id: string }

    /** The question as `lockJobQuestion` returns it, or none when it is not the job's. */
    async function replacing(
      principal: ReturnType<typeof sessionPrincipal>,
      stored: Partial<Stored> | null,
      subjects?: { asked: string | null; replaced: string | null },
    ) {
      const row = { state: 'open', replaced: false, attempt_id: principal.attemptId, ...stored }
      const { client: db } = await client([
        { match: 'FOR UPDATE OF q', reply: () => (stored ? [row] : []) },
      ])
      return requireReplaceable(db, principal, randomUUID(), subjects)
    }

    const refused = (reason: string) => ({
      code: 'validation_failed' as const,
      message: reason,
      issues: [{ path: '/replaces', rule: 'schema', reason }],
    })

    const stage = sessionPrincipal()
    const earlier = sessionPrincipal({ input: 6 })

    test('an open question of this attempt about the same lot may be replaced', async () => {
      const lot = stage.subjectId
      await replacing(stage, {})
      await replacing(stage, {}, { asked: lot, replaced: lot })
    })

    for (const { name, stored, reason } of [
      {
        name: 'a question of another session',
        stored: null,
        reason: 'Name an earlier question of this session.',
      },
      {
        name: 'an answered question',
        stored: { state: 'answered' },
        reason: 'That question is already answered; ask a new question instead.',
      },
      {
        name: 'a question already replaced',
        stored: { replaced: true },
        reason: 'That question was already replaced.',
      },
    ]) {
      test(`${name} is refused in every session`, async () => {
        assert.deepEqual(await refusal(replacing(stage, stored)), refused(reason))
        assert.deepEqual(await refusal(replacing(earlier, stored)), refused(reason))
      })
    }

    for (const { name, stored } of [
      { name: 'a superseded question', stored: { state: 'superseded' } },
      { name: 'a question of an earlier attempt', stored: { attempt_id: randomUUID() } },
    ]) {
      test(`${name} is refused in a /7 session alone`, async () => {
        assert.deepEqual(
          await refusal(replacing(stage, stored)),
          refused('That question is no longer open; ask without replaces.'),
        )
        await replacing(earlier, stored)
      })
    }

    test('a question about another lot is refused in a /7 session alone', async () => {
      const subjects = { asked: randomUUID(), replaced: randomUUID() }
      assert.deepEqual(
        await refusal(replacing(stage, {}, subjects)),
        refused('That question is about another lot; replace only a question about this one.'),
      )
      await replacing(earlier, {}, subjects)
    })
  })

  describe('a sealed envelope', () => {
    const principal = sessionPrincipal()
    const LIMIT = 32_768

    /** The attempt's last sequence, above JavaScript's safe integers. */
    const lastSequence: Route = {
      match: 'from "processing_attempt"',
      reply: () => [['9007199254740993']],
    }

    function question(
      reason: string,
      steps = [{ prompt: 'Which Part?', assumption: 'One Part.' }],
    ): SessionAskArgsV2Dto {
      return {
        schema_version: 'bench-intake-question/2',
        subject_id: principal.subjectId,
        reason,
        fields: ['identity'],
        title: 'Two packets',
        steps: steps.map((step, index) => ({
          id: `step-${index}`,
          ...step,
          answer: { kind: 'text' },
        })),
      }
    }

    test('it takes the next sequence and binds the attempt, command and input', async () => {
      const { client: db } = await client([lastSequence])
      const payload = question('The labels differ.')

      const envelope = await sealSessionEnvelope(db, principal, 'question', payload)

      assert.strictEqual(envelope.sequence, 9_007_199_254_740_994n)
      assert.deepEqual(JSON.parse(envelope.bytes.toString('utf8')), {
        schema_version: 'bench-intake-session/1',
        job_id: principal.jobId,
        attempt_id: principal.attemptId,
        command_id: principal.commandId,
        input_sha256: principal.inputDigest.toString('hex'),
        sequence: '9007199254740994',
        kind: 'question',
        payload,
      })
      assert.strictEqual(envelope.digest.toString('hex'), sha256Hex(envelope.bytes))
    })

    test('it may fill the stored envelope exactly, and one byte more is refused', async () => {
      const { client: db } = await client([lastSequence])
      // Each 語 is three bytes, so every field stays inside its character limit.
      const step = { prompt: '語'.repeat(500), assumption: '語'.repeat(2048) }
      const steps = [step, step, step, step]
      const smallest = await sealSessionEnvelope(db, principal, 'question', question('x', steps))
      const spare = LIMIT - smallest.bytes.length
      assert.isAbove(spare, 0)

      const exact = question('x'.repeat(1 + spare), steps)
      const sealedExactly = await sealSessionEnvelope(db, principal, 'question', exact)
      assert.strictEqual(sealedExactly.bytes.length, 32_768)

      const over = question('x'.repeat(2 + spare), steps)
      assert.deepEqual(await refusal(sealSessionEnvelope(db, principal, 'question', over)), {
        code: 'validation_failed',
        message:
          'This question is 32769 bytes once sealed, over the 32768-byte limit. Shorten its text or cite fewer sources.',
        issues: undefined,
      })
    })
  })
})
