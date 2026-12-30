/**
 * What sessions say back to the operator, for a sequence test: flags and questions raised, withdrawn,
 * resolved and answered in any order, against a model of which of them block a lot's approval.
 */
import { assert } from 'vitest'
import { fc } from '@invimport/test-kit/sequence'
import type { ProcessingQuestionDto, ProcessingSnapshotDto } from '@invimport/contracts'

import { transaction } from '#/db/database.ts'
import { identityPinCurrent } from '#/processing/match/modes.service.ts'
import { supersedeJobAttempts } from '#/processing/supersede.service.ts'
import { problem, resolve, sessionIssues, shownFlags, suggestion } from './lot-flags.ts'
import { acknowledgeInbox, result, tools } from './stage-outputs.ts'
import { inputOf } from './stage-sessions.ts'
import { snapshotOf } from './batch-routes.ts'
import type { Batch } from './lot-pipeline.ts'

const by = fc.constantFrom('lead' as const, 'images' as const)
const lot = fc.nat(1)
const pick = fc.nat(9)

/** One response, which the sequence runs after each of its own steps. */
export const response = fc.oneof(
  {
    arbitrary: fc.record({
      kind: fc.constant('flag' as const),
      by,
      lot,
      blocks: fc.boolean(),
      text: fc.constantFrom('First', 'Second'),
    }),
    weight: 4,
  },
  {
    arbitrary: fc.record({
      kind: fc.constant('ask' as const),
      by,
      lot,
      blocks: fc.boolean(),
      /** Names a new conflict, so it is a new question rather than a repeat. */
      fresh: fc.boolean(),
    }),
    weight: 4,
  },
  { arbitrary: fc.record({ kind: fc.constant('withdraw' as const), by, pick }), weight: 1 },
  { arbitrary: fc.record({ kind: fc.constant('resolve' as const), pick }), weight: 1 },
  { arbitrary: fc.record({ kind: fc.constant('answer' as const), pick }), weight: 1 },
)
export type Response = typeof response extends fc.Arbitrary<infer T> ? T : never

interface ModelFlag {
  lotId: string
  lineage: string
  key: string
  blocks: boolean
  state: 'open' | 'withdrawn' | 'resolved'
}

/** A question asked: whether any ask it answered to marked it as blocking, and who asked it. */
interface ModelQuestion {
  lotId: string
  blocks: boolean
  jobId: string
  attemptId: string
  open: boolean
}

