import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import {
  endRequest,
  requestFiles,
  stopFiles,
  takeUpRequest,
} from '#/execution/record-files/record-file-requests.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { RUN } from '#test/support/fake-executor.ts'
import { onCreate } from '#test/support/fake-inventory.ts'
import { fakeManualRun } from '#test/support/fake-manual-run.ts'
import { recordFilesRound } from '#test/support/record-files-round.ts'
import { manualRunSnapshot } from './runs.service.ts'
import { sendNextRecordFiles } from './runner/record-files-pass.service.ts'

useSystemClock()

type Round = Awaited<ReturnType<typeof recordFilesRound>>
const read = async ({ client, config }: Pick<Round, 'client' | 'config'>) =>
  (await manualRunSnapshot(client, config, RUN.runId)).record_files
const send = ({ pass }: Round) => sendNextRecordFiles(pass, new AbortController().signal)

describe('record-files-read.service', () => {
  test('a plan without provenance files says nothing of them', async () => {
    assert.isUndefined(await read(fakeManualRun()))
  })

  test('files wait for the round, then for the runner, and then say what is attached', async () => {
    const round = await recordFilesRound({ dispatch: { state: 'running' } })
    assert.deepInclude(await read(round), { state: 'waiting', ended: null, can_attach: false })

    round.dispatches()[0]!.state = 'finished'
    const queued = await read(round)
    assert.deepInclude(queued, { state: 'queued', total: 2, attached: 0, can_stop: true })
    assert.deepEqual(
      queued!.unattached.map(({ model, reason }) => [model, reason]),
      [
        ['stockitem', 'not_sent'],
        ['stockitem', 'not_sent'],
      ],
    )

    await send(round)
    assert.deepEqual(await read(round), {
      state: 'ended',
      ended: 'done',
      total: 2,
      attached: 2,
      unattached: [],
      can_attach: false,
      can_stop: false,
    })
  })

  test('a round with an unknown step has no files yet', async () => {
    const round = await recordFilesRound({
      instead: onCreate('create_stock', 'drop'),
      dispatch: { state: 'interrupted' },
    })

    assert.deepInclude(await read(round), { state: 'waiting', total: 0, can_attach: false })
  })

  test('a request says whether it waits, sends, stops or has ended', async () => {
    const round = await recordFilesRound()
    const id = await requestFiles(round.client, RUN.runId, null, 1n)
    assert.deepInclude(await read(round), { state: 'queued', can_stop: true })
    await takeUpRequest(round.client, id, 1n)
    assert.deepInclude(await read(round), { state: 'sending', can_stop: true })
    await stopFiles(round.client, RUN.runId, 1n)
    assert.deepInclude(await read(round), { state: 'stopping', can_stop: false })
    await endRequest(round.client, id, 'stopped')
    assert.deepInclude(await read(round), { state: 'ended', ended: 'stopped', can_attach: true })
  })

  test('a later dispatch of the round is due its own files', async () => {
    const round = await recordFilesRound()
    await send(round)

    round.queueNext().state = 'finished'

    assert.deepInclude(await read(round), { state: 'queued', ended: null })
  })

  test('files left by a deployment this app no longer uses can’t be sent', async () => {
    const round = await recordFilesRound()
    round.faults.instead = ([method]) =>
      method === 'sendRecordFile' ? { status: 400, body: {} } : undefined
    await send(round)
    assert.deepInclude(await read(round), { ended: 'failed', can_attach: true })

    const config = { ...round.config, deploymentId: testId('b', 9) }

    assert.deepInclude(await read({ ...round, config }), {
      ended: 'unavailable',
      can_attach: false,
    })
  })
})
