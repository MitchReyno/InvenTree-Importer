import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { groupedLots, sessionPrincipal } from '#test/support/session-principals.ts'
import type { SessionPrincipal } from './capability.service.ts'
import { closeQuestion, questionLot } from './close-question-tool.service.ts'
import { ToolRefusal } from './refusal.ts'

const QUESTION = testId('8', 1)
const CLOSED_AT = new Date('2026-01-01T00:00:00.000Z')

describe('closing a question', () => {
  const principal = sessionPrincipal()
  const call = { question_id: QUESTION, reason: 'redundant' as const, note: 'The reel says so.' }

  function database({ question, closed = false }: { question?: object; closed?: boolean } = {}) {
    const closure = (reason: unknown, note: unknown) => ({
      question_id: QUESTION,
      reason,
      note,
      created_at: CLOSED_AT,
    })
    return fakePool([
      {
        match: 'FOR UPDATE OF q',
        reply: () =>
          question
            ? [
                {
                  state: 'open',
                  replaced: false,
                  attempt_id: principal.attemptId,
                  subject_id: null,
                  ...question,
                },
              ]
            : [],
      },
      {
        match: /^SELECT[^]*processing_question_closure/,
        reply: () => (closed ? [closure('invalid', null)] : []),
      },
      {
        match: 'INSERT INTO public.processing_question_closure',
        reply: ([, reason, note]) => [closure(reason, note)],
      },
      { match: 'update "processing_question"', reply: () => [] },
    ])
  }

  async function close(state: Parameters<typeof database>[0]) {
    const { pool, queries, unknown } = database(state)
    const outcome = await closeQuestion(await pool.connect(), principal, call).catch(
      (error: unknown) => {
        assert.instanceOf(error, ToolRefusal)
        return error.message
      },
    )
    assert.deepEqual(unknown, [])
    return { outcome, written: queries.filter(({ text }) => /^(INSERT|update)/.test(text)).length }
  }

  test('its own open question is closed with the reason and note it gives', async () => {
    assert.deepEqual(await close({ question: {} }), {
      outcome: {
        closure: { reason: 'redundant', note: call.note, closed_at: CLOSED_AT.toISOString() },
        closed: true,
      },
      written: 2,
    })
  })

  test('a question it closed before is answered with that closure and changes nothing', async () => {
    const { outcome, written } = await close({ question: { state: 'superseded' }, closed: true })
    assert.deepInclude(outcome as object, { closed: false })
    assert.deepInclude((outcome as { closure: object }).closure, { reason: 'invalid' })
    assert.strictEqual(written, 0)
  })

  for (const { name, question, says } of [
    { name: 'no question of the session’s', question: undefined, says: /only a question this/ },
    { name: 'an answered one', question: { state: 'answered' }, says: /answered/ },
    {
      name: 'a replaced one',
      question: { state: 'superseded', replaced: true },
      says: /replaced/,
    },
    {
      name: 'an earlier session’s',
      question: { attempt_id: testId('8', 2) },
      says: /no longer open/,
    },
  ]) {
    test(`${name} is refused, saying why`, async () => {
      const { outcome, written } = await close({ question })
      assert.match(String(outcome), says)
      assert.strictEqual(written, 0)
    })
  }

  test('a group acts as the lot whose job asked it', async () => {
    const { group, peer } = groupedLots()
    const lotFor = async (as: SessionPrincipal, jobId?: string) =>
      questionLot(
        await fakePool([
          { match: 'SELECT job_id', reply: () => (jobId ? [{ job_id: jobId }] : []) },
        ]).pool.connect(),
        as,
        QUESTION,
      )
    assert.strictEqual(await lotFor(group, peer.jobId), peer.subjectId)
    assert.isUndefined(await lotFor(principal))
    for (const jobId of [undefined, testId('8', 3)]) {
      const refused = await lotFor(group, jobId).catch((error: unknown) => error)
      assert.instanceOf(refused, ToolRefusal)
    }
  })
})
