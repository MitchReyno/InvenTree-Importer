import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { RUN } from '#test/support/fake-executor.ts'
import { fakeManualRun } from '#test/support/fake-manual-run.ts'
import { ACCEPTED, refusedFiles } from '#test/support/record-files-commands.ts'
import { recordFilesRound } from '#test/support/record-files-round.ts'
import { attachRecordFiles, stopRecordFiles } from './record-files.service.ts'
import { manualRunSnapshot } from './runs.service.ts'
import { sendNextRecordFiles } from './runner/record-files-pass.service.ts'

useSystemClock()

describe('record-files.service', () => {
  test('asks once for the files left, however often it is pressed', async () => {
    const { attach, requests, read, events } = await refusedFiles()
    const before = events().length

    assert.deepEqual(await attach(), ACCEPTED)
    assert.deepEqual(await attach('another', 'stale'), ACCEPTED, 'they are already asked for')

    assert.lengthOf(requests(), 2)
    assert.deepInclude(requests()[1], { actor_id: RUN.actorId, state: 'queued' })
    assert.strictEqual((await read()).record_files!.state, 'queued')
    assert.lengthOf(events(), before + 1)
  })

  test('is refused on another revision, or with no file left to send', async () => {
    const { attach, faults, pass, requests } = await refusedFiles()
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
    const { attach, command, config, pool, requests } = await refusedFiles()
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

  test('a request left by another deployment takes neither command', async () => {
    const { attach, command, config, pool, requests } = await refusedFiles()
    await attach()
    const elsewhere = { ...config, deploymentId: testId('b', 9) }

    await expect(attachRecordFiles(pool, elsewhere, await command('again'))).rejects.toMatchObject({
      code: 'record_files_not_offered',
    })
    await stopRecordFiles(pool, elsewhere, await command('stop'))

    assert.lengthOf(requests(), 2)
    assert.deepInclude(requests()[1], { state: 'queued', stop_requested: false })
  })
})
