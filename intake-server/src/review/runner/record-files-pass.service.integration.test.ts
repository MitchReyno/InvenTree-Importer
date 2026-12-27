import { assert, describe, expect, onTestFinished, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { manualFixture } from '#test/support/manual.ts'
import {
  readRun,
  requestCancel,
  startedDispatch,
  type Fixture,
} from '#test/support/manual-dispatch.ts'
import { appliedRound, applyDispatched, sendFiles } from '#test/support/record-files-pass.ts'

useSystemClock()

describe('record-files-pass.service', () => {
  async function fifth() {
    const fixture = await manualFixture({ fifth: true })
    onTestFinished(() => fixture.dispose())
    return fixture
  }

  const read = async (fixture: Fixture, runId: string) =>
    (await readRun(fixture, runId)).record_files!

  /** One of the round's two commands for its files, as its button sends it. */
  async function press(
    fixture: Fixture,
    runId: string,
    action: 'attach' | 'stop',
    revision?: string,
  ) {
    return fixture.http(`/runs/${runId}/${action}-record-files`, {
      expected_run_revision: revision ?? (await readRun(fixture, runId)).revision,
    })
  }

  /** The provenance files InvenTree was sent, by name. */
  async function uploads(fixture: Fixture) {
    const records = await fixture.fake.records()
    return records.filter(({ method, path }) => method === 'POST' && path === '/api/attachment/')
      .length
  }

  test('a finished round’s files are attached with no one asking, under the runner’s own role', async () => {
    const fixture = await fifth()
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

  test('files InvenTree refuses wait for Try again, which asks once', async () => {
    const fixture = await fifth()
    const { runId } = await appliedRound(fixture)
    await fixture.fake.fault('attachment_refused_stockitem')
    await sendFiles(fixture)
    const { revision, state, record_files } = await readRun(fixture, runId)
    assert.strictEqual(state, 'settled_complete')
    assert.deepInclude(record_files, { ended: 'failed', attached: 0, can_attach: true })

    assert.strictEqual((await press(fixture, runId, 'attach', '1')).status, 412)
    const [first, second] = await Promise.all([
      press(fixture, runId, 'attach', revision),
      press(fixture, runId, 'attach', revision),
    ])
    assert.deepEqual([first.status, second.status], [200, 200])
    await fixture.fake.fault('')
    await sendFiles(fixture)

    assert.deepInclude(await read(fixture, runId), { ended: 'done', attached: 1 })
    assert.strictEqual((await press(fixture, runId, 'attach')).status, 409)
    const { rows } = await fixture.db.pool.query(
      'SELECT end_code FROM executor_record_file_request WHERE run_id=$1 ORDER BY sequence',
      [runId],
    )
    assert.deepEqual(rows, [{ end_code: 'failed' }, { end_code: 'done' }])
  })

  test('the next round starts once the one request that is out has ended', async () => {
    const fixture = await fifth()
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
    const fixture = await fifth()
    const { runId } = await appliedRound(fixture, { lots: ['a', 'b'] })
    let pressed = false
    const checkpoint = async () => {
      if (!pressed) {
        pressed = true
        assert.strictEqual((await press(fixture, runId, 'stop')).status, 200)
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

    await press(fixture, runId, 'attach')
    await press(fixture, runId, 'stop')
    await sendFiles(fixture)
    assert.strictEqual((await read(fixture, runId)).ended, 'stopped')

    await press(fixture, runId, 'attach')
    await sendFiles(fixture)
    assert.deepInclude(await read(fixture, runId), { ended: 'done', attached: 2 })
  })

  test('a round cancelled before it started ends its files too', async () => {
    const fixture = await fifth()
    const dispatch = await startedDispatch(fixture)
    await requestCancel(fixture, dispatch.runId)
    await applyDispatched(fixture, dispatch)

    await sendFiles(fixture)

    assert.deepInclude(await read(fixture, dispatch.runId), { state: 'ended', ended: 'cancelled' })
  })

  test('a runner that was killed leaves its request to the next, which ends it', async () => {
    const fixture = await fifth()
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
    const fixture = await fifth()
    const { runId } = await appliedRound(fixture)
    const sent = await uploads(fixture)

    await sendFiles(fixture, { profile: { effectsCapability: 'owned-fake-effects/4' } })
    assert.deepInclude(await read(fixture, runId), { ended: 'unavailable', attached: 0 })

    await press(fixture, runId, 'attach')
    const moved = { ...fixture.runnerConfig.profile, targetId: runId }
    assert.isFalse(
      await sendFiles(fixture, { config: { ...fixture.runnerConfig, profile: moved } }),
    )
    assert.strictEqual(await uploads(fixture), sent)
    assert.strictEqual((await readRun(fixture, runId)).state, 'settled_complete')
  })
})
