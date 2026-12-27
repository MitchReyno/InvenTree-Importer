import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, onTestFinished, test } from 'vitest'
import type { Designation } from '#/execution/designation.service.ts'
import { cancelRun } from '#/execution/authority.service.ts'
import { requestFiles, stopFiles } from '#/execution/record-files/record-file-requests.service.ts'
import { manualClock, useSystemClock, withClock } from '#test/support/clocks.ts'
import { RUN } from '#test/support/fake-executor.ts'
import { captureLogs } from '#test/support/logs.ts'
import { recordFilesRound } from '#test/support/record-files-round.ts'
import { attachRecordFiles, stopRecordFiles } from '#/review/record-files.service.ts'
import { manualRunSnapshot } from '#/review/runs.service.ts'
import {
  recordFilesPasses,
  sendNextRecordFiles,
  type FilesChild,
} from './record-files-pass.service.ts'
import { runnerLifecycle } from './runner-lifecycle.ts'
import { writerTurns } from './writer-turns.ts'

useSystemClock()

const going = () => new AbortController().signal
type Round = Awaited<ReturnType<typeof recordFilesRound>>
const send = ({ pass }: Round, changes: Partial<Round['pass']> = {}, stop = going()) =>
  sendNextRecordFiles({ ...pass, ...changes }, stop)
const latestDispatch = (round: Round) => BigInt(round.dispatches().length)
/** The operator's **Stop** or **Try again**, as its button sends it. */
async function press(round: Round, act: typeof stopRecordFiles | typeof attachRecordFiles) {
  const { revision } = await manualRunSnapshot(round.client, round.config, RUN.runId)
  const key = `${act.name} ${revision}`
  const input = { expected_run_revision: revision }
  await act(round.pool, round.config, { runId: RUN.runId, key, input })
}
const ends = ({ requests }: Round) => requests().map((row) => row.end_code ?? row.state)

/** A child that runs until it is told to stop, then ends as `ended`. */
function heldChild(ended: 'sent' | 'gave_way' = 'gave_way') {
  let resolve = (_result: { ended: typeof ended }) => {}
  const promise = new Promise<{ ended: typeof ended }>((completed) => {
    resolve = completed
  })
  let stops = 0
  return {
    stops: () => stops,
    start: async (): Promise<FilesChild> => ({
      completed: promise,
      stop: async () => {
        stops += 1
        resolve({ ended })
      },
    }),
  }
}

