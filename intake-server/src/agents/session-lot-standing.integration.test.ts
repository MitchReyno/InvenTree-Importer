import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  READ_LEVEL_HEADER,
  type AgentSessionListDto,
  type HeaderWorkDto,
  type ProcessingSnapshotDto,
  type SessionGroupLotDto,
  type SessionHistoryDto,
} from '@invimport/contracts'
import { jobRevision, setArchived } from '#test/support/continuation.ts'
import {
  arrangeGroup,
  captureReads,
  crashGroupToLimit,
  headerApp,
  type GroupOutcome,
} from '#test/support/group-sessions.ts'
import { checkSessionFixture } from '#test/support/session-fixture-check.ts'
import { clientLevel } from '#test/support/client-level.ts'
import { beforeCrashIssues } from '#test/support/read-level-schemas.ts'
import { captureInTransaction } from '#/capture/repository.ts'
import { processingSummary } from '#/processing/read.ts'
import { describe } from 'node:test'

describe('session-lot-standing', () => {
  /**
   * A group lot's standing in its session (Match holds it, it has left, or the session reads it),
   * read through every outcome a group's session can have while the lot stays in it. Each read of the
   * lot (the Processing read the snapshot's session list is built from, the Agents list and the
   * history) gives the same standing, so the frontend's pills agree (`CapturedSessionSurfaces`
   * renders them from the fixtures written here); and no session's standing lands on a job that
   * isn't interrupted itself. Each outcome is read in a live batch and again once the batch is
   * archived, where Processing reads every job as superseded but a lot that left still left the way
   * its membership records.
   */
  const OUTCOMES = {
    'crash-limited': 'interrupted',
    resume_unavailable: 'resume_unavailable',
    'interrupted, resumable': 'interrupted',
    active: 'asking',
  } as const satisfies Record<string, GroupOutcome>

  /** The group's lots, by position once pinned by label: one the session reads, one cancelled, one held. */
  const VIEWERS = [
    { position: 0, standing: 'reading', membership: 'active', held: false },
    { position: 1, standing: 'departed', membership: 'cancelled', held: false },
    { position: 2, standing: 'held', membership: 'active', held: true },
  ] as const

  const fixtureName = (outcome: keyof typeof OUTCOMES, archived: boolean) =>
    `group-standing-${outcome.replace(', resumable', '').replace('-', '_')}${archived ? '-archived' : ''}`

  const CASES = (Object.entries(OUTCOMES) as [keyof typeof OUTCOMES, GroupOutcome][]).flatMap(
    ([outcome, ending]) => [false, true].map((archived) => ({ outcome, ending, archived })),
  )

  for (const { outcome: named, ending, archived } of CASES) {
    const outcome = `${named}${archived ? ', archived batch' : ''}`
    test(`a group lot reads one standing from every view when its session is ${outcome}`, async (t) => {
      const crashes = named === 'crash-limited'
      const { batch, runner, members, attemptId } = await arrangeGroup(
        t,
        {
          outcome: ending,
          held: [2],
          // A crash-limited group's lot is cancelled after the crashes, so no departure notice
          // joins the message each crashed turn takes.
          left: crashes ? null : 1,
          viewer: 0,
          edited: [],
          paused: false,
          archived: false,
        },
        { pinned: true },
      )
      const { fixture, batchId } = batch
      if (crashes) {
        await crashGroupToLimit(batch, runner, attemptId, members[0].job_id)
        const leaving = members[1].job_id
        const cancelled = await fixture.http(
          `/batches/${batchId}/processing/${leaving}/cancellation`,
          { expected_revision: await jobRevision(fixture, leaving), attempt_id: attemptId },
        )
        assert.equal(cancelled.status, 200, JSON.stringify(cancelled.value))
      }
      // Archived last, once the group has its outcome: an archived batch runs no turn.
      if (archived) {
        await setArchived(fixture, batchId, true)
      }

      const snapshot = (await fixture.http(`/batches/${batchId}/processing`))
        .value as ProcessingSnapshotDto
      const list = (await fixture.http(`/agent-sessions?batch_id=${batchId}`))
        .value as AgentSessionListDto
      const row = list.sessions.find((session) => session.attempt_id === attemptId)
      assert.ok(row?.lots, `${outcome}: the Agents list lists the group's lots`)
      const groupJobs = members.map((member) => member.job_id)
      assert.deepEqual(row.lots.map((lot) => lot.job_id).sort(), [...groupJobs].sort(), outcome)

      for (const viewer of VIEWERS) {
        const label = `${outcome} session, ${viewer.standing} lot`
        const jobId = members[viewer.position].job_id
        const expected = viewer.standing === 'reading' ? undefined : viewer.standing
        const job = snapshot.jobs.find((item) => item.id === jobId)
        assert.ok(job?.continuation, `${label}: the Processing read gives a continuation`)
        assert.equal(job.attempt_id, attemptId, label)
        const listed: SessionGroupLotDto = row.lots.find((lot) => lot.job_id === jobId)!
        const history = (
          await fixture.http(
            `/batches/${batchId}/processing/${jobId}/history?attempt_id=${attemptId}`,
          )
        ).value as SessionHistoryDto
        const shown = history.session.attempts.find((attempt) => attempt.id === attemptId)
        const inHistory = shown?.lots?.find((lot) => lot.job_id === jobId)
        assert.ok(inHistory, `${label}: the history lists the lot`)

        // The lot's own facts, as the Agents list and the history give them, are the arrangement's.
        const lotReads: [string, SessionGroupLotDto][] = [
          ['Agents list', listed],
          ['history', inHistory],
        ]
        for (const [read, lot] of lotReads) {
          assert.equal(lot.membership, viewer.membership, `${label}: ${read} membership`)
          assert.equal(lot.held, viewer.held, `${label}: ${read} held`)
        }
        // Every read's continuation gives the lot the same standing, the Processing read's included.
        assert.equal(job.continuation.lot?.standing, expected, `${label}: Processing read`)
        assert.deepEqual(listed.continuation, job.continuation, `${label}: Agents list`)
        assert.deepEqual(inHistory.continuation, job.continuation, `${label}: history's lot`)
        assert.deepEqual(shown?.continuation, job.continuation, `${label}: history`)
        // A lot that left reads how it left in every view, from its membership, whatever its job
        // reads now: the Processing read shows an archived batch's jobs as superseded.
        assert.equal(
          job.continuation.lot?.departure,
          viewer.standing === 'departed' ? viewer.membership : undefined,
          `${label}: how it left`,
        )
        if (viewer.standing === 'departed') {
          assert.equal(job.state, archived ? 'superseded' : 'cancelled', label)
        }
      }

      // Tabs at read levels 1 and 2 (as shipped on main) read the departed lot without how it left,
      // which they don't know, and their schemas take each read.
      const departedJob = members[1].job_id
      const olderReads = [
        ['AgentSessionList', `/agent-sessions?batch_id=${batchId}`],
        ['ProcessingSnapshot', `/batches/${batchId}/processing`],
        [
          'SessionHistory',
          `/batches/${batchId}/processing/${departedJob}/history?attempt_id=${attemptId}`,
        ],
      ] as const
      for (const [name, path] of olderReads) {
        for (const level of ['1', '2']) {
          const older = await fixture.http(path, undefined, undefined, {
            ...clientLevel,
            [READ_LEVEL_HEADER]: level,
          })
          assert.equal(older.status, 200, `${outcome}: ${name} at level ${level}`)
          assert.deepEqual(
            beforeCrashIssues(name, older.value),
            [],
            `${outcome}: ${name} at ${level}`,
          )
          const text = JSON.stringify(older.value)
          assert.ok(text.includes('"standing":"departed"'), `${outcome}: ${name} at level ${level}`)
          assert.ok(!text.includes('"departure"'), `${outcome}: ${name} at level ${level}`)
        }
      }

      // No session's standing lands on a job that isn't interrupted itself: in the summary the
      // header and the step counts read, or in the header at any read level.
      const client = await fixture.db.pool.connect()
      let summary: Awaited<ReturnType<typeof processingSummary>>
      try {
        const capture = await captureInTransaction(client, fixture.config, batchId)
        summary = await processingSummary(client, fixture.config, capture.snapshot)
      } finally {
        client.release()
      }
      const app = headerApp(t, fixture)
      const states = new Map<string, string>()
      for (const jobId of groupJobs) {
        const label = `${outcome} session, job ${groupJobs.indexOf(jobId)}`
        const job = summary.jobs.find((item) => item.id === jobId)
        assert.ok(job, `${label}: the summary lists the job`)
        states.set(jobId, job.state)
        if (job.state !== 'interrupted') {
          assert.equal(job.session_state, undefined, `${label} (${job.state}): session state`)
          assert.equal(job.continuation, undefined, `${label} (${job.state}): continuation`)
        }
      }
      assert.equal(states.get(members[1].job_id), archived ? 'superseded' : 'cancelled', outcome)
      for (const level of [0, 1, 2, 3]) {
        const response = await app.inject({
          method: 'GET',
          url: `/api/v1/header-work?batch_id=${batchId}`,
          headers: {
            host: '127.0.0.1:4333',
            ...(level === 0 ? {} : { [READ_LEVEL_HEADER]: String(level) }),
          },
        })
        assert.equal(response.statusCode, 200, response.body)
        const read = response.json() as HeaderWorkDto
        for (const jobId of groupJobs) {
          const label = `${outcome} session, job ${groupJobs.indexOf(jobId)}, level ${level}`
          const item = read.work.find((entry) => entry.kind === 'processing' && entry.id === jobId)
          assert.ok(item?.kind === 'processing', `${label}: the open batch lists the job`)
          if (states.get(jobId) !== 'interrupted') {
            assert.equal(item.state, states.get(jobId), label)
            assert.equal(item.resume_unavailable, undefined, label)
          }
        }
      }

      await checkSessionFixture(
        fixtureName(named, archived),
        await captureReads(fixture, batchId, attemptId, members[0].job_id, {
          cancelled: members[1].job_id,
          held: members[2].job_id,
        }),
      )
    })
  }
})
