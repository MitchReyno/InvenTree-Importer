import { assert, describe, test, type TestContext } from 'vitest'
import { snapshotOf } from '#test/support/batch-routes.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { ledLot } from '#test/support/lead-facts.ts'
import { problem, sessionIssues, shownFlags } from '#test/support/lot-flags.ts'
import { formedBatch, settleClear } from '#test/support/lot-pipeline.ts'
import {
  acknowledgeInbox,
  result,
  revisions,
  stageJob,
  tools,
} from '#test/support/stage-outputs.ts'
import { inputOf, running } from '#test/support/stage-sessions.ts'
import { publishIdentity } from '#test/support/value-notices.ts'

useSystemClock()

describe('a session’s questions through an identity change', () => {
  const ask = (subjectId: string | null, title: string, more: object = {}) => ({
    schema_version: 'bench-intake-question/2',
    subject_id: subjectId,
    reason: 'The reel looks opened.',
    fields: ['research'],
    title,
    steps: [{ id: 'state', prompt: title, assumption: 'Unused.', answer: { kind: 'text' } }],
    ...more,
  })

  /** Research has asked one blocking question and one more, and flagged a problem, on its lot. */
  async function asked(t: TestContext) {
    const batch = await formedBatch(t)
    const { fixture, batchId } = batch
    const led = await ledLot(batch)
    const lotId = led.lot.id
    const research = await stageJob(batch, 'led 0603 red', 'research')
    const images = await stageJob(batch, 'led 0603 red', 'images')
    const token = await running(fixture, research.attemptId)
    const imager = await running(fixture, images.attemptId)
    // A turn it had, so the change is told to a session that has worked.
    await fixture.db.pool.query('UPDATE agent_session SET turn_count=1 WHERE attempt_id=$1', [
      research.attemptId,
    ])
    const call = async (as: string, args: object) => {
      const output = await result(tools(batch).ask(as, args))
      assert.ok(output.ok, JSON.stringify(output))
      return output.id!
    }
    const blocking = await call(token, ask(lotId, 'Is it unused?', { blocks_approval: true }))
    const other = await call(
      token,
      ask(lotId, 'Is it a full reel?', { conflict: 'The label says 500.' }),
    )
    const flag = await result(tools(batch).flag(token, problem(lotId, 'The bag is torn.')))
    const close = (questionId: string, more: object = {}, as = token) =>
      result(
        tools(batch).close_question(as, { question_id: questionId, reason: 'invalid', ...more }),
      )

    const shown = async (questionId: string) => {
      const read = await fixture.http(`/batches/${batchId}/processing`)
      const { jobs } = read.value as {
        jobs: {
          questions: {
            id: string
            state: string
            identity_revision?: string
            closure?: object
          }[]
        }[]
      }
      return jobs.flatMap((job) => job.questions).find((item) => item.id === questionId)!
    }

    const answer = async (questionId: string, revision = '1') => {
      const { digest } = await inputOf(fixture, research.attemptId)
      return fixture.http(`/batches/${batchId}/questions/${questionId}/answers`, {
        schema_version: 'bench-intake-answer/2',
        expected_question_revision: revision,
        expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
        attempt_id: research.attemptId,
        input_sha256: digest,
        steps: [{ step_id: 'state', value: { kind: 'text', text: 'Yes, sealed.' } }],
      })
    }

    /** The lead names another MPN, and Match settles it. */
    const change = async () => {
      await publishIdentity(batch, led, { mpn: 'LTST-C191KGKT', manufacturer: 'Lite-On' })
      await settleClear(fixture)
    }
    return {
      batch,
      lotId,
      research,
      token,
      imager,
      blocking,
      other,
      flag: flag.id!,
      ask: (as: string, title: string, more: object = {}) =>
        result(tools(batch).ask(as, ask(lotId, title, { conflict: title, ...more }))),
      raise: (as: string, text: string) => result(tools(batch).flag(as, problem(lotId, text))),
      close,
      shown,
      answer,
      change,
    }
  }

  test('a new identity closes no question, and the session is told which it has open', async (t) => {
    const { batch, lotId, research, blocking, other, flag, change, shown } = await asked(t)
    const before = (await shown(blocking)).identity_revision!

    await change()

    for (const id of [blocking, other]) {
      assert.deepInclude(await shown(id), { state: 'open', identity_revision: before })
    }
    assert.lengthOf(await shownFlags(batch), 1)
    assert.include(await sessionIssues(batch, lotId), 'question_unanswered')
    const told = (await revisions(batch.fixture, research.jobId)).at(-1)!
    assert.sameDeepMembers(
      told.changes!.filter((item) => ['open_question', 'open_flag'].includes(item.kind)),
      [
        {
          kind: 'open_question',
          lot_id: lotId,
          question_id: blocking,
          identity_revision: before,
        },
        { kind: 'open_question', lot_id: lotId, question_id: other, identity_revision: before },
        { kind: 'open_flag', lot_id: lotId, flag_id: flag },
      ],
    )
    assert.include(told.reason, 'close_question')
  })

  test('a session closes its question once, saying why, and it stops blocking', async (t) => {
    const { batch, lotId, blocking, other, close, shown, token } = await asked(t)
    assert.include(await sessionIssues(batch, lotId), 'question_unanswered')

    const closed = await close(blocking, { note: 'The MPN settles it.' })

    assert.ok(closed.ok, JSON.stringify(closed))
    assert.include(closed.closure, { reason: 'invalid', note: 'The MPN settles it.' })
    assert.notInclude(await sessionIssues(batch, lotId), 'question_unanswered')
    assert.deepInclude(await shown(blocking), { state: 'superseded', closure: closed.closure })
    assert.strictEqual((await shown(other)).state, 'open')
    const again = await close(blocking, { reason: 'redundant' })
    assert.deepEqual(again.closure, closed.closure)
    // Asked again, it is a new question.
    const repeat = await result(
      tools(batch).ask(token, ask(lotId, 'Is it unused?', { replaces: other })),
    )
    assert.ok(repeat.ok, JSON.stringify(repeat))
    assert.notInclude([blocking, other], repeat.id)
  })

  test('only an open question the session itself asked is closed', async (t) => {
    const { batch, blocking, other, close, imager, answer, token, lotId } = await asked(t)
    const refused = async (output: Awaited<ReturnType<typeof close>>, message: string) => {
      assert.strictEqual(output.error, 'validation_failed', JSON.stringify(output))
      assert.include(output.message, message)
    }
    await refused(await close(blocking, {}, imager), 'a question this session asked')
    assert.strictEqual((await answer(blocking)).status, 200)
    await refused(await close(blocking), 'The operator answered this question')
    const replaced = await result(
      tools(batch).ask(token, ask(lotId, 'Is the reel whole?', { replaces: other })),
    )
    assert.ok(replaced.ok)
    await refused(await close(other), 'replaced by a later one')
    assert.ok((await close(replaced.id!)).ok)
  })

  test('a question of an earlier session of the lot can’t be closed', async (t) => {
    const { batch, blocking, close, research } = await asked(t)
    const later = await batch.fixture.db.pool.query<{ id: string }>(
      'SELECT id FROM processing_attempt WHERE id<>$1 LIMIT 1',
      [research.attemptId],
    )
    const client = await batch.fixture.db.pool.connect()
    try {
      await client.query('SET session_replication_role=replica')
      await client.query('UPDATE processing_question SET attempt_id=$2 WHERE id=$1', [
        blocking,
        later.rows[0].id,
      ])
      await client.query('SET session_replication_role=DEFAULT')
    } finally {
      client.release()
    }
    const refused = await close(blocking)
    assert.strictEqual(refused.error, 'validation_failed', JSON.stringify(refused))
    assert.include(refused.message, 'no longer open')
  })

  test('nothing is asked or flagged about the lot until its new identity is acknowledged, but a question can close', async (t) => {
    const {
      batch,
      research,
      token,
      ask: again,
      raise,
      close,
      blocking,
      change,
      shown,
    } = await asked(t)
    const before = BigInt((await shown(blocking)).identity_revision!)
    await change()

    for (const refused of [
      await again(token, 'Is it lead-free?'),
      await raise(token, 'Two lots here.'),
    ]) {
      assert.strictEqual(refused.error, 'stale', JSON.stringify(refused))
      assert.include(refused.message, 'read_inbox')
    }
    assert.ok((await close(blocking)).ok)
    const lead = await running(batch.fixture, batch.leadAttempt)
    const byLead = await again(lead, 'Is it one lot?', { fields: ['identity'] })
    assert.ok(byLead.ok, JSON.stringify(byLead))
    assert.strictEqual((await shown(byLead.id!)).identity_revision, `${before + 1n}`)

    const informed = await acknowledgeInbox(batch, research.attemptId)

    const accepted = await again(informed, 'Is it lead-free?')
    assert.ok(accepted.ok, JSON.stringify(accepted))
    assert.strictEqual((await shown(accepted.id!)).identity_revision, `${before + 1n}`)
    assert.ok((await raise(informed, 'Two lots here.')).ok)
  })

  test('an answer after the change names both revisions, and one after a close is refused', async (t) => {
    const { batch, research, blocking, other, answer, close, change, shown } = await asked(t)
    const before = (await shown(blocking)).identity_revision!
    await change()

    assert.strictEqual((await answer(blocking)).status, 200)

    const items = await batch.fixture.db.pool.query<{ payload: { identity?: object } }>(
      "SELECT payload FROM agent_session_inbox WHERE session_lineage_id=$1 AND kind='answer'",
      [research.jobId],
    )
    assert.deepEqual(items.rows[0].payload.identity, {
      asked_under: before,
      now: `${BigInt(before) + 1n}`,
    })
    assert.ok((await close(other)).ok)
    const refused = await answer(other)
    assert.strictEqual(refused.status, 412)
    assert.include(JSON.stringify(refused.value), 'stale_question')
  })
})
