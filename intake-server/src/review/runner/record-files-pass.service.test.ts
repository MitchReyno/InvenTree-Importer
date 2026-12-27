import { assert, describe, expect, test } from 'vitest'
import { cancelRun } from '#/execution/authority.service.ts'
import { requestFiles, stopFiles } from '#/execution/record-files/record-file-requests.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { RUN } from '#test/support/fake-executor.ts'
import { captureLogs } from '#test/support/logs.ts'
import { onCreate } from '#test/support/fake-inventory.ts'
import { recordFilesRound } from '#test/support/record-files-round.ts'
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
        instead: onCreate('create_stock', 'drop'),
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
      await stopFiles(round.client, RUN.runId)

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

    test('when the writer is refused', async () => {
      const round = await recordFilesRound()
      const checkWriter = async () => {
        throw new Error('writer_identity_refused')
      }

      await send(round, { checkWriter })

      assert.deepEqual(ends(round), ['unavailable'])
      assert.lengthOf(round.started, 0)
    })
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

  test('a request left sending by a runner that died is ended, and sent only when asked', async () => {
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

    await send(round)

    assert.deepEqual(ends(round), ['interrupted'])
    assert.isFalse(await send(round))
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
      for (const stop of [AbortSignal.abort(), going()]) {
        const round = await recordFilesRound()
        const child = heldChild()

        await send(round, { start: child.start, stopping: () => !stop.aborted }, stop)

        assert.strictEqual(child.stops(), 1)
        assert.deepEqual(ends(round), ['queued'])
      }
    })

    test('for the operator, and stay stopped', async () => {
      const round = await recordFilesRound()
      const child = heldChild()
      const start = async () => {
        await stopFiles(round.client, RUN.runId)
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
    await stopFiles(round.client, RUN.runId)

    await send(round)

    assert.deepEqual(ends(round), ['stopped'])
    assert.isFalse(await send(round))
  })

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
      recordFilesPasses(writerTurns(), lifecycle, { ...round.pass, ...changes })()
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