describe('record-files-pass.service', () => {
  test('a settled round’s files are sent once, without being asked for', async () => {
    const round = await recordFilesRound()

    assert.isTrue(await send(round))

    assert.deepEqual(ends(round), ['done'])
    assert.deepInclude(round.requests()[0], { actor_id: null, dispatch_sequence: 1n })
    assert.isTrue((await round.reasons()).every(([, reason]) => reason === null))
    assert.isAbove(round.events().length, 1)
    assert.isFalse(await send(round), 'nothing more is due')
    assert.lengthOf(round.uploads(), 2)
  })

  test('files InvenTree refuses end as failed, and are not tried again by themselves', async () => {
    const round = await recordFilesRound()
    round.faults.instead = ([method]) =>
      method === 'sendRecordFile' ? { status: 400, body: {} } : undefined

    await send(round)

    assert.deepEqual(ends(round), ['failed'])
    assert.isFalse(await send(round))
  })

  describe('nothing is sent', () => {
    test('while a dispatch waits', async () => {
      const round = await recordFilesRound()
      round.queueNext()

      assert.isFalse(await send(round))
      assert.lengthOf(round.requests(), 0)
    })

    test('for a round with a step still unknown', async () => {
      const round = await recordFilesRound({
        firstStock: 'drop',
        dispatch: { state: 'interrupted' },
      })

      await send(round)

      assert.deepEqual(ends(round), ['not_settled'])
      assert.lengthOf(round.started, 0)
    })

    test('for a cancelled round, until the operator asks', async () => {
      const round = await recordFilesRound()
      await cancelRun(round.client, RUN.runId, RUN.actorId)
      await send(round)
      assert.deepEqual(ends(round), ['cancelled'])

      await requestFiles(round.client, RUN.runId, RUN.actorId, 1n)
      await send(round)
      assert.deepEqual(ends(round), ['cancelled', 'done'])
    })

    test('for a request stopped before it was taken up', async () => {
      const round = await recordFilesRound()
      await requestFiles(round.client, RUN.runId, RUN.actorId, 1n)
      await stopFiles(round.client, RUN.runId, latestDispatch(round))

      await send(round)

      assert.deepEqual(ends(round), ['stopped'])
      assert.lengthOf(round.started, 0)
    })

    test('when every file is attached already', async () => {
      const round = await recordFilesRound()
      await send(round)
      await requestFiles(round.client, RUN.runId, RUN.actorId, 1n)

      await send(round)

      assert.deepEqual(ends(round), ['done', 'done'])
      assert.lengthOf(round.started, 1)
    })

    test('when the writer’s deployment isn’t the one designated', async () => {
      const round = await recordFilesRound()
      const checkWriter = async () => {
        throw new Error('apply_runner_profile_refused')
      }

      await send(round, { checkWriter })

      assert.deepEqual(ends(round), ['unavailable'])
      assert.lengthOf(round.started, 0)
    })
  })

  describe('a writer check that can’t pass for now', () => {
    const failing = (error: Error) => async () => {
      throw error
    }

    for (const reason of [
      'server_version_unsupported',
      'server_version_unreadable',
      'writer_identity_changed',
      'writer_identity_unreadable',
    ] as const) {
      test(`leaves the files queued and says ${reason} once, until it passes`, async () => {
        const round = await recordFilesRound()
        const read = async () =>
          (await manualRunSnapshot(round.client, round.config, RUN.runId)).record_files!
        const checkWriter = failing(new Error(reason))
        assert.notProperty(await read(), 'waiting_on')

        await expect(send(round, { checkWriter })).rejects.toThrow(reason)
        assert.deepInclude(await read(), { state: 'queued', waiting_on: reason, can_stop: true })
        assert.lengthOf(round.started, 0)

        const events = round.events().length
        await expect(send(round, { checkWriter })).rejects.toThrow(reason)
        assert.lengthOf(round.events(), events, 'the same reason moves nothing')

        await send(round)
        assert.deepInclude(await read(), { state: 'ended', ended: 'done' })
        assert.notProperty(await read(), 'waiting_on')
      })
    }

    test('is the one made before a dispatch: a server upgraded too far gets no file', async () => {
      const asked: string[] = []
      let running = { version: '1.8.0', apiVersion: 580 }
      const server = createServer(({ url }, response) => {
        asked.push(url!)
        const root = { server: 'InvenTree', ...running }
        response.setHeader('content-type', 'application/json')
        response.end(JSON.stringify(url === '/api/' ? root : { pk: 7, username: 'writer' }))
      })
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
      onTestFinished(() => void server.close())
      const designation: Designation = {
        deploymentId: testId('b', 2),
        targetId: testId('b', 3),
        contextId: testId('b', 4),
        origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        capability: 'inventree-effects/2',
        kind: 'local',
        label: 'Bench',
        writerUsername: 'writer',
        writerUserId: '7',
        apiVersion: 570,
      }
      const round = await recordFilesRound({
        routes: [
          {
            match: /from "deployment_designation" inner join/,
            reply: () => [Object.values(designation)],
          },
        ],
      })
      const config = {
        ...round.pass.config,
        profile: {
          ...round.pass.config.profile,
          kind: 'designated-inventree' as const,
          origin: designation.origin,
        },
      }
      const designated = { config, checkWriter: undefined }

      await expect(send(round, designated)).rejects.toThrow('server_version_unsupported')
      assert.deepEqual(asked, ['/api/'])
      assert.lengthOf(round.started, 0)

      running = { version: '1.7.8', apiVersion: 570 }
      await send(round, designated)
      assert.deepEqual(ends(round), ['done'])
    })

    test('because the database is lost records nothing', async () => {
      const round = await recordFilesRound()
      const checkWriter = failing(Object.assign(new Error('lost'), { code: 'ECONNREFUSED' }))

      await expect(send(round, { checkWriter })).rejects.toThrow('lost')

      assert.lengthOf(round.requests(), 0)
    })

    test('is forgotten when the operator stops the files', async () => {
      const round = await recordFilesRound()
      const checkWriter = failing(new Error('server_version_unsupported'))
      await expect(send(round, { checkWriter })).rejects.toThrow()
      await stopFiles(round.client, RUN.runId, latestDispatch(round))

      await send(round, { checkWriter })

      assert.deepInclude(round.requests()[0], { end_code: 'stopped', wait_code: null })
    })
  })

  test('a stop is taken up while InvenTree is down', async () => {
    const round = await recordFilesRound()
    await requestFiles(round.client, RUN.runId, RUN.actorId, 1n)
    await stopFiles(round.client, RUN.runId, latestDispatch(round))

    await send(round, {
      checkWriter: async () => {
        throw new Error('writer_identity_unreadable')
      },
    })

    assert.deepEqual(ends(round), ['stopped'])
  })

  test('a round cancelled during the writer check is not sent', async () => {
    const round = await recordFilesRound()

    await send(round, {
      checkWriter: () => cancelRun(round.client, RUN.runId, RUN.actorId).then(() => undefined),
    })

    assert.deepEqual(ends(round), ['cancelled'])
    assert.lengthOf(round.started, 0)
  })

  test('a round that cannot be read ends, so it does not hold up the next', async (t) => {
    const logs = captureLogs(t)
    const round = await recordFilesRound()
    round.tables.executor_approval![0]!.plan_bytes = Buffer.from('{}')

    assert.isTrue(await send(round))

    assert.deepEqual(ends(round), ['unavailable'])
    assert.include(JSON.stringify(logs), 'manual_record_files_refused')
    assert.isFalse(await send(round))
  })

  describe('a request left sending by a runner that died', () => {
    async function killed() {
      const round = await recordFilesRound()
      await send(round, {
        start: async () => {
          // The runner dies here: nothing after its claim is written.
          round.tables.manual_run![0]!.stream_id = 'gone'
          throw new Error('killed')
        },
      }).catch(() => undefined)
      const [request] = round.requests()
      Object.assign(request!, { state: 'sending', end_code: null, ended_at: null })
      round.tables.manual_run![0]!.stream_id = round.tables.ui_stream![0]!.id
      return round
    }

    test('is ended, and its files are sent only when asked', async () => {
      const round = await killed()

      await send(round)

      assert.deepEqual(ends(round), ['interrupted'])
      assert.isFalse(await send(round))
    })

    test('says nothing of a step resumed since, whose files are sent', async () => {
      const round = await killed()
      round.queueNext()
      round.dispatches()[1]!.state = 'finished'

      await send(round)
      await send(round)

      assert.deepEqual(ends(round), ['interrupted', 'done'])
      assert.strictEqual(round.requests()[1]!.dispatch_sequence, 2n)
    })
  })

  describe('files being sent stop', () => {
    test('for a dispatch, and are taken up again after it', async () => {
      const round = await recordFilesRound()
      const child = heldChild()
      const start = async () => {
        round.queueNext()
        return child.start()
      }

      await send(round, { start })

      assert.strictEqual(child.stops(), 1)
      assert.deepEqual(ends(round), ['queued'])

      round.dispatches()[1]!.state = 'finished'
      await send(round)
      assert.deepEqual(ends(round), ['done'])
      assert.strictEqual(round.requests()[0]!.dispatch_sequence, 2n)
    })

    test('for the dispatch that takes the turn, and for the runner’s own stop', async () => {
      for (const asks of ['dispatch', 'runner'] as const) {
        const round = await recordFilesRound()
        const child = heldChild()
        const turn = new AbortController()
        let stopping = false
        const start = async () => {
          if (asks === 'dispatch') {
            turn.abort()
          } else {
            stopping = true
          }
          return child.start()
        }

        await send(round, { start, stopping: () => stopping }, turn.signal)

        assert.strictEqual(child.stops(), 1)
        assert.deepEqual(ends(round), ['queued'])
      }
    })

    test('before a child is started, when they were told by then', async () => {
      for (const stop of [AbortSignal.abort(), going()]) {
        const round = await recordFilesRound()

        await send(round, { stopping: () => !stop.aborted }, stop)

        assert.lengthOf(round.started, 0)
        assert.deepEqual(ends(round), ['queued'])
      }
    })

    test('for the operator, and stay stopped', async () => {
      const round = await recordFilesRound()
      const child = heldChild()
      const start = async () => {
        await stopFiles(round.client, RUN.runId, latestDispatch(round))
        return child.start()
      }

      await send(round, { start })

      assert.deepEqual(ends(round), ['stopped'])
      assert.isFalse(await send(round))
    })
  })

  test('a request stopped after it gave way stays stopped once the dispatch has ended', async () => {
    const round = await recordFilesRound()
    await requestFiles(round.client, RUN.runId, null, 1n)
    round.queueNext().state = 'finished'
    await stopFiles(round.client, RUN.runId, latestDispatch(round))

    await send(round)

    assert.deepEqual(ends(round), ['stopped'])
    assert.isFalse(await send(round))
  })

  describe('a step resumed after a stop still gets its files', () => {
    test('when the files hadn’t been taken up', async () => {
      const round = await recordFilesRound()
      await press(round, stopRecordFiles)
      round.queueNext().state = 'finished'

      await send(round)
      assert.deepEqual(ends(round), ['stopped'])
      await send(round)

      assert.deepEqual(ends(round), ['stopped', 'done'])
      assert.isFalse(await send(round))
    })

    test('unless the operator stops those as well', async () => {
      const round = await recordFilesRound()
      await press(round, stopRecordFiles)
      const next = round.queueNext()
      const read = async () =>
        (await manualRunSnapshot(round.client, round.config, RUN.runId)).record_files!
      assert.deepInclude(await read(), { state: 'waiting', can_stop: true })
      await press(round, stopRecordFiles)
      assert.isFalse((await read()).can_stop)
      next.state = 'finished'

      await send(round)

      assert.deepEqual(ends(round), ['stopped'])
      assert.isFalse(await send(round))
      assert.lengthOf(round.started, 0)
    })

    /** Sends the round's files, with `land` once the last is sent and before its request ends. */
    async function sendWith(round: Round, land: () => Promise<unknown>) {
      const start: NonNullable<Round['pass']['start']> = async (input) => {
        const child = await round.pass.start!(input)
        await child.completed
        await land()
        return child
      }
      await send(round, { start })
    }

    test('unless it was stopped as the last file was sent', async () => {
      const round = await recordFilesRound()
      await sendWith(round, async () => {
        round.queueNext()
        await press(round, stopRecordFiles)
      })
      round.dispatches()[1]!.state = 'finished'

      assert.isFalse(await send(round))
      assert.deepEqual(ends(round), ['stopped'])
    })

    test('and what was sent before it says nothing of it, with the stop taken back since', async () => {
      const round = await recordFilesRound()
      await sendWith(round, async () => {
        const next = round.queueNext()
        await cancelRun(round.client, RUN.runId, RUN.actorId)
        await stopFiles(round.client, RUN.runId, latestDispatch(round))
        // The runner settles a revoked dispatch whatever is being sent.
        next.state = 'finished'
        await press(round, attachRecordFiles)
      })

      assert.deepEqual(ends(round), ['done'])
      assert.deepInclude(round.requests()[0], { dispatch_sequence: 1n })
    })
  })

  for (const before of ['sending', 'queued', 'unasked'] as const) {
    test(`Try again after a cancellation sends files that were ${before}`, async () => {
      const round = await recordFilesRound()
      const cancelAndAsk = async () => {
        // As the cancel command does for a round that isn't complete.
        await cancelRun(round.client, RUN.runId, RUN.actorId)
        await stopFiles(round.client, RUN.runId, latestDispatch(round))
        const { revision } = await manualRunSnapshot(round.client, round.config, RUN.runId)
        await attachRecordFiles(round.pool, round.config, {
          runId: RUN.runId,
          key: 'again',
          input: { expected_run_revision: revision },
        })
      }
      if (before === 'sending') {
        const child = heldChild()
        // The stop is taken back before the child has ended, so the request goes back to the queue.
        const turn = new AbortController()
        const start = async () => {
          await cancelAndAsk()
          turn.abort()
          return child.start()
        }
        await send(round, { start }, turn.signal)
      } else {
        if (before === 'queued') {
          await requestFiles(round.client, RUN.runId, null, 1n)
        }
        await cancelAndAsk()
      }

      await send(round)

      assert.deepEqual(ends(round), ['done'])
      assert.strictEqual(round.requests()[0]!.actor_id, RUN.actorId)
    })
  }

  test('a child that ends without a result leaves the round to be asked for again', async () => {
    const round = await recordFilesRound()
    const start = async (): Promise<FilesChild> => ({
      completed: Promise.reject(new Error('apply_interrupted_inspect_original_run')),
      stop: async () => undefined,
    })

    await send(round, { start })

    assert.deepEqual(ends(round), ['interrupted'])
  })

  describe('the runner’s passes', () => {
    /** Runs one tick and waits for whatever it started. */
    async function tick(round: Round, changes: Partial<Round['pass']> = {}) {
      const lifecycle = runnerLifecycle()
      recordFilesPasses(writerTurns(), lifecycle, { ...round.pass, ...changes }).next()
      await lifecycle.settled()
    }

    test('send files in the background, unless it only verifies or is stopping', async () => {
      const round = await recordFilesRound()

      await tick(round, { config: { ...round.pass.config, verifyOnly: true } })
      await tick(round, { stopping: () => true })
      assert.lengthOf(round.requests(), 0)

      await tick(round)
      assert.deepEqual(ends(round), ['done'])
    })

    test('wait longer after each pass that fails, and start again with one that doesn’t', async () => {
      const round = await recordFilesRound()
      const clock = manualClock()
      const lifecycle = runnerLifecycle()
      let checks = 0
      const pass = recordFilesPasses(writerTurns(), lifecycle, {
        ...round.pass,
        checkWriter: async () => {
          checks += 1
          throw new Error('writer_identity_unreadable')
        },
      })
      const checksAfter = async (ms: number) => {
        clock.advance(ms)
        pass.next()
        await lifecycle.settled()
        return checks
      }

      await withClock(clock.clock, async () => {
        assert.strictEqual(await checksAfter(0), 1)
        assert.strictEqual(await checksAfter(1_999), 1)
        assert.strictEqual(await checksAfter(1), 2)
        assert.strictEqual(await checksAfter(3_999), 2)
        assert.strictEqual(await checksAfter(1), 3)

        // A pass that only finds a dispatch waiting has read the queue, so the waits start again.
        const next = round.queueNext()
        assert.strictEqual(await checksAfter(8_000), 3)
        next.state = 'finished'
        assert.strictEqual(await checksAfter(0), 4)
        assert.strictEqual(await checksAfter(2_000), 5)
      })
      assert.deepEqual(ends(round), ['queued'])
    })

    test('look again at once when a dispatch passes the same check, and not when it fails', async () => {
      const round = await recordFilesRound()
      const clock = manualClock()
      const lifecycle = runnerLifecycle()
      let down = true
      const passes = recordFilesPasses(writerTurns(), lifecycle, {
        ...round.pass,
        checkWriter: async () => {
          if (down) {
            throw new Error('server_version_unreadable')
          }
        },
      })
      const next = async () => {
        passes.next()
        await lifecycle.settled()
        return ends(round)
      }

      await withClock(clock.clock, async () => {
        assert.deepEqual(await next(), ['queued'])
        await expect(passes.checkForDispatch()).rejects.toThrow('server_version_unreadable')
        down = false
        assert.deepEqual(await next(), ['queued'], 'it still waits')

        await passes.checkForDispatch()

        assert.deepEqual(await next(), ['done'])
      })
    })

    test('report a pass that fails, and leave the runner going', async (t) => {
      const logs = captureLogs(t)
      const round = await recordFilesRound()
      const pool = {
        connect: async () => {
          throw Object.assign(new Error('lost'), { code: 'ECONNREFUSED' })
        },
        query: async () => {
          throw Object.assign(new Error('lost'), { code: 'ECONNREFUSED' })
        },
      } as unknown as Round['pool']

      await expect(tick(round, { pool })).resolves.toBeUndefined()

      assert.include(JSON.stringify(logs), 'manual_record_files_pass_failed')
    })
  })
})
