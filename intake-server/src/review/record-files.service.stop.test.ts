import { assert, describe, expect, test } from 'vitest'
import { cancelRun } from '#/execution/authority.service.ts'
import { requestFiles } from '#/execution/record-files/record-file-requests.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { RUN } from '#test/support/fake-executor.ts'
import { ACCEPTED, refusedFiles } from '#test/support/record-files-commands.ts'
import { recordFilesRound } from '#test/support/record-files-round.ts'
import { attachRecordFiles, stopRecordFiles } from './record-files.service.ts'
import { manualRunSnapshot } from './runs.service.ts'
import { sendNextRecordFiles } from './runner/record-files-pass.service.ts'

useSystemClock()

describe('record-files.service', () => {
  test('a stop is kept for the runner, and Try again takes it back', async () => {
    const { attach, read, requests, stop } = await refusedFiles()
    assert.deepEqual(await stop(), ACCEPTED, 'nothing is being sent')
    assert.lengthOf(requests(), 1)

    await attach()
    await expect(stop('late', 'stale')).rejects.toMatchObject({ code: 'revision_conflict' })
    await stop('one')
    await stop('two', 'stale')
    assert.deepInclude((await read()).record_files, { state: 'stopping', can_stop: false })

    await attach('three')
    assert.deepInclude((await read()).record_files, { state: 'queued', can_stop: true })
    assert.lengthOf(requests(), 2)
    assert.strictEqual(requests()[1]!.actor_id, RUN.actorId)
  })

  test('files stopped while a dispatch waits are not promised', async () => {
    const { attach, queueNext, requests, stop } = await refusedFiles()
    await attach()
    await stop()
    queueNext()

    await expect(attach('waiting')).rejects.toMatchObject({ code: 'record_files_not_offered' })
    assert.isTrue(requests()[1]!.stop_requested)
  })

  test('a cancelled round’s files are asked for before the runner has looked at it', async () => {
    const round = await recordFilesRound()
    await cancelRun(round.client, RUN.runId, RUN.actorId)
    const { revision } = await manualRunSnapshot(round.client, round.config, RUN.runId)
    const command = { runId: RUN.runId, input: { expected_run_revision: revision } }

    await stopRecordFiles(round.pool, round.config, { ...command, key: 'stop' })
    assert.lengthOf(round.requests(), 0, 'nothing is to be sent, so nothing is stopped')

    await attachRecordFiles(round.pool, round.config, { ...command, key: 'attach' })
    await sendNextRecordFiles(round.pass, new AbortController().signal)
    assert.strictEqual(round.requests()[0]!.end_code, 'done')
    assert.lengthOf(round.uploads(), 2)
  })

  test('a stop reaches files the runner has not asked for yet', async () => {
    const round = await recordFilesRound()
    const { revision } = await manualRunSnapshot(round.client, round.config, RUN.runId)

    await stopRecordFiles(round.pool, round.config, {
      runId: RUN.runId,
      key: 'stop',
      input: { expected_run_revision: revision },
    })
    await sendNextRecordFiles(round.pass, new AbortController().signal)

    assert.lengthOf(round.requests(), 1)
    assert.strictEqual(round.requests()[0]!.end_code, 'stopped')
    assert.lengthOf(round.uploads(), 0)
  })

  test('a stop reaches files that are being sent', async () => {
    const { client, requests, stop, tables } = await refusedFiles()
    await requestFiles(client, RUN.runId, RUN.actorId, 1n)
    tables.executor_record_file_request![1]!.state = 'sending'

    await stop()

    assert.isTrue(requests()[1]!.stop_requested)
  })
})
