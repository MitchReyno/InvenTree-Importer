import { JOB_OUTPUTS_MAX, type OutputPatchDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { BATCH, LOTS } from '#test/support/fake-lot-group.ts'
import type { FakePhoto } from '#test/support/fake-media-batch.ts'
import { fakeProcessingRead, type FakePublished } from '#test/support/fake-processing-read.ts'
import { captureLogs } from '#test/support/logs.ts'
import { MAX_JOB_RESULTS } from './limits.ts'
import {
  inboxProcessing,
  processingActivity,
  processingSnapshot,
  processingSummary,
} from './read.service.ts'
import { unreadableBatches } from './unreadable-batches.ts'

useSystemClock()

const [FIRST, SECOND, THIRD] = LOTS as [(typeof LOTS)[0], (typeof LOTS)[0], (typeof LOTS)[0]]
const [SHEET, OTHER] = [testId('7', 1), testId('7', 2)]
const [ASKED, SETTLED] = [testId('5', 1), testId('5', 2)]

type Setup = Awaited<ReturnType<typeof fakeProcessingRead>>
const read = (
  { client, config, snapshot }: Setup,
  options?: Parameters<typeof processingSnapshot>[3],
) => processingSnapshot(client, config, snapshot, options)
const jobOf = async (
  setup: Setup,
  { job }: { job: string },
  options?: Parameters<typeof read>[1],
) => (await read(setup, options)).jobs.find(({ id }) => id === job)!

describe('read.service', () => {
  describe('a batch’s Processing', () => {
    test('shows each lot at work in its session, and the one waiting for its own', async () => {
      const setup = await fakeProcessingRead()

      const { jobs, ...rest } = await read(setup)

      assert.deepInclude(rest, {
        batch_id: BATCH,
        capture_revision: '2',
        runner_status: 'native_unverified',
      })
      assert.notProperty(rest, 'paused')
      assert.deepEqual(
        jobs.map(({ id, state, can_cancel }) => [id, state, can_cancel]),
        [
          [FIRST.job, 'running', true],
          [SECOND.job, 'running', true],
          [THIRD.job, 'unclaimed', true],
        ],
      )
      assert.deepInclude(jobs[0], {
        attempt_id: setup.attempt,
        session_state: 'running',
        earlier_sessions: 0,
        qualification: 'native_unverified',
      })
      for (const none of ['attempt_id', 'session_state', 'continuation']) {
        assert.notProperty(jobs[2], none)
      }
    })

    test('says which lots’ sessions take a message, by what the inbox checks', async () => {
      const setup = await fakeProcessingRead()
      const eligible = async (of = setup) =>
        (await read(of)).jobs.map(({ chat_eligible: takes }) => takes)

      assert.deepEqual(await eligible(), [true, true, undefined])
      setup.facts.heldLots = [SECOND.lot]
      assert.deepEqual(await eligible(), [true, false, undefined])
      setup.facts.heldLots = []
      const [session] = setup.find('agent_session', { attempt_id: setup.attempt })
      session!.session_state = 'cancelling'
      assert.deepEqual(await eligible(), [false, false, undefined])
      session!.session_state = 'finished'
      const archived = { ...setup, snapshot: { ...setup.snapshot, archived: true as const } }
      assert.deepEqual(await eligible(archived), [false, false, undefined])
      assert.isTrue((await read(archived)).archived)
      assert.isFalse((await read(setup)).archived)
    })

    test('a lot whose Part’s photo isn’t ready is superseded, but its session takes a message', async () => {
      const part = testId('6', 1)
      const setup = await fakeProcessingRead({
        batch: {
          parts: [part],
          photos: [
            ...LOTS.map(({ lot }, index) => ({ n: index + 1, lots: [lot] })),
            { n: LOTS.length + 1, lots: [part], state: null },
          ],
        },
      })
      const lots = setup.snapshot.lots.map((lot) =>
        lot.id === FIRST.lot ? { ...lot, part_subject_id: part } : lot,
      )

      assert.deepInclude(await jobOf({ ...setup, snapshot: { ...setup.snapshot, lots } }, FIRST), {
        state: 'superseded',
        blocked_code: 'media_not_ready',
        chat_eligible: true,
      })
    })

    test('says when it is paused, and when no runner can be reached', async () => {
      const setup = await fakeProcessingRead()
      setup.facts.paused = true
      setup.config.channelSecret = ''

      assert.deepInclude(await read(setup), { paused: true, runner_status: 'unconfigured' })
    })

    test('of an archived batch is all superseded, with nothing to cancel', async () => {
      const setup = await fakeProcessingRead()
      const archived = { ...setup, snapshot: { ...setup.snapshot, archived: true as const } }

      const { jobs } = await read(archived)

      assert.deepEqual(
        jobs.map(({ state, can_cancel }) => [state, can_cancel]),
        [
          ['superseded', false],
          ['superseded', false],
          ['unclaimed', false],
        ],
      )
    })

    test('without sessions leaves out what a session’s own tables say', async () => {
      const setup = await fakeProcessingRead({ questions: [{ id: ASKED, lot: FIRST.lot }] })

      const job = await jobOf(setup, FIRST, { sessions: false })

      assert.deepEqual(job.questions, [])
      for (const none of ['session_state', 'chat_eligible', 'continuation', 'earlier_sessions']) {
        assert.notProperty(job, none)
      }
      assert.lengthOf((await jobOf(setup, FIRST)).questions, 1)
    })
  })

  describe('what a session published', () => {
    test('is shown on its lot, provisional while a question about it is open', async () => {
      const setup = await fakeProcessingRead({
        proposals: [
          { id: SHEET, lot: FIRST.lot, fields: ['quantity'] },
          { id: OTHER, lot: SECOND.lot, fields: ['identity'] },
        ],
        questions: [
          { id: ASKED, lot: FIRST.lot },
          { id: SETTLED, lot: SECOND.lot },
        ],
      })
      const shown = async (lot: typeof FIRST) =>
        (await jobOf(setup, lot)).proposals.map(({ currentness, id }) => [id, currentness])

      assert.deepEqual(await shown(FIRST), [[SHEET, { state: 'provisional' }]])
      assert.deepEqual(await shown(SECOND), [[OTHER, { state: 'current' }]])

      setup.questionState.set(ASKED, 'answered')
      assert.deepEqual(await shown(FIRST), [[SHEET, { state: 'current' }]])
    })

    test('one that breaks its contract makes the batch unreadable, as other damaged data does', async (t) => {
      captureLogs(t)
      const setup = await fakeProcessingRead({
        proposals: [{ id: SHEET, lot: FIRST.lot, fields: ['markings'], damaged: true }],
      })

      const read = await unreadableBatches().readable(BATCH, 'jobs', () => jobOf(setup, FIRST))

      assert.isUndefined(read)
    })

    test('is stale for its stale row’s reason, a broken basis or an outcome since left', async () => {
      for (const [fact, reason] of [
        ['broken', 'source_superseded'],
        ['moved', 'source_superseded'],
        ['stale', 'answer_received'],
      ] as const) {
        const setup = await fakeProcessingRead({ proposals: [{ id: SHEET, lot: FIRST.lot }] })
        const currentness = async () => (await jobOf(setup, FIRST)).proposals[0]!.currentness
        assert.deepEqual(await currentness(), { state: 'current' })

        setup.facts[fact] = [SHEET]
        assert.deepEqual(await currentness(), { state: 'stale', reason }, fact)

        setup.facts.broken = [SHEET]
        assert.deepEqual(await currentness(), { state: 'stale', reason }, 'the row’s own first')
      }
    })
  })

  describe('a lot with no attempt', () => {
    /** The first lot, let go of by its session, waiting or with its wait ended. */
    const letGo = async (state: string, proposals: Omit<FakePublished, 'lot'>[] = []) => {
      const setup = await fakeProcessingRead({
        proposals: proposals.map((proposal) => ({ ...proposal, lot: FIRST.lot })),
        questions: [{ id: ASKED, lot: FIRST.lot }],
      })
      setup.letGo(FIRST.job, state)
      return setup
    }

    test('keeps what its earlier session published', async () => {
      const setup = await letGo('unclaimed', [{ id: SHEET }])

      const { currentness, id } = (await jobOf(setup, FIRST)).proposals[0]!

      assert.deepEqual([id, currentness], [SHEET, { state: 'current' }])
    })

    test('keeps an amendment only while Match does', async () => {
      const setup = await letGo('unclaimed', [{ id: SHEET, amends: true }])
      assert.lengthOf((await jobOf(setup, FIRST)).proposals, 0)

      setup.facts.held = [SHEET]
      assert.lengthOf((await jobOf(setup, FIRST)).proposals, 1)
    })

    test('shows the newest of more outputs than a job may show, the rest being replaced', async () => {
      const ids = Array.from({ length: JOB_OUTPUTS_MAX + 1 }, (_, n) => testId('7', n + 100))
      const setup = await letGo(
        'unclaimed',
        // Each session publishes at most its own limit.
        ids.map((id, n) => ({ id, session: Math.floor(n / MAX_JOB_RESULTS) })),
      )

      const { proposals } = await jobOf(setup, FIRST)

      assert.deepEqual(
        proposals.map(({ id }) => id),
        [ids[0]],
      )
    })

    test('reads what changed only in the outputs it shows', async () => {
      const [older, first] = [testId('7', 100), testId('7', 101)]
      const patch: OutputPatchDto = [
        { op: 'set', path: ['summary'], value: 'Found the datasheet.' },
      ]
      const setup = await letGo('unclaimed', [
        { id: SHEET, kept: { from: older, patch: JSON.stringify(patch) } },
        { id: older, session: 1, kept: { from: first, patch: 'damaged' } },
        { id: first, session: 2 },
      ])
      setup.tables.processing_match!.find((row) => row.lot_id === FIRST.lot)!.identity_revision =
        '2'

      const { proposals } = await jobOf(setup, FIRST)

      assert.lengthOf(proposals, 1)
      assert.deepInclude(proposals[0], {
        id: SHEET,
        kept_from: older,
        kept_under: '1',
        patched_fields: ['summary'],
      })
    })

    test('is listed as its wait ended, with nothing to cancel, unless it is retired', async () => {
      for (const state of ['cancelled', 'superseded', 'failed'] as const) {
        const setup = await letGo(state, [{ id: SHEET }])

        const job = await jobOf(setup, FIRST)

        assert.deepInclude(job, { state, can_cancel: false })
        assert.notProperty(job, 'attempt_id')
        assert.strictEqual(
          job.blocked_code,
          state === 'failed' ? 'media_input_capacity' : undefined,
        )
        assert.deepEqual([job.proposals[0]!.id, job.questions[0]!.state], [SHEET, 'superseded'])

        const archived = { ...setup, snapshot: { ...setup.snapshot, archived: true as const } }
        assert.strictEqual((await jobOf(archived, FIRST)).state, 'superseded')
        assert.notProperty(await jobOf(archived, FIRST), 'blocked_code')
        const lots = setup.snapshot.lots.map((lot) =>
          lot.id === FIRST.lot ? { ...lot, retired: true as const } : lot,
        )
        assert.isUndefined(await jobOf({ ...setup, snapshot: { ...setup.snapshot, lots } }, FIRST))
      }
    })

    test('that never had a session is listed only when it failed', async () => {
      const setup = await fakeProcessingRead()
      setup.letGo(THIRD.job, 'cancelled')
      setup.tables.processing_attempt_lot = setup
        .find('processing_attempt_lot', {})
        .filter(({ job_id }) => job_id !== THIRD.job)

      assert.isUndefined(await jobOf(setup, THIRD))
      setup.job(THIRD.job)!.state = 'failed'
      assert.deepInclude(await jobOf(setup, THIRD), {
        state: 'failed',
        blocked_code: 'media_input_capacity',
      })
    })
  })

  describe('a question', () => {
    test('is shown with its lot, and superseded once the lot has left its session', async () => {
      const setup = await fakeProcessingRead({ questions: [{ id: ASKED, lot: FIRST.lot }] })
      const question = async () => (await jobOf(setup, FIRST)).questions[0]!

      assert.deepInclude(await question(), {
        id: ASKED,
        attempt_id: setup.attempt,
        subject_id: FIRST.lot,
        state: 'open',
        fields: ['quantity'],
        session_history: true,
      })

      setup.letGo(FIRST.job, 'unclaimed')
      assert.strictEqual((await question()).state, 'superseded')
    })

    test('too many of one job’s are refused, not cut short', async () => {
      const lot = FIRST.lot
      const questions = Array.from({ length: 101 }, (_, n) => ({ id: testId('5', n + 1), lot }))
      const most = await fakeProcessingRead({ questions: questions.slice(1) })
      assert.lengthOf((await jobOf(most, FIRST)).questions, 100)

      const setup = await fakeProcessingRead({ questions })
      await expect(read(setup)).rejects.toMatchObject({ code: 'processing_capacity' })
    })
  })

  describe('the summary', () => {
    test('counts each lot’s open questions, leaving waiting lots to their own read', async () => {
      const setup = await fakeProcessingRead({
        questions: [
          { id: ASKED, lot: FIRST.lot },
          { id: SETTLED, lot: FIRST.lot, state: 'answered' },
        ],
      })

      const { jobs, paused } = await processingSummary(setup.client, setup.config, setup.snapshot)

      assert.isFalse(paused)
      assert.deepEqual(
        jobs.map(({ id, open_questions, state }) => [id, state, open_questions]),
        [
          [FIRST.job, 'running', 1],
          [SECOND.job, 'running', 0],
        ],
      )
    })

    test('a session no longer in use has no open questions', async () => {
      const setup = await fakeProcessingRead({ questions: [{ id: ASKED, lot: FIRST.lot }] })
      const archived = { ...setup.snapshot, archived: true }

      const { jobs } = await processingSummary(setup.client, setup.config, archived)

      assert.deepEqual(
        jobs.map(({ open_questions, state }) => [state, open_questions]),
        [
          ['superseded', 0],
          ['superseded', 0],
        ],
      )
    })

    test('a lot that reads as superseded has no open questions, though its group goes on', async () => {
      const decoding: FakePhoto = { n: 3, lots: [THIRD.lot], state: null }
      const setup = await fakeProcessingRead({
        batch: { photos: [{ n: 1, lots: [FIRST.lot] }, { n: 2, lots: [SECOND.lot] }, decoding] },
        questions: [
          { id: ASKED, lot: FIRST.lot },
          { id: SETTLED, lot: SECOND.lot },
        ],
      })
      decoding.lots = [SECOND.lot, THIRD.lot]

      const { jobs } = await processingSummary(setup.client, setup.config, setup.snapshot)

      assert.deepEqual(
        jobs.map(({ id, open_questions, state }) => [id, state, open_questions]),
        [
          [FIRST.job, 'running', 1],
          [SECOND.job, 'superseded', 0],
        ],
      )
    })

    test('gives an interrupted session’s state, which says whether it can resume', async () => {
      const setup = await fakeProcessingRead()
      const states = async () =>
        (await processingSummary(setup.client, setup.config, setup.snapshot)).jobs.map(
          ({ session_state }) => session_state,
        )
      assert.deepEqual(await states(), [undefined, undefined])

      for (const { job } of [FIRST, SECOND]) {
        setup.job(job)!.state = 'interrupted'
      }
      const [session] = setup.find('agent_session', { attempt_id: setup.attempt })
      session!.session_state = 'resume_unavailable'
      assert.deepEqual(await states(), ['resume_unavailable', 'resume_unavailable'])
    })

    test('for the inbox adds up the lots still in the batch', async () => {
      const setup = await fakeProcessingRead({ questions: [{ id: ASKED, lot: FIRST.lot }] })
      const inbox = (snapshot = setup.snapshot) =>
        inboxProcessing(setup.client, setup.config, snapshot)

      assert.deepInclude(await inbox(), { open_questions: 1, active_jobs: 2 })

      const lots = setup.snapshot.lots.map((lot) =>
        lot.id === FIRST.lot ? { ...lot, retired: true as const } : lot,
      )
      assert.deepInclude(await inbox({ ...setup.snapshot, lots }), {
        open_questions: 0,
        active_jobs: 1,
      })
      setup.tables.processing_job = []
      assert.deepEqual(await inbox(), { open_questions: 0, active_jobs: 0 })
    })
  })

  test('the account’s activity is its jobs under way', async () => {
    const setup = await fakeProcessingRead()
    setup.job(SECOND.job)!.state = 'ready'

    const { jobs, truncated } = await processingActivity(setup.client, setup.config)

    assert.isFalse(truncated)
    assert.deepEqual(jobs, [
      {
        batch_id: BATCH,
        job_id: FIRST.job,
        attempt_id: setup.attempt,
        state: 'running',
        input_current: true,
      },
    ])
  })
})
