import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import { randomUUID } from 'node:crypto'
import { strictJson } from '@invimport/contracts/json'
import type { CaptureSnapshotDto, ProcessingSnapshotDto } from '@invimport/contracts'
import { formedBatch, type Fixture, settleMatch } from '#test/support/lot-pipeline.ts'
import { UNPACED } from '#test/support/claim-pacing.ts'
import { processingFixture } from '#test/support/processing.ts'
import { runSessionTurn } from '#/agents/session/session-runner.service.ts'
import { readSessionHistory } from '#/agents/tools/history.service.ts'
import { claimLotGroups, lotClaimRuns } from './lot-claim.service.ts'
import { operatorReviewService } from '#/operator-review/operator-review.service.ts'
import { receiptAttempts } from '#test/support/stage-sessions.ts'
import { testCleanup } from '@invimport/test-kit'
import {
  snapshotOf,
  stageInputsOf,
  sealedInput,
  stageInput,
  running,
  call,
  withClients,
  requeueResearch,
} from '#test/support/stage-briefs.ts'

useSystemClock()

const CRYSTAL = '16 mhz crystal'
const LED = 'led 0603 red'

interface Receipt {
  schema_version?: string
  job_ids: string[]
  attempt_ids: string[]
}

interface JobRow {
  id: string
  stage: string
  state: string
  attempt: string | null
  generation: string
}