/** Runs responses on the batch's labelled lots, the lead's as `lead` gives it, and checks what blocks each. */
export function sessionResponses(batch: Batch, labels: readonly string[], lead: () => string) {
  const { fixture, batchId } = batch
  const session = tools(batch)
  const flags = new Map<string, ModelFlag>()
  const questions = new Map<string, ModelQuestion>()
  let asks = 0

  let lotIds: string[] | undefined
  const lots = async () => {
    const snapshot = await snapshotOf(fixture, batchId)
    // By ID once found, as a merged amendment renames its lot.
    lotIds ??= labels.map((label) => snapshot.lots.find((item) => item.label === label)!.id)
    return lotIds.map((id) => snapshot.lots.find((item) => item.id === id)!)
  }

  /** Whether the session works under the lot's identity now; until then it can't ask or flag. */
  const underIdentity = async (
    { job_id: lineageId, attempt_id: attemptId }: { job_id: string; attempt_id: string },
    lotId: string,
  ) => {
    const { manifest } = await inputOf(fixture, attemptId)
    const sealed = 'match' in manifest ? manifest.match : undefined
    return transaction(fixture.db.pool, (client) =>
      identityPinCurrent(client, { lotId, attemptId, lineageId, sealed }),
    )
  }

  /** The session to respond as, or undefined while the lot has no Images session to run. */
  const responder = async (who: 'lead' | 'images', lotId: string) => {
    if (who === 'lead') {
      const { leadJob: lineage, leadAttempt: attemptId } = batch
      return { token: lead(), lineage, attemptId, behind: false }
    }
    const images = (await batch.successors(lotId)).find((row) => row.stage === 'images')
    return images && ['queued', 'running'].includes(images.attempt_state)
      ? {
          token: await acknowledgeInbox(batch, images.attempt_id),
          lineage: images.job_id,
          attemptId: images.attempt_id,
          behind: !(await underIdentity(images, lotId)),
        }
      : undefined
  }

  /**
   * Closes each question whose attempt no longer holds its job: only the one that asked can take
   * the answer. It reads who holds the job, not the questions, so it doesn't copy what it checks.
   */
  const closeReplaced = async () => {
    const held = await fixture.db.pool.query<{ job: string; attempt: string }>(
      `SELECT j.id AS job, a.id AS attempt FROM processing_job j
       JOIN processing_attempt a ON a.id=j.current_attempt_id AND a.state<>'superseded'
       WHERE j.batch_id=$1 AND NOT EXISTS (SELECT 1 FROM processing_attempt_lot l
         WHERE l.job_id=j.id AND l.attempt_id=j.current_attempt_id AND l.state<>'active')`,
      [batchId],
    )
    const holder = new Map(held.rows.map((row) => [row.job, row.attempt]))
    for (const question of questions.values()) {
      question.open &&= holder.get(question.jobId) === question.attemptId
    }
  }

  /** The questions the operator can answer now, as Processing shows them. */
  const answerable = async (): Promise<ProcessingQuestionDto[]> => {
    const read = await fixture.http(`/batches/${batchId}/processing`)
    return (read.value as ProcessingSnapshotDto).jobs
      .flatMap((job) => job.questions)
      .filter((question) => question.state === 'open')
  }

  async function raise(step: Extract<Response, { kind: 'flag' }>, lotId: string) {
    const as = await responder(step.by, lotId)
    if (!as) {
      return 'no session'
    }
    const args = (step.blocks ? problem : suggestion)(lotId, step.text)
    const { ok, flag, error } = await result(session.flag(as.token, args))
    if (as.behind) {
      assert.strictEqual(error, 'stale')
      return 'refused while its identity changes'
    }
    assert.ok(ok && flag, `a flag was refused: ${error}`)
    const key = JSON.stringify([as.lineage, args])
    const kept = [...flags].find(([, item]) => item.key === key && item.state !== 'withdrawn')
    assert.strictEqual(flag.created, !kept, 'a flag was stacked or lost')
    if (kept) {
      assert.deepEqual([flag.id, flag.state], [kept[0], kept[1].state])
      return `returned ${flag.state}`
    }
    flags.set(flag.id, { lotId, lineage: as.lineage, key, blocks: step.blocks, state: 'open' })
    return 'raised'
  }

  async function withdraw(step: Extract<Response, { kind: 'withdraw' }>, lotId: string) {
    const [id, flag] = [...flags][step.pick % Math.max(flags.size, 1)] ?? []
    const as = await responder(step.by, lotId)
    if (!id || !flag || !as) {
      return 'nothing to withdraw'
    }
    const { ok } = await result(session.flag(as.token, { withdraw: id }))
    const own = flag.lineage === as.lineage && flag.state === 'open'
    assert.strictEqual(ok, own, `${as.lineage} withdrew ${JSON.stringify(flag)}`)
    flag.state = ok ? 'withdrawn' : flag.state
    return ok ? 'withdrawn' : 'refused'
  }

  async function settle(step: Extract<Response, { kind: 'resolve' }>) {
    const [id, flag] = [...flags][step.pick % Math.max(flags.size, 1)] ?? []
    if (!id || !flag) {
      return 'nothing to resolve'
    }
    const { status } = await resolve(batch, id, { reason: 'Checked.' })
    assert.strictEqual(status, flag.state === 'open' ? 200 : 409)
    flag.state = status === 200 ? 'resolved' : flag.state
    return `${status}`
  }

  async function ask(step: Extract<Response, { kind: 'ask' }>, lotId: string) {
    const as = await responder(step.by, lotId)
    if (!as) {
      return 'no session'
    }
    asks += 1
    const asked = await result(
      session.ask(as.token, {
        schema_version: 'bench-intake-question/2',
        subject_id: lotId,
        reason: 'The packet has two labels.',
        fields: ['research'],
        title: 'Which label is right?',
        steps: [
          { id: 'which', prompt: 'Which one?', assumption: 'The first.', answer: { kind: 'text' } },
        ],
        blocks_approval: step.blocks,
        ...(step.fresh ? { conflict: `Conflict ${asks}` } : {}),
      }),
    )
    if (as.behind) {
      assert.strictEqual(asked.error, 'stale')
      return 'refused while its identity changes'
    }
    assert.ok(asked.ok && asked.id, JSON.stringify(asked))
    const matched = asked.existing_question?.question.state
    const kept = questions.get(asked.id)
    if (kept) {
      assert.strictEqual(matched, kept.open ? 'open' : 'answered', 'a closed question was matched')
      kept.blocks ||= kept.open && step.blocks
    } else if (!matched) {
      const { lineage: jobId, attemptId } = as
      questions.set(asked.id, { lotId, blocks: step.blocks, jobId, attemptId, open: true })
    }
    return matched ? `matched ${matched}` : 'asked'
  }

  async function answer(step: Extract<Response, { kind: 'answer' }>) {
    // A Research turn asks its own scripted question, which takes other steps.
    const open = (await answerable()).filter((question) => questions.has(question.id))
    const question = open.find((_item, index) => index === step.pick % open.length)
    if (!question) {
      return 'nothing to answer'
    }
    const answered = await fixture.http(`/batches/${batchId}/questions/${question.id}/answers`, {
      schema_version: 'bench-intake-answer/2',
      expected_question_revision: question.revision,
      expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
      attempt_id: question.attempt_id,
      input_sha256: question.input_sha256,
      steps: [{ step_id: 'which', value: { kind: 'text', text: 'The first.' } }],
    })
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    questions.get(question.id)!.open = false
    return 'answered'
  }

  return {
    async respond(step: Response) {
      const target = 'lot' in step ? step.lot : step.pick % labels.length
      const lotId = (await lots())[target].id
      switch (step.kind) {
        case 'flag':
          return raise(step, lotId)
        case 'withdraw':
          return withdraw(step, lotId)
        case 'resolve':
          return settle(step)
        case 'ask':
          return ask(step, lotId)
        case 'answer':
          return answer(step)
      }
    },

    /** Ends a run: the lead asks, then is replaced, which few runs reach by chance. */
    async replaceLead() {
      const lotId = (await lots())[0].id
      await ask({ kind: 'ask', by: 'lead', lot: 0, blocks: true, fresh: true }, lotId)
      await this.check()
      assert.include(await sessionIssues(batch, lotId), 'question_unanswered')
      await transaction(fixture.db.pool, (client) => supersedeJobAttempts(client, batch.leadJob))
      await this.check()
    },

    /** A lot is blocked by exactly its open problems and its marked questions still answerable. */
    async check() {
      await closeReplaced()
      const open = [...questions].filter(([, question]) => question.open)
      assert.sameMembers(
        (await answerable()).map((item) => item.id).filter((id) => questions.has(id)),
        open.map(([id]) => id),
        'Processing shows other questions as open',
      )
      const live = [...flags].filter(([, flag]) => flag.state === 'open')
      assert.sameMembers(
        (await shownFlags(batch)).map((flag) => flag.id),
        live.map(([id]) => id),
      )
      for (const { id: lotId } of await lots()) {
        const asked = open.some(([, question]) => question.lotId === lotId && question.blocks)
        const flagged = live.some(([, flag]) => flag.lotId === lotId && flag.blocks)
        assert.deepEqual(await sessionIssues(batch, lotId), [
          ...(flagged ? ['agent_problem_open'] : []),
          ...(asked ? ['question_unanswered'] : []),
        ])
      }
    },
  }
}
