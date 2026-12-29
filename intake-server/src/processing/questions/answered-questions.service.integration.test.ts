import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { readFile } from 'node:fs/promises'
import { MAX_ANSWER_SUMMARY_BYTES, type ProcessingSnapshotDto } from '@invimport/contracts'
import { storedSessionQuestion } from '#test/support/sessions.ts'
import { transaction } from '#/db/database.ts'
import { acknowledgeSessionInbox, submitSessionInbox } from '#/agents/tools/inbox.service.ts'
import { MAX_PROCESSING_SNAPSHOT_BYTES } from '#/processing/limits.ts'
import { answerMemberBytes } from '#/processing/questions/answer-summary.ts'
import {
  choiceStep,
  numberStep,
  textStep,
  ask,
  question,
  answer,
  sessionChanges,
  ackLog,
  full,
} from '#test/support/answered-questions.ts'
import { callOnce, withSessions } from '#test/support/session-questions.ts'

useSystemClock()

describe('reading answered questions', () => {
  test('an answered question reads its summary and effects, waiting, then read at the advance', async () => {
    await withSessions(async ({ fixture, capture, url, a }) => {
      const asked = await callOnce(
        url,
        a.token,
        'ask',
        ask(capture.packetA.id, [choiceStep, numberStep, textStep]),
      )
      assert.strictEqual(asked.ok, true, JSON.stringify(asked))
      const open = await question(fixture, capture.batch.id, asked.id!)
      assert.strictEqual(open.answer, undefined)
      assert.strictEqual(open.session_history, true)

      const where = `"Lade ⟨R4⟩" — 漢字\\\n${'é'.repeat(300)}`
      const receipt = await answer(fixture, capture, a, asked.id!, {
        schema_version: 'bench-intake-answer/2',
        steps: [
          { step_id: 'labels', value: { kind: 'choice', other: 'Labels are 2 years old' } },
          { step_id: 'count', value: { kind: 'number', value: '186', basis: 'counted' } },
          { step_id: 'where', value: { kind: 'text', text: where } },
        ],
      })
      const waiting = full(await question(fixture, capture.batch.id, asked.id!))
      assert.strictEqual(waiting.answer_id, receipt.answer_id)
      assert.deepEqual(
        waiting.values.map((value) => [value.step_id, value.prompt, value.truncated]),
        [
          ['labels', choiceStep.prompt, false],
          ['count', numberStep.prompt, false],
          ['where', textStep.prompt, true],
        ],
      )
      assert.deepEqual(
        waiting.values.slice(0, 2).map((value) => value.text),
        ['Labels are 2 years old', '186 · counted'],
      )
      // Cut at 200 code points, then further so the member's escaped JSON fits its bound.
      assert.ok(where.startsWith(waiting.values[2].text))
      assert.ok([...waiting.values[2].text].length <= 200)
      assert.ok(answerMemberBytes(waiting) <= 1024)
      assert.deepEqual(waiting.effects, [
        { kind: 'quantity', lot_id: capture.packetA.id, value: '186', basis: 'counted' },
        { kind: 'note', subject_id: capture.packetA.id },
      ])
      assert.deepEqual(waiting.delivery, { state: 'waiting', read_at: null })

      const before = await sessionChanges(fixture, capture.batch.id)
      const read = await callOnce(url, a.token, 'read_inbox', { after_seq: '0' })
      const seq = read.items!.find((item) => item.kind === 'answer')!.seq
      await callOnce(url, a.token, 'read_inbox', { after_seq: seq })
      assert.strictEqual(await sessionChanges(fixture, capture.batch.id), before + 1)
      // Reading again at the same cursor logs nothing and publishes nothing.
      await callOnce(url, a.token, 'read_inbox', { after_seq: seq })
      assert.strictEqual(await sessionChanges(fixture, capture.batch.id), before + 1)
      const log = await ackLog(fixture, a.job)
      assert.deepEqual(
        log.map((row) => [row.from_seq, row.to_seq]),
        [['0', seq]],
      )
      const done = full(await question(fixture, capture.batch.id, asked.id!))
      assert.deepEqual(done.delivery, { state: 'read', read_at: log[0].acked_at.toISOString() })
    })
  })

  test('an answer acknowledged before read times were kept still reads with no time later', async () => {
    await withSessions(async ({ fixture, capture, url, a }) => {
      const asked = await callOnce(url, a.token, 'ask', ask(capture.packetA.id, [choiceStep]))
      await answer(fixture, capture, a, asked.id!, {
        schema_version: 'bench-intake-answer/2',
        steps: [{ step_id: 'labels', value: { kind: 'choice', option_id: 'verified' } }],
      })
      // As a build before the log did: the cursor moves and nothing is logged.
      await fixture.db.pool.query(
        `INSERT INTO agent_session_cursor(session_lineage_id,acked_seq,acked_at)
       SELECT session_lineage_id,max(seq),now() FROM agent_session_inbox
        WHERE session_lineage_id=$1 GROUP BY session_lineage_id`,
        [a.job],
      )
      // The migration's own baseline statement, run over that retained cursor.
      const migration = await readFile(
        new URL('../../../migrations/0037_answered_question_delivery.sql', import.meta.url),
        'utf8',
      )
      await fixture.db.pool.query(/INSERT INTO agent_session_ack[\s\S]*?;/.exec(migration)![0])
      await submitSessionInbox(fixture.api.pool, {
        binding: fixture.config,
        lineageId: a.job,
        actorId: fixture.identity.actor,
        idempotencyKey: 'later',
        kind: 'chat',
        payload: { text: 'A later message.' },
      })
      await transaction(fixture.runner.pool, (client) =>
        acknowledgeSessionInbox(client, a.job, a.attempt, 1000n),
      )
      const log = await ackLog(fixture, a.job)
      assert.strictEqual(log.length, 2)
      assert.strictEqual(log[0].acked_at, null)
      assert.ok(log[1].acked_at)
      const read = full(await question(fixture, capture.batch.id, asked.id!))
      assert.deepEqual(read.delivery, { state: 'read', read_at: null })
    })
  })

  test('a retained batch near the size limit reads its answers in full, compact and state-only tiers', async () => {
    await withSessions(async ({ fixture, capture, a, b }) => {
      const answerText = 'ß'.repeat(400)
      const answered: string[] = []
      for (let n = 0; n < 30; n += 1) {
        const id = await storedSessionQuestion(fixture, a, {
          kind: 'clarification',
          subject_id: capture.packetA.id,
          prompt: `Retained question ${n}: ${'p'.repeat(200)}`,
          reason: 'Stored without the asking limits.',
          fields: ['identity'],
          assumption: 'Continuing as before.',
        })
        await answer(fixture, capture, a, id, {
          schema_version: 'bench-intake-answer/2',
          steps: [{ step_id: 'answer', value: { kind: 'text', text: `${n} ${answerText}` } }],
        })
        answered.push(id)
      }
      // The session reads every answer, so a compact member carries a recorded read time.
      await transaction(fixture.runner.pool, (client) =>
        acknowledgeSessionInbox(client, a.job, a.attempt, 1_000_000n),
      )
      const [acknowledged] = await ackLog(fixture, a.job)
      const readAt = acknowledged.acked_at.toISOString()
      // Open questions stored without the per-question allowance fill the rest of the budget,
      // alternating jobs so neither passes the read's 100 questions per job.
      let filled = 0
      const filler = (length: number) => {
        const onA = filled++ % 2 === 1
        return storedSessionQuestion(fixture, onA ? a : b, {
          kind: 'clarification',
          subject_id: onA ? capture.packetA.id : capture.packetB.id,
          prompt: 'Filler?',
          reason: 'r'.repeat(length),
          fields: ['identity'],
          assumption: 'a'.repeat(2000),
        })
      }
      const readAll = async () => {
        const result = await fixture.http(`/batches/${capture.batch.id}/processing`)
        assert.strictEqual(result.status, 200, JSON.stringify(result.value))
        return result.value as ProcessingSnapshotDto
      }
      // The snapshot's bytes without its answer members, as the read budgets them.
      const withoutAnswers = (read: ProcessingSnapshotDto) =>
        Buffer.byteLength(JSON.stringify(read)) -
        read.jobs
          .flatMap((job) => job.questions)
          .reduce((sum, item) => sum + (item.answer ? answerMemberBytes(item.answer) : 0), 0)
      const first = await readAll()
      const members = first.jobs
        .flatMap((job) => job.questions)
        .flatMap((item) => item.answer ?? [])
      assert.strictEqual(
        members.length,
        answered.length,
        'every answer fits in full before filling',
      )
      const fullBytes = Math.max(...members.map(answerMemberBytes))
      const compactBytes = answerMemberBytes({
        answered_at: members[0].answered_at,
        values_omitted: true,
        delivery: members[0].delivery,
      })
      await filler(1)
      const overhead = withoutAnswers(await readAll()) - withoutAnswers(first) - 1
      // Room for one full answer and ten compact ones: every tier appears.
      const wanted =
        MAX_PROCESSING_SNAPSHOT_BYTES - (fullBytes + 10 * compactBytes) - withoutAnswers(first)
      let left = wanted - (overhead + 1)
      const count = Math.ceil(left / (overhead + 2000))
      for (let index = 0; index < count; index += 1) {
        const length = Math.round((left - overhead * (count - index)) / (count - index))
        await filler(length)
        left -= overhead + length
      }
      const read = { value: await readAll() }
      const room = MAX_PROCESSING_SNAPSHOT_BYTES - withoutAnswers(read.value)
      assert.ok(room > fullBytes && room < fullBytes + 20 * compactBytes, `room ${room}`)
      const snapshotRead = read.value as ProcessingSnapshotDto
      assert.ok(Buffer.byteLength(JSON.stringify(snapshotRead)) <= MAX_PROCESSING_SNAPSHOT_BYTES)
      const byId = new Map(snapshotRead.jobs.flatMap((job) => job.questions).map((q) => [q.id, q]))
      const tiers = answered
        .map((id) => byId.get(id)!)
        .sort((x, y) => (y.answer?.answered_at ?? '').localeCompare(x.answer?.answered_at ?? ''))
        .map((item) => {
          assert.strictEqual(item.state, 'answered')
          assert.strictEqual(item.session_history, true)
          if (!item.answer) {
            return 'state'
          }
          return 'values' in item.answer ? 'full' : 'compact'
        })
      // Newest first: full, then compact, then none, each at least once.
      const order = { full: 0, compact: 1, state: 2 }
      assert.deepEqual(
        [...tiers].sort((x, y) => order[x] - order[y]),
        tiers,
      )
      assert.ok(tiers.includes('full') && tiers.includes('compact') && tiers.includes('state'))
      const compactMembers = answered
        .map((id) => byId.get(id)!.answer)
        .filter((member) => member !== undefined && !('values' in member))
      assert.ok(compactMembers.length > 0)
      for (const member of compactMembers) {
        assert.ok(member && 'values_omitted' in member)
        assert.strictEqual(member.values_omitted, true)
        assert.deepEqual(member.delivery, { state: 'read', read_at: readAt })
        // About 140 bytes with its read time, well within the per-question reserve.
        assert.ok(answerMemberBytes(member) <= 160, `${answerMemberBytes(member)} bytes`)
        assert.ok(answerMemberBytes(member) <= MAX_ANSWER_SUMMARY_BYTES)
      }
      for (const item of answered.map((id) => byId.get(id)!)) {
        if (item.answer && 'values' in item.answer) {
          assert.deepEqual(item.answer.delivery, { state: 'read', read_at: readAt })
        }
      }
    })
  })
})
