import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { cancelRun } from '#/execution/authority.service.ts'
import {
  endRequest,
  noteWait,
  requestFiles,
  stopFiles,
  takeUpRequest,
} from '#/execution/record-files/record-file-requests.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { RUN } from '#test/support/fake-executor.ts'
import { fakeManualRun } from '#test/support/fake-manual-run.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import { recordFilesRound } from '#test/support/record-files-round.ts'
import { mediaManifestDigest } from './media/media-plan.ts'
import { manualRunSnapshot } from './runs.service.ts'
import { sendNextRecordFiles } from './runner/record-files-pass.service.ts'

useSystemClock()

type Round = Awaited<ReturnType<typeof recordFilesRound>>
const read = async ({ client, config }: Pick<Round, 'client' | 'config'>) =>
  (await manualRunSnapshot(client, config, RUN.runId)).record_files
const send = ({ pass }: Round) => sendNextRecordFiles(pass, new AbortController().signal)

describe('record-files-read.service', () => {
  test('a plan without provenance files says nothing of them', async () => {
    const { plan } = newRecordsPlan({ makes: 'stock', photographed: false })
    // `fakeManualRun`'s batch has no photos, and its source's key is its ID.
    const fourth = {
      ...plan,
      sourceId: plan.originalSourceKey,
      evidence: [],
      mediaInputsDigest: mediaManifestDigest(new Map()),
    }
    assert.isUndefined(await read(fakeManualRun({ plan: fourth })))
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
      firstStock: 'drop',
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

  test('a cancelled round’s files are not promised, unless the operator asked for them', async () => {
    const round = await recordFilesRound()
    await cancelRun(round.client, RUN.runId, RUN.actorId)
    const cancelled = {
      state: 'ended',
      ended: 'cancelled',
      can_attach: true,
      can_stop: false,
    } as const
    assert.deepInclude(await read(round), cancelled)

    const id = await requestFiles(round.client, RUN.runId, RUN.actorId, 1n)
    assert.deepInclude(await read(round), { state: 'queued', ended: null, can_stop: true })
    await endRequest(round.client, id, 'failed')
    assert.deepInclude(await read(round), { state: 'ended', ended: 'failed' })

    const next = round.queueNext()
    assert.deepInclude(await read(round), { state: 'waiting', ended: null })
    next.state = 'finished'
    assert.deepInclude(await read(round), cancelled, 'an earlier request doesn’t cover it')
  })

  test('a request left by a deployment this app no longer uses waits for nothing', async () => {
    const round = await recordFilesRound()
    const config = { ...round.config, deploymentId: testId('b', 9) }
    const elsewhere = () => read({ ...round, config })
    const left = {
      state: 'ended',
      ended: 'unavailable',
      can_attach: false,
      can_stop: false,
    } as const
    const id = await requestFiles(round.client, RUN.runId, null, 1n)
    await noteWait(round.client, RUN.runId, 'writer_identity_unreadable')
    assert.deepInclude(await elsewhere(), left)
    assert.notProperty(await elsewhere(), 'waiting_on')

    await takeUpRequest(round.client, id, 1n)
    assert.deepInclude(await elsewhere(), left)
    await stopFiles(round.client, RUN.runId, 1n)
    assert.deepInclude(await elsewhere(), left)
    // A server that only reads has no deployment, which says nothing of the round's own.
    const reads = { ...round.config, deploymentId: undefined } as never
    assert.deepInclude(await read({ ...round, config: reads }), { state: 'stopping' })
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
