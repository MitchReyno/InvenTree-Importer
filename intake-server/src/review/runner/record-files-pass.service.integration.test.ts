import { randomUUID } from 'node:crypto'
import { assert, describe, expect, onTestFinished, test } from 'vitest'
import { transaction } from '#/db/database.ts'
import { APPLY_NOT_STARTED, type startRecordFiles } from '#/execution/supervisor.ts'
import { ExternalGate } from '#/execution/ownership.service.ts'
import { attachRecordFiles, stopRecordFiles } from '#/review/record-files.service.ts'
import { manualRunSnapshot } from '#/review/runs.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { sendFilesInProcess } from '#test/support/in-process-apply.ts'
import { manualFixture, type ManualFixture } from '#test/support/manual.ts'
import { readRun, requestCancel, startedDispatch, writer } from '#test/support/manual-dispatch.ts'
import {
  appliedRound,
  applyDispatched,
  pressFiles,
  sendFiles,
} from '#test/support/record-files-pass.ts'

import { interruptLeftFiles } from './record-files-pass.service.ts'

useSystemClock()

describe('record-files-pass.service', () => {
  async function ownFixture() {
    const fixture = await manualFixture()
    onTestFinished(() => fixture.dispose())
    return fixture
  }

  const read = async (fixture: ManualFixture, runId: string) =>
    (await readRun(fixture, runId)).record_files!

  /** The provenance files InvenTree was sent, by name. */
  async function uploads(fixture: ManualFixture) {
    const records = await fixture.fake.records()
    return records.filter(({ method, path }) => method === 'POST' && path === '/api/attachment/')
      .length
  }

  test('a finished round’s files are attached with no one asking, under the runner’s own role', async () => {
    const fixture = await ownFixture()
    const { runId } = await appliedRound(fixture, { lots: ['a', 'b'] })
    const before = await readRun(fixture, runId)
    assert.deepInclude(before.record_files, { state: 'queued', total: 2, attached: 0 })
    const sent = await uploads(fixture)

    assert.isTrue(await sendFiles(fixture))

    const after = await readRun(fixture, runId)
    assert.deepInclude(after.record_files, { state: 'ended', ended: 'done', attached: 2 })
    assert.strictEqual(after.state, before.state)
    assert.notStrictEqual(after.revision, before.revision)
    assert.strictEqual((await uploads(fixture)) - sent, 2)
    assert.isFalse(await sendFiles(fixture), 'nothing more is due')
  })

  test('files wait while a dead runner’s host claim is left, and are sent once it is cleared', async () => {
    const fixture = await ownFixture()
    const { runId } = await appliedRound(fixture)
    const left = await new ExternalGate(fixture.gateRoot).claim()
    const unreadable = () => Promise.reject(new Error('server_version_unreadable'))
    await expect(sendFiles(fixture, { checkWriter: unreadable })).rejects.toThrow('unreadable')
    assert.strictEqual((await read(fixture, runId)).waiting_on, 'server_version_unreadable')

    await expect(sendFiles(fixture)).rejects.toThrow('writer_claim_held')
    const waiting = await read(fixture, runId)
    assert.strictEqual(waiting.state, 'queued')
    assert.notProperty(waiting, 'waiting_on', 'that reason no longer holds')

    await left.releaseAfterReap()
    await sendFiles(fixture)
    assert.deepInclude(await read(fixture, runId), { ended: 'done', attached: 1 })
  })

  test('files called off before their child starts are taken up again', async () => {
    const fixture = await ownFixture()
    const { runId } = await appliedRound(fixture)

    await sendFiles(fixture, { start: () => Promise.reject(new Error(APPLY_NOT_STARTED)) })

    assert.strictEqual((await read(fixture, runId)).state, 'queued')
  })

  test('a new runner ends files an earlier one left being sent, whose child then sends nothing', async () => {
    const fixture = await ownFixture()
    const { runId } = await appliedRound(fixture)
    const start = async ({ recordFiles }: Parameters<typeof startRecordFiles>[0]) => {
      let permits = 0
      await interruptLeftFiles(fixture.runner.pool, fixture.runnerConfig, async () => {
        permits += 1
      })
      assert.strictEqual(permits, 1)
      assert.deepInclude(await read(fixture, runId), { state: 'ended', ended: 'interrupted' })
      const sent = await uploads(fixture)
      await expect(sendFilesInProcess(fixture, runId, recordFiles)).rejects.toThrow(
        'apply_superseded',
      )
      assert.strictEqual(await uploads(fixture), sent)
      throw new Error('the earlier runner is gone')
    }

    await sendFiles(fixture, { start })
  })

  test('files InvenTree refuses wait for Try again, which asks once', async () => {
    const fixture = await ownFixture()
    const { runId } = await appliedRound(fixture)
    await fixture.fake.fault('attachment_refused_stockitem')
    await sendFiles(fixture)
    const { revision, state, record_files } = await readRun(fixture, runId)
    assert.strictEqual(state, 'settled_complete')
    assert.deepInclude(record_files, { ended: 'failed', attached: 0, can_attach: true })

    assert.strictEqual((await pressFiles(fixture, runId, 'attach', '1')).status, 412)
    const [first, second] = await Promise.all([
      pressFiles(fixture, runId, 'attach', revision),
      pressFiles(fixture, runId, 'attach', revision),
    ])
    assert.deepEqual([first.status, second.status], [200, 200])
    await fixture.fake.fault('')
    await sendFiles(fixture)

    assert.deepInclude(await read(fixture, runId), { ended: 'done', attached: 1 })
    assert.strictEqual((await pressFiles(fixture, runId, 'attach')).status, 409)
    const { rows } = await fixture.db.pool.query(
      'SELECT end_code FROM executor_record_file_request WHERE run_id=$1 ORDER BY sequence',
      [runId],
    )
    assert.deepEqual(rows, [{ end_code: 'failed' }, { end_code: 'done' }])
  })

  test('the next round starts once the one request that is out has ended', async () => {
    const fixture = await ownFixture()
    const capture = await fixture.seedCapture()
    const first = await appliedRound(fixture, { capture, lots: ['a'] })
    // Another batch's round, approved while the first file's reply is awaited.
    let next: Awaited<ReturnType<typeof startedDispatch>> | undefined
    let approvedAt = 0
    const checkpoint = async (name: string) => {
      if (name === 'intent_committed' && !next) {
        next = await startedDispatch(fixture)
        approvedAt = performance.now()
      }
    }

    await sendFiles(fixture, { checkpoint })
    const waited = performance.now() - approvedAt
    assert.isDefined(next)
    assert.isBelow(waited, 2000)
    assert.isFalse(await sendFiles(fixture), 'the next round comes first')

    await applyDispatched(fixture, next!)
    for (let left = 2; left > 0 && (await sendFiles(fixture)); left -= 1) {
      // One pass takes one round.
    }
    assert.strictEqual((await read(fixture, first.runId)).ended, 'done')
    assert.strictEqual((await read(fixture, next!.runId)).ended, 'done')
  })

  test('Stop ends files being sent and before they are, and Try again sends the rest', async () => {
    const fixture = await ownFixture()
    const { runId } = await appliedRound(fixture, { lots: ['a', 'b'] })
    let pressed = false
    const checkpoint = async () => {
      if (!pressed) {
        pressed = true
        assert.strictEqual((await pressFiles(fixture, runId, 'stop')).status, 200)
        assert.strictEqual((await read(fixture, runId)).state, 'stopping')
        // The runner looks twice a second, so it has seen the stop before the next file.
        await new Promise((resolve) => setTimeout(resolve, 700))
      }
    }

    await sendFiles(fixture, { checkpoint })
    const stopped = await read(fixture, runId)
    assert.deepInclude(stopped, { state: 'ended', ended: 'stopped', can_attach: true })
    assert.isBelow(stopped.attached, 2)
    assert.isFalse(await sendFiles(fixture), 'a stop holds until the operator asks')

    await pressFiles(fixture, runId, 'attach')
    await pressFiles(fixture, runId, 'stop')
    await sendFiles(fixture)
    assert.strictEqual((await read(fixture, runId)).ended, 'stopped')

    await pressFiles(fixture, runId, 'attach')
    await sendFiles(fixture)
    assert.deepInclude(await read(fixture, runId), { ended: 'done', attached: 2 })
  })

  test('a round cancelled before it started ends its files too', async () => {
    const fixture = await ownFixture()
    const dispatch = await startedDispatch(fixture)
    await requestCancel(fixture, dispatch.runId)
    await applyDispatched(fixture, dispatch)

    await sendFiles(fixture)

    assert.deepInclude(await read(fixture, dispatch.runId), { state: 'ended', ended: 'cancelled' })
  })

  test('a runner that was killed leaves its request to the next, which ends it', async () => {
    const fixture = await ownFixture()
    const { runId } = await appliedRound(fixture)
    let killed = false
    const pool = new Proxy(fixture.runner.pool, {
      get: (target, name) =>
        name === 'connect' && killed
          ? () => Promise.reject(new Error('killed'))
          : Reflect.get(target, name, target),
    })
    const start = async () => {
      killed = true
      throw new Error('killed')
    }
    await expect(sendFiles(fixture, { pool, start })).rejects.toThrow('killed')
    assert.strictEqual((await read(fixture, runId)).state, 'sending')

    await sendFiles(fixture)

    assert.deepInclude(await read(fixture, runId), { ended: 'interrupted', can_attach: true })
    assert.strictEqual((await readRun(fixture, runId)).state, 'settled_complete')
  })

  test('a deployment whose capability or target has changed is sent nothing', async () => {
    const fixture = await ownFixture()
    const { runId } = await appliedRound(fixture)
    const sent = await uploads(fixture)

    await sendFiles(fixture, { profile: { effectsCapability: 'inventree-effects/2' } })
    assert.deepInclude(await read(fixture, runId), { ended: 'unavailable', attached: 0 })

    await pressFiles(fixture, runId, 'attach')
    const moved = { ...fixture.runnerConfig.profile, targetId: runId }
    assert.isFalse(
      await sendFiles(fixture, { config: { ...fixture.runnerConfig, profile: moved } }),
    )
    assert.strictEqual(await uploads(fixture), sent)
    assert.strictEqual((await readRun(fixture, runId)).state, 'settled_complete')
  })

  test('a request left by a deployment the app no longer uses promises nothing', async () => {
    const fixture = await ownFixture()
    const { runId } = await appliedRound(fixture)
    await sendFiles(fixture, { checkWriter: writer('writer_identity_unreadable') }).catch(
      () => undefined,
    )
    assert.deepInclude(await read(fixture, runId), {
      state: 'queued',
      waiting_on: 'writer_identity_unreadable',
    })
    const pool = fixture.db.pool
    const config = { ...fixture.config, deploymentId: randomUUID() }
    const elsewhere = () => transaction(pool, (client) => manualRunSnapshot(client, config, runId))

    const { record_files: files, revision } = await elsewhere()

    assert.deepInclude(files, {
      state: 'ended',
      ended: 'unavailable',
      can_attach: false,
      can_stop: false,
    })
    assert.notProperty(files, 'waiting_on')
    const command = { runId, key: randomUUID(), input: { expected_run_revision: revision } }
    await stopRecordFiles(pool, config, command)
    await expect(attachRecordFiles(pool, config, command)).rejects.toMatchObject({
      code: 'record_files_not_offered',
    })
    assert.strictEqual((await elsewhere()).revision, revision, 'neither command changed it')
    // The deployment that left it still can send them.
    await sendFiles(fixture)
    assert.deepInclude(await read(fixture, runId), { ended: 'done', attached: 1 })
  })
})
