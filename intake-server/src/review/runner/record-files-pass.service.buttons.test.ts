import { assert, describe, test } from 'vitest'
import { cancelRun } from '#/execution/authority.service.ts'
import { requestFiles, stopFiles } from '#/execution/record-files/record-file-requests.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { RUN } from '#test/support/fake-executor.ts'
import {
  ends,
  heldChild,
  latestDispatch,
  recordFilesRound,
  sendRoundFiles,
  type FilesRound,
} from '#test/support/record-files-round.ts'
import { attachRecordFiles, stopRecordFiles } from '#/review/record-files.service.ts'
import { manualRunSnapshot } from '#/review/runs.service.ts'

useSystemClock()

/** The operator's **Stop** or **Try again**, as its button sends it. */
async function press(round: FilesRound, act: typeof stopRecordFiles | typeof attachRecordFiles) {
  const { revision } = await manualRunSnapshot(round.client, round.config, RUN.runId)
  const key = `${act.name} ${revision}`
  const input = { expected_run_revision: revision }
  await act(round.pool, round.config, { runId: RUN.runId, key, input })
}

describe('record-files-pass.service', () => {
  describe('a step resumed after a stop still gets its files', () => {
    test('when the files hadn’t been taken up', async () => {
      const round = await recordFilesRound()
      await press(round, stopRecordFiles)
      round.queueNext().state = 'finished'

      await sendRoundFiles(round)
      assert.deepEqual(ends(round), ['stopped'])
      await sendRoundFiles(round)

      assert.deepEqual(ends(round), ['stopped', 'done'])
      assert.isFalse(await sendRoundFiles(round))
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

      await sendRoundFiles(round)

      assert.deepEqual(ends(round), ['stopped'])
      assert.isFalse(await sendRoundFiles(round))
      assert.lengthOf(round.started, 0)
    })

    /** Sends the round's files, with `land` once the last is sent and before its request ends. */
    async function sendWith(round: FilesRound, land: () => Promise<unknown>) {
      const start: NonNullable<FilesRound['pass']['start']> = async (input) => {
        const child = await round.pass.start!(input)
        await child.completed
        await land()
        return child
      }
      await sendRoundFiles(round, { start })
    }

    test('unless it was stopped as the last file was sent', async () => {
      const round = await recordFilesRound()
      await sendWith(round, async () => {
        round.queueNext()
        await press(round, stopRecordFiles)
      })
      round.dispatches()[1]!.state = 'finished'

      assert.isFalse(await sendRoundFiles(round))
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
        await sendRoundFiles(round, { start }, turn.signal)
      } else {
        if (before === 'queued') {
          await requestFiles(round.client, RUN.runId, null, 1n)
        }
        await cancelAndAsk()
      }

      await sendRoundFiles(round)

      assert.deepEqual(ends(round), ['done'])
      assert.strictEqual(round.requests()[0]!.actor_id, RUN.actorId)
    })
  }
})
