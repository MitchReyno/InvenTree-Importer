import { assert, describe, test } from 'vitest'
import { fakeExecutor, RUN } from '#test/support/fake-executor.ts'
import {
  continueFiles,
  endRequest,
  latestRequest,
  putBackRequest,
  requestFiles,
  stopFiles,
  takeUpRequest,
} from './record-file-requests.service.ts'

describe('record-file-requests.service', () => {
  test('a request is taken up, gives way, and ends once', async () => {
    const { client, tables } = fakeExecutor()
    const latest = () => latestRequest(client, RUN.runId)
    assert.isNull(await latest())

    const id = await requestFiles(client, RUN.runId, RUN.actorId, 1n)
    assert.deepInclude(await latest(), { id, state: 'queued' })
    assert.strictEqual(tables.executor_record_file_request![0]!.actor_id, RUN.actorId)
    await takeUpRequest(client, id, 2n)
    assert.deepInclude(await latest(), { state: 'sending', dispatchSequence: 2n })
    await takeUpRequest(client, id, 3n)
    assert.deepInclude(await latest(), { dispatchSequence: 2n }, 'one being sent is not taken up')
    await putBackRequest(client, id, 2n)
    assert.deepInclude(await latest(), { state: 'queued' })
    await endRequest(client, id, 'done')
    await endRequest(client, id, 'failed')
    assert.deepInclude(await latest(), { state: 'ended', endCode: 'done' })
  })

  test('only an open request is stopped, and who takes the stop back has asked for it', async () => {
    const { client, tables } = fakeExecutor()
    const stopped = async () => (await latestRequest(client, RUN.runId))!.stopRequested
    const id = await requestFiles(client, RUN.runId, null, 1n)

    await stopFiles(client, RUN.runId, 2n)
    assert.isTrue(await stopped())
    assert.deepInclude(await latestRequest(client, RUN.runId), { dispatchSequence: 2n })
    await continueFiles(client, RUN.runId, RUN.actorId)
    assert.isFalse(await stopped())
    assert.strictEqual(tables.executor_record_file_request![0]!.actor_id, RUN.actorId)

    await endRequest(client, id, 'done')
    await stopFiles(client, RUN.runId, 3n)
    assert.isFalse(await stopped())
  })
})
