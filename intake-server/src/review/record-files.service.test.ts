import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { cancelRun } from '#/execution/authority.service.ts'
import { requestFiles } from '#/execution/record-files/record-file-requests.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { RUN } from '#test/support/fake-executor.ts'
import { fakeManualRun } from '#test/support/fake-manual-run.ts'
import { recordFilesRound } from '#test/support/record-files-round.ts'
import { attachRecordFiles, stopRecordFiles } from './record-files.service.ts'
import { manualRunSnapshot } from './runs.service.ts'
import { sendNextRecordFiles } from './runner/record-files-pass.service.ts'

useSystemClock()

const ACCEPTED = {
  run_id: RUN.runId,
  approval_id: RUN.approvalId,
  preparation_id: RUN.preparationId,
}

/** A round whose files InvenTree refused, so that they can be asked for again. */
async function refused() {
  const round = await recordFilesRound()
  round.faults.instead = ([method]) =>
    method === 'sendRecordFile' ? { status: 400, body: {} } : undefined
  await sendNextRecordFiles(round.pass, new AbortController().signal)
  const read = () => manualRunSnapshot(round.client, round.config, RUN.runId)
  const command = async (key: string, revision?: string) => ({
    runId: RUN.runId,
    key,
    input: { expected_run_revision: revision ?? (await read()).revision },
  })
  return {
    ...round,
    read,
    command,
    attach: async (key = 'key', revision?: string, access?: () => Promise<void>) =>
      attachRecordFiles(round.pool, round.config, await command(key, revision), access),
    stop: async (key = 'stop', revision?: string) =>
      stopRecordFiles(round.pool, round.config, await command(key, revision)),
  }
}

describe('record-files.service', () => {
  test('asks once for the files left, however often it is pressed', async () => {
    const { attach, requests, read, events } = await refused()
    const before = events().length

    assert.deepEqual(await attach(), ACCEPTED)
    assert.deepEqual(await attach('another', 'stale'), ACCEPTED, 'they are already asked for')

    assert.lengthOf(requests(), 2)
    assert.deepInclude(requests()[1], { actor_id: RUN.actorId, state: 'queued' })
    assert.strictEqual((await read()).record_files!.state, 'queued')
    assert.lengthOf(events(), before + 1)
  })

  test('is refused on another revision, or with no file left to send', async () => {
    const { attach, faults, pass, requests } = await refused()
    await expect(attach('key', 'stale')).rejects.toMatchObject({ code: 'revision_conflict' })
    assert.lengthOf(requests(), 1)

    faults.instead = () => undefined
    await attach()
    await sendNextRecordFiles(pass, new AbortController().signal)
    await expect(attach('again')).rejects.toMatchObject({ code: 'record_files_not_offered' })
  })

  test('is refused for a plan without provenance files', async () => {
    const run = fakeManualRun()
    const command = { runId: RUN.runId, key: 'key', input: { expected_run_revision: '1' } }

    await expect(attachRecordFiles(run.pool, run.config, command)).rejects.toMatchObject({
      code: 'record_files_not_offered',
    })
  })

  test('needs a deployment and access that was just checked', async () => {
    const { attach, command, config, pool, requests } = await refused()
    const denied = async () => {
      throw new Error('denied')
    }

    await expect(attach('key', undefined, denied)).rejects.toThrow('denied')
    await expect(
      attachRecordFiles(
        pool,
        { ...config, deploymentId: undefined } as never,
        await command('key'),
        async () => undefined,
      ),
    ).rejects.toMatchObject({ code: 'run_writes_unavailable' })
    assert.lengthOf(requests(), 1)
  })

  test('a stop is kept for the runner, and Try again takes it back', async () => {
    const { attach, read, requests, stop } = await refused()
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
    const { attach, queueNext, requests, stop } = await refused()
    await attach()
    await stop()
    queueNext()

    await expect(attach('waiting')).rejects.toMatchObject({ code: 'record_files_not_offered' })
    assert.isTrue(requests()[1]!.stop_requested)
  })

  test('asking for files the runner has yet to ask for makes the request the operator’s', async () => {
    const round = await recordFilesRound()
    const { revision } = await manualRunSnapshot(round.client, round.config, RUN.runId)

    await attachRecordFiles(round.pool, round.config, {
      runId: RUN.runId,
      key: 'early',
      input: { expected_run_revision: revision },
    })

    assert.lengthOf(round.requests(), 1)
    assert.strictEqual(round.requests()[0]!.actor_id, RUN.actorId)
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

  test('a request left by another deployment takes neither command', async () => {
    const { attach, command, config, pool, requests } = await refused()
    await attach()
    const elsewhere = { ...config, deploymentId: testId('b', 9) }

    await expect(attachRecordFiles(pool, elsewhere, await command('again'))).rejects.toMatchObject({
      code: 'record_files_not_offered',
    })
    await stopRecordFiles(pool, elsewhere, await command('stop'))

    assert.lengthOf(requests(), 2)
    assert.deepInclude(requests()[1], { state: 'queued', stop_requested: false })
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
    const { client, requests, stop, tables } = await refused()
    await requestFiles(client, RUN.runId, RUN.actorId, 1n)
    tables.executor_record_file_request![1]!.state = 'sending'

    await stop()

    assert.isTrue(requests()[1]!.stop_requested)
  })
})