describe('the Processing start command on a session profile', () => {
  async function capture(fixture: Fixture, batchId: string) {
    const response = await fixture.http(`/batches/${batchId}`)
    assert.strictEqual(response.status, 200)
    return response.value as CaptureSnapshotDto
  }

  async function start(
    fixture: Fixture,
    batchId: string,
    subjectIds: string[],
    stages: string[],
    key = randomUUID(),
  ) {
    return fixture.http(
      `/batches/${batchId}/processing`,
      {
        schema_version: 'bench-intake-processing/1',
        expected_capture_revision: (await capture(fixture, batchId)).revision,
        subject_ids: subjectIds,
        stages,
      },
      key,
    )
  }

  async function jobs(fixture: Fixture, batchId: string, subjectId: string) {
    const rows = await fixture.db.pool.query<JobRow>(
      `SELECT id, stage, state, current_attempt_id AS attempt, queue_generation::text AS generation
       FROM processing_job
       WHERE batch_id=$1 AND subject_id=$2 AND stage IN ('research','images','inventory')
       ORDER BY stage`,
      [batchId, subjectId],
    )
    return rows.rows
  }

  async function attempts(fixture: Fixture, jobId: string) {
    const rows = await fixture.db.pool.query<{
      id: string
      number: string
      state: string
      input_id: string
      parent_id: string | null
      manifest_bytes: Buffer
    }>(
      `SELECT a.id, a.number::text, a.state, a.input_id, i.parent_id, i.manifest_bytes
       FROM processing_attempt a JOIN processing_input i ON i.id=a.input_id
       WHERE a.job_id=$1 ORDER BY a.number`,
      [jobId],
    )
    return rows.rows.map((row) => {
      const manifest = strictJson(row.manifest_bytes.toString('utf8')) as { schema_version: string }
      return { ...row, version: manifest.schema_version }
    })
  }

  async function questions(fixture: Fixture, jobId: string) {
    const rows = await fixture.db.pool.query<{ attempt_id: string; state: string }>(
      'SELECT attempt_id, state FROM processing_question WHERE job_id=$1 ORDER BY asked_at, id',
      [jobId],
    )
    return rows.rows
  }

  async function attemptCount(fixture: Fixture, batchId: string) {
    const rows = await fixture.db.pool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM processing_attempt WHERE batch_id=$1',
      [batchId],
    )
    return rows.rows[0].count
  }

  /** The lot group claim the session worker runs every pass. */
  async function claim(fixture: Fixture) {
    await claimLotGroups(fixture.writer.pool, fixture.config, lotClaimRuns(), UNPACED)
  }

  /** Runs the stage session until it waits on the question its script asks. */
  async function askQuestion(
    batch: Awaited<ReturnType<typeof formedBatch>>,
    attemptId: string,
    jobId: string,
  ) {
    const turn = await runSessionTurn(batch.deps, attemptId, new AbortController().signal)
    assert.ok(['finished', 'waiting_input'].includes(turn), turn)
    const asked = await questions(batch.fixture, jobId)
    assert.deepEqual(asked, [{ attempt_id: attemptId, state: 'open' }])
  }

  describe('in a batch on the earlier input', () => {
    test('Research and Images start at once with an attempt each, and the key replays the receipt', async () => {
      const fixture = await processingFixture()
      try {
        const seeded = await fixture.seedCapture()
        const batchId = seeded.batch.id
        const key = randomUUID()

        const started = await start(
          fixture,
          batchId,
          [seeded.packetA.id],
          ['research', 'images'],
          key,
        )

        assert.strictEqual(started.status, 202, JSON.stringify(started.value))
        const receipt = started.value as Receipt
        const queued = await jobs(fixture, batchId, seeded.packetA.id)
        assert.deepEqual(
          queued.map((job) => [job.stage, job.state]),
          [
            ['images', 'queued'],
            ['research', 'queued'],
          ],
        )
        assert.deepEqual([...receipt.job_ids].sort(), queued.map((job) => job.id).sort())
        assert.deepEqual([...receipt.attempt_ids].sort(), queued.map((job) => job.attempt).sort())
        for (const job of queued) {
          const sealed = await attempts(fixture, job.id)
          assert.deepEqual(
            sealed.map((attempt) => [attempt.number, attempt.state, attempt.version]),
            [['1', 'queued', 'bench-intake-input/6']],
          )
        }

        const replayed = await start(
          fixture,
          batchId,
          [seeded.packetA.id],
          ['research', 'images'],
          key,
        )
        assert.strictEqual(replayed.status, 202)
        assert.deepEqual(replayed.value, started.value)
        const changed = await start(fixture, batchId, [seeded.packetA.id], ['research'], key)
        assert.strictEqual(changed.status, 409)
        assert.strictEqual((changed.value as { code: string }).code, 'payload_conflict')
        assert.deepEqual(await jobs(fixture, batchId, seeded.packetA.id), queued)
      } finally {
        await fixture.dispose()
      }
    })

    test('a retired lot refuses the start, alone or with an active lot, and the active lot still starts', async () => {
      const fixture = await processingFixture()
      try {
        const seeded = await fixture.seedCapture()
        const batchId = seeded.batch.id
        const split = await operatorReviewService(fixture.db.pool, fixture.config).restructure(
          batchId,
          randomUUID(),
          {
            expected_revision: seeded.batch.revision,
            preview: false,
            change: {
              kind: 'split_lot',
              lot_id: seeded.packetA.id,
              children: [
                { label: 'Half one', quantity: '10' },
                { label: 'Half two', quantity: '10' },
              ],
            },
          },
        )
        assert.strictEqual(split.status, 'applied')

        for (const selection of [[seeded.packetA.id], [seeded.packetA.id, seeded.packetB.id]]) {
          const refused = await start(fixture, batchId, selection, ['research'])
          assert.strictEqual(refused.status, 409, JSON.stringify(refused.value))
          assert.strictEqual((refused.value as { code: string }).code, 'subject_retired')
        }
        assert.deepEqual(await jobs(fixture, batchId, seeded.packetB.id), [])

        const active = await start(fixture, batchId, [seeded.packetB.id], ['research'])
        assert.strictEqual(active.status, 202, JSON.stringify(active.value))
        const queued = await jobs(fixture, batchId, seeded.packetB.id)
        assert.deepEqual(
          queued.map((job) => [job.stage, job.state]),
          [['research', 'queued']],
        )
        assert.deepEqual((active.value as Receipt).job_ids, [queued[0].id])
        assert.deepEqual((active.value as Receipt).attempt_ids, [queued[0].attempt])
        assert.deepEqual(
          (await attempts(fixture, queued[0].id)).map((attempt) => [attempt.id, attempt.state]),
          [[queued[0].attempt, 'queued']],
        )
        assert.deepEqual(await jobs(fixture, batchId, seeded.packetA.id), [])
      } finally {
        await fixture.dispose()
      }
    })

    test('Inventory is refused until the lot has current Research and Images results', async () => {
      const fixture = await processingFixture()
      try {
        const seeded = await fixture.seedCapture()

        const refused = await start(fixture, seeded.batch.id, [seeded.packetA.id], ['inventory'])

        assert.strictEqual(refused.status, 409, JSON.stringify(refused.value))
        assert.strictEqual((refused.value as { code: string }).code, 'inventory_waiting')
        assert.deepEqual(await jobs(fixture, seeded.batch.id, seeded.packetA.id), [])
      } finally {
        await fixture.dispose()
      }
    })

    test('a start that names a removed stage is refused whole, even beside a stage that runs', async () => {
      const fixture = await processingFixture()
      try {
        const seeded = await fixture.seedCapture()
        const batchId = seeded.batch.id

        for (const stages of [['reading'], ['identifying'], ['reading', 'research']]) {
          const refused = await start(fixture, batchId, [seeded.packetA.id], stages)

          // The start contract lists only the lot stages, so the request itself is refused.
          assert.strictEqual(refused.status, 400, JSON.stringify(refused.value))
          assert.strictEqual(
            (refused.value as { code: string }).code,
            'invalid_request',
            stages.join(),
          )
          assert.deepEqual(await jobs(fixture, batchId, seeded.packetA.id), [], stages.join())
        }

        const allowed = await start(fixture, batchId, [seeded.packetA.id], ['research'])
        assert.strictEqual(allowed.status, 202, JSON.stringify(allowed.value))
      } finally {
        await fixture.dispose()
      }
    })

    test('without a channel secret nothing is sealed, while reads and cancellation still work', async () => {
      const fixture = await processingFixture()
      try {
        const seeded = await fixture.seedCapture()
        const batchId = seeded.batch.id
        const earlier = await start(fixture, batchId, [seeded.packetA.id], ['research'])
        assert.strictEqual(earlier.status, 202, JSON.stringify(earlier.value))
        const [held] = await jobs(fixture, batchId, seeded.packetA.id)
        fixture.config.channelSecret = ''

        const refused = await start(fixture, batchId, [seeded.packetB.id], ['research'])

        assert.strictEqual(refused.status, 503, JSON.stringify(refused.value))
        assert.strictEqual(
          (refused.value as { code: string }).code,
          'processing_channel_unconfigured',
        )
        assert.deepEqual(await jobs(fixture, batchId, seeded.packetB.id), [])
        const read = await fixture.http(`/batches/${batchId}/processing`)
        assert.strictEqual(read.status, 200)
        const job = (read.value as ProcessingSnapshotDto).jobs.find((item) => item.id === held.id)
        assert.ok(job)
        const cancelled = await fixture.http(
          `/batches/${batchId}/processing/${held.id}/cancellation`,
          { expected_revision: job.revision, attempt_id: held.attempt },
        )
        assert.strictEqual(cancelled.status, 200, JSON.stringify(cancelled.value))
        assert.strictEqual((await jobs(fixture, batchId, seeded.packetA.id))[0].state, 'cancelled')
      } finally {
        await fixture.dispose()
      }
    })

    test('starting a stage again supersedes its waiting attempt and question, and keeps what they retained', async (t) => {
      const batch = await formedBatch(t)
      const { fixture, batchId } = batch
      const lot = await batch.lot(LED)
      const first = (await batch.successors(lot.id)).find((row) => row.stage === 'research')
      assert.ok(first)
      await askQuestion(batch, first.attempt_id, first.job_id)
      const retained = async () =>
        (
          await readSessionHistory(fixture.api.pool, fixture.config, batchId, first.job_id, {
            attemptId: first.attempt_id,
          })
        ).entries
      /** What an entry retains: everything but a question's state, which the re-queue changes. */
      const withoutQuestionState = (entries: Awaited<ReturnType<typeof retained>>) =>
        entries.map((entry) =>
          entry.details?.kind === 'question'
            ? { ...entry, details: { ...entry.details, state: null } }
            : entry,
        )
      const before = await retained()
      const kinds = before.map((entry) => entry.details?.kind)
      assert.ok(kinds.includes('question'), JSON.stringify(kinds))
      assert.ok(kinds.includes('proposal'), JSON.stringify(kinds))
      // The session's status line: a retained message that is neither of the above.
      assert.ok(
        before.some(
          (entry) =>
            entry.who === 'agent' &&
            entry.details?.kind !== 'question' &&
            entry.details?.kind !== 'proposal',
        ),
        JSON.stringify(before.map((entry) => entry.summary)),
      )

      const again = await start(fixture, batchId, [lot.id], ['research'])

      assert.strictEqual(again.status, 202, JSON.stringify(again.value))
      const sealed = await attempts(fixture, first.job_id)
      assert.deepEqual(
        sealed.map((attempt) => [attempt.number, attempt.state]),
        [
          ['1', 'superseded'],
          ['2', 'queued'],
        ],
      )
      assert.strictEqual(sealed[1].parent_id, sealed[0].input_id)
      assert.notStrictEqual(sealed[1].input_id, sealed[0].input_id)
      assert.deepEqual((again.value as Receipt).attempt_ids, [sealed[1].id])
      assert.deepEqual(await questions(fixture, first.job_id), [
        { attempt_id: first.attempt_id, state: 'superseded' },
      ])
      assert.deepEqual(withoutQuestionState(await retained()), withoutQuestionState(before))
    })
  })

  describe('in a `/7` batch', () => {
    test('lot stages Match allows wait unclaimed with no attempt, and a held lot is skipped', async (t) => {
      const batch = await formedBatch(t, { stageInputs: true })
      const { fixture, batchId } = batch
      const allowed = await batch.lot(LED)
      const held = await batch.lot(CRYSTAL)
      await batch.successors(allowed.id)
      const allowedBefore = await jobs(fixture, batchId, allowed.id)
      const heldBefore = await jobs(fixture, batchId, held.id)
      const checked = await fixture.http(`/batches/${batchId}/match/checks`, {
        lot_ids: [held.id],
      })
      assert.strictEqual(checked.status, 202, JSON.stringify(checked.value))

      const attemptsBefore = await attemptCount(fixture, batchId)

      await fixture.beforeClaim(async () => {
        const started = await start(fixture, batchId, [allowed.id, held.id], ['research', 'images'])

        assert.strictEqual(started.status, 202, JSON.stringify(started.value))
        const receipt = started.value as Receipt
        assert.strictEqual(receipt.schema_version, 'bench-intake-processing-receipt/2')
        assert.deepEqual([...receipt.job_ids].sort(), allowedBefore.map((job) => job.id).sort())
        assert.deepEqual(receipt.attempt_ids, [])
        const waiting = await jobs(fixture, batchId, allowed.id)
        assert.deepEqual(
          waiting.map((job) => job.stage),
          ['images', 'research'],
        )
        assert.deepEqual(waiting.map((job) => job.id).sort(), [...receipt.job_ids].sort())
        for (const [index, job] of waiting.entries()) {
          assert.strictEqual(job.attempt, null)
          assert.strictEqual(job.state, 'unclaimed')
          assert.strictEqual(BigInt(job.generation), BigInt(allowedBefore[index].generation) + 1n)
        }
        assert.strictEqual(await attemptCount(fixture, batchId), attemptsBefore)
        assert.deepEqual(await jobs(fixture, batchId, held.id), heldBefore)
      })

      // The next claim groups the waiting lot stages and seals their attempts.
      await claim(fixture)
      const allowedAfter = await jobs(fixture, batchId, allowed.id)
      for (const [index, job] of allowedAfter.entries()) {
        assert.ok(job.attempt)
        assert.notStrictEqual(job.attempt, allowedBefore[index].attempt)
      }
      assert.deepEqual(await jobs(fixture, batchId, held.id), heldBefore)

      const attemptsAfterClaim = await attemptCount(fixture, batchId)
      const everyLotHeld = await start(fixture, batchId, [held.id], ['research'])
      assert.strictEqual(everyLotHeld.status, 409, JSON.stringify(everyLotHeld.value))
      assert.strictEqual((everyLotHeld.value as { code: string }).code, 'match_waiting')
      assert.deepEqual(await jobs(fixture, batchId, held.id), heldBefore)
      assert.strictEqual(await attemptCount(fixture, batchId), attemptsAfterClaim)
      assert.deepEqual(await jobs(fixture, batchId, allowed.id), allowedAfter)
    })

    test('a start that names only Inventory is refused', async (t) => {
      const batch = await formedBatch(t, { stageInputs: true })
      const { fixture, batchId } = batch
      const lot = await batch.lot(LED)
      await batch.successors(lot.id)
      const before = await jobs(fixture, batchId, lot.id)

      const refused = await start(fixture, batchId, [lot.id], ['inventory'])

      assert.strictEqual(refused.status, 422, JSON.stringify(refused.value))
      assert.strictEqual((refused.value as { code: string }).code, 'unsupported_processing_stage')
      assert.deepEqual(await jobs(fixture, batchId, lot.id), before)
    })

    test('starting a group’s only lot again supersedes its question and seals no attempt until a claim', async (t) => {
      const batch = await formedBatch(t, { stageInputs: true })
      const { fixture, batchId } = batch
      const lot = await batch.lot(LED)
      const first = (await batch.successors(lot.id)).find((row) => row.stage === 'research')
      assert.ok(first)
      await askQuestion(batch, first.attempt_id, first.job_id)
      const before = (await jobs(fixture, batchId, lot.id)).find((job) => job.id === first.job_id)
      assert.ok(before)

      const attemptsBefore = await attemptCount(fixture, batchId)

      await fixture.beforeClaim(async () => {
        const again = await start(fixture, batchId, [lot.id], ['research'])

        assert.strictEqual(again.status, 202, JSON.stringify(again.value))
        assert.deepEqual((again.value as Receipt).job_ids, [first.job_id])
        assert.deepEqual((again.value as Receipt).attempt_ids, [])
        assert.deepEqual(await questions(fixture, first.job_id), [
          { attempt_id: first.attempt_id, state: 'superseded' },
        ])
        const waiting = (await jobs(fixture, batchId, lot.id)).find(
          (job) => job.id === first.job_id,
        )
        assert.ok(waiting)
        assert.strictEqual(waiting.attempt, null)
        assert.strictEqual(waiting.state, 'unclaimed')
        assert.strictEqual(BigInt(waiting.generation), BigInt(before.generation) + 1n)
        assert.strictEqual(await attemptCount(fixture, batchId), attemptsBefore)
      })

      await claim(fixture)
      const after = (await jobs(fixture, batchId, lot.id)).find((job) => job.id === first.job_id)
      assert.ok(after?.attempt)
      assert.notStrictEqual(after.attempt, first.attempt_id)
      const members = await fixture.db.pool.query<{ attempt_id: string; state: string }>(
        'SELECT attempt_id, state FROM processing_attempt_lot WHERE job_id=$1 ORDER BY joined_at',
        [first.job_id],
      )
      assert.deepEqual(
        members.rows.map((member) => member.attempt_id),
        [first.attempt_id, after.attempt],
      )
      assert.strictEqual(members.rows[1].state, 'active')
    })

    test('starting one lot of a larger group again takes only that lot out of the group', async (t) => {
      const batch = await formedBatch(t, {
        stageInputs: true,
        lotsPerSession: { research: 5, images: 8 },
      })
      const { fixture, batchId } = batch
      const leaving = await batch.lot(LED)
      const staying = await batch.lot(CRYSTAL)
      const group = (await batch.successors(leaving.id)).find((row) => row.stage === 'research')
      const other = (await batch.successors(staying.id)).find((row) => row.stage === 'research')
      assert.ok(group && other)
      assert.strictEqual(other.attempt_id, group.attempt_id)
      const before = (await jobs(fixture, batchId, leaving.id)).find(
        (job) => job.id === group.job_id,
      )
      assert.ok(before)

      const attemptsBefore = await attemptCount(fixture, batchId)

      await fixture.beforeClaim(async () => {
        const again = await start(fixture, batchId, [leaving.id], ['research'])

        assert.strictEqual(again.status, 202, JSON.stringify(again.value))
        assert.deepEqual((again.value as Receipt).attempt_ids, [])
        const left = (await jobs(fixture, batchId, leaving.id)).find(
          (job) => job.id === group.job_id,
        )
        assert.ok(left)
        assert.strictEqual(left.attempt, null)
        assert.strictEqual(left.state, 'unclaimed')
        assert.strictEqual(await attemptCount(fixture, batchId), attemptsBefore)
        assert.strictEqual(BigInt(left.generation), BigInt(before.generation) + 1n)
      })
      const stayed = (await jobs(fixture, batchId, staying.id)).find(
        (job) => job.id === other.job_id,
      )
      assert.strictEqual(stayed?.attempt, group.attempt_id)
      const attempt = await fixture.db.pool.query<{ state: string }>(
        'SELECT state FROM processing_attempt WHERE id=$1',
        [group.attempt_id],
      )
      assert.strictEqual(attempt.rows[0].state, 'queued')
      const members = await fixture.db.pool.query<{ job_id: string; state: string }>(
        'SELECT job_id, state FROM processing_attempt_lot WHERE attempt_id=$1',
        [group.attempt_id],
      )
      assert.deepEqual(
        new Map(members.rows.map((member) => [member.job_id, member.state])),
        new Map([
          [group.job_id, 'released'],
          [other.job_id, 'active'],
        ]),
      )

      // The next claim seals a new attempt for the lot that left; its peer keeps the group's.
      await claim(fixture)
      const reclaimed = (await jobs(fixture, batchId, leaving.id)).find(
        (job) => job.id === group.job_id,
      )
      assert.ok(reclaimed?.attempt)
      assert.notStrictEqual(reclaimed.attempt, group.attempt_id)
      const peer = (await jobs(fixture, batchId, staying.id)).find((job) => job.id === other.job_id)
      assert.strictEqual(peer?.attempt, group.attempt_id)
    })
  })

  describe('restarting a job', () => {
    const EXACT_REVISION = '9007199254740993'

    const NEXT_REVISION = '9007199254740994'

    test('a restarted job increments its revision exactly above the safe integer range', async () => {
      const fixture = await processingFixture()
      try {
        const capture = await fixture.seedCapture()
        const start = async () => {
          const response = await fixture.http(
            `/batches/${capture.batch.id}/processing`,
            {
              schema_version: 'bench-intake-processing/1',
              expected_capture_revision: capture.batch.revision,
              subject_ids: [capture.packetA.id],
              stages: ['research'],
            },
            randomUUID(),
          )
          assert.strictEqual(response.status, 202)
          const snapshot = await fixture.http(`/batches/${capture.batch.id}/processing`)
          assert.strictEqual(snapshot.status, 200)
          return (snapshot.value as ProcessingSnapshotDto).jobs[0]
        }
        const first = await start()
        await fixture.db.pool.query('UPDATE processing_job SET revision=$2 WHERE id=$1', [
          first.id,
          EXACT_REVISION,
        ])
        const second = await start()
        assert.strictEqual(second.id, first.id)
        assert.strictEqual(second.revision, NEXT_REVISION)
        assert.notStrictEqual(second.attempt_id, first.attempt_id)
      } finally {
        await fixture.dispose()
      }
    })
  })

  describe('starting Inventory', () => {
    test('Inventory waits for current Research and Images results', async (t) => {
      const { fixture, deps, batchId, read, lot, successors } = await formedBatch(t)
      const led = await lot('led 0603 red')
      const start = async () =>
        fixture.http(`/batches/${batchId}/processing`, {
          schema_version: 'bench-intake-processing/1',
          expected_capture_revision: (await read()).revision,
          subject_ids: [led.id],
          stages: ['inventory'],
        })
      const waiting = await start()
      assert.strictEqual(waiting.status, 409)
      assert.strictEqual((waiting.value as { code: string }).code, 'inventory_waiting')
      // Each publishes a proposal; the synthetic sessions then wait on their question.
      for (const row of await successors(led.id)) {
        assert.ok(
          ['finished', 'waiting_input'].includes(
            await runSessionTurn(deps, row.attempt_id, new AbortController().signal),
          ),
        )
      }
      assert.strictEqual((await start()).status, 202)
    })
  })

  describe('the input a start seals', () => {
    test('Start before a lead follows the configuration on both synthetic routes', async (t) => {
      const { processingFixture } = await import('#test/support/processing.ts')
      for (const route of ['local', 'bridge'] as const) {
        const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
        testCleanup(t).after(() => fixture.dispose())
        // The bridge route never has the switch: its worker refuses it, so it keeps `/6`.
        if (route === 'local') {
          fixture.config.syntheticRoute = 'local'
        }
        const capture = await fixture.seedCapture()
        const batchId = capture.batch.id
        const started = await fixture.http(`/batches/${batchId}/processing`, {
          schema_version: 'bench-intake-processing/1',
          expected_capture_revision: capture.batch.revision,
          subject_ids: [capture.packetA.id],
          stages: ['research', 'images', 'inventory'],
        })
        if (route === 'local') {
          // A `/7` batch has no Inventory session, and its lots start only through Match: a lot Match
          // hasn't searched starts nothing until Check again asks about it.
          assert.strictEqual(started.status, 409, JSON.stringify(started.value))
          assert.strictEqual((started.value as { code?: string }).code, 'match_waiting')
          await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [capture.packetA.id] })
          await settleMatch(fixture)
          const match = (await fixture.http(`/batches/${batchId}/match`)).value as {
            questions: { id: string; revision: string; lot_id: string; kind: string }[]
          }
          const asked = match.questions.find((question) => question.lot_id === capture.packetA.id)!
          assert.strictEqual(asked.kind, 'unresolved')
          const decided = await fixture.http(
            `/batches/${batchId}/match/questions/${asked.id}/answers`,
            {
              expected_question_revision: asked.revision,
              steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: 'new_part' } }],
            },
          )
          assert.strictEqual(decided.status, 200, JSON.stringify(decided.value))
          const ids = (
            await fixture.db.pool.query<{ id: string }>(
              `SELECT a.id FROM processing_job j JOIN processing_attempt a ON a.id=j.current_attempt_id
           WHERE j.subject_id=$1 ORDER BY j.stage`,
              [capture.packetA.id],
            )
          ).rows.map((row) => row.id)
          assert.deepEqual(await stageInputsOf(fixture, ids), [
            ['images', 'bench-intake-input/7'],
            ['research', 'bench-intake-input/7'],
          ])
          const inventoryOnly = await fixture.http(`/batches/${batchId}/processing`, {
            schema_version: 'bench-intake-processing/1',
            expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
            subject_ids: [capture.packetA.id],
            stages: ['inventory'],
          })
          assert.strictEqual(inventoryOnly.status, 422)
        } else {
          // Today's Start: Inventory waits for current Research and Images.
          assert.strictEqual(started.status, 409)
          assert.strictEqual((started.value as { code?: string }).code, 'inventory_waiting')
          const research = await fixture.http(`/batches/${batchId}/processing`, {
            schema_version: 'bench-intake-processing/1',
            expected_capture_revision: capture.batch.revision,
            subject_ids: [capture.packetA.id],
            stages: ['research', 'images'],
          })
          assert.strictEqual(research.status, 202, JSON.stringify(research.value))
          const ids = await receiptAttempts(fixture, research.value)
          assert.deepEqual(await stageInputsOf(fixture, ids), [
            ['images', 'bench-intake-input/6'],
            ['research', 'bench-intake-input/6'],
          ])
        }
      }
    })

    test('on the synthetic bridge, a /7 lead’s batch seals no new /7 input', async (t) => {
      const batch = await formedBatch(t, { stageInputs: true })
      const { fixture, batchId } = batch
      const led = await batch.lot('led 0603 red')
      fixture.config.syntheticRoute = 'bridge'
      const started = await fixture.http(`/batches/${batchId}/processing`, {
        schema_version: 'bench-intake-processing/1',
        expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
        subject_ids: [led.id],
        stages: ['research'],
      })
      assert.strictEqual(started.status, 422)
      assert.strictEqual((started.value as { code: string }).code, 'unsupported_processing_profile')
    })

    test('a profile that can’t run a /7 lead’s pipeline is refused before its provider settings', async (t) => {
      const batch = await formedBatch(t, { stageInputs: true })
      const { fixture, batchId } = batch
      const led = await batch.lot('led 0603 red')
      fixture.config.syntheticRoute = 'bridge'
      fixture.config.profileId = 'native-agent/2'
      const started = await fixture.http(`/batches/${batchId}/processing`, {
        schema_version: 'bench-intake-processing/1',
        expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
        subject_ids: [led.id],
        stages: ['research'],
      })
      assert.strictEqual(started.status, 422)
      assert.strictEqual((started.value as { code: string }).code, 'unsupported_processing_profile')
    })
  })

  describe('the identity a start pins', () => {
    test('Start pins the lot’s own identity, not another lot’s that cites its observations', async (t) => {
      const batch = await formedBatch(t, { stageInputs: true })
      const { fixture, batchId, leadAttempt } = batch
      const led = await batch.lot('led 0603 red')
      const crystal = await batch.lot('16 mhz crystal')
      const [ledIdentity] = await batch.identities(led.id)
      // The lead publishes an identity about the crystal that also cites the LED lot's set.
      const value = await fixture.db.pool.query<{ value: { sources: unknown[] } }>(
        "SELECT convert_from(value_bytes,'UTF8')::jsonb AS value FROM processing_proposal WHERE id=$1",
        [ledIdentity.id],
      )
      await withClients(async (open) => {
        const lead = await open(batch.deps.toolUrl, await running(fixture, leadAttempt))
        const published = await call(lead, 'propose', {
          proposal: {
            schema_version: 'examine-identity/2',
            subject_id: crystal.id,
            summary: 'The crystal, read beside the LED reel.',
            sources: value.rows[0].value.sources,
            relies_on: {
              fields: ['identity'],
              sources: [
                ...value.rows[0].value.sources,
                {
                  kind: 'observation_set',
                  lot_id: crystal.id,
                  version: crystal.observation_set_version,
                },
                { kind: 'observation_set', lot_id: led.id, version: led.observation_set_version },
              ],
            },
            markings: [{ observation_id: crystal.evidence_observation_ids![0], text: ['16 MHz'] }],
            candidates: [],
          },
        })
        assert.strictEqual(published.ok, true, JSON.stringify(published))
      })
      const attemptId = await requeueResearch(fixture, batchId, led.id)
      const manifest = stageInput((await sealedInput(fixture, attemptId)).manifest)
      assert.deepEqual(manifest.pinned_proposal_ids, [ledIdentity.id])
    })
  })
})
